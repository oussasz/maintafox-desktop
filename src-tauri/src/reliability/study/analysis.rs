//! Step 2 of a study: life analysis of the retained records, compared with the PM plan in
//! place and priced with the age-replacement model.

use std::collections::{BTreeMap, HashMap};

use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement};

use crate::errors::{AppError, AppResult};
use crate::reliability::study::clock::{parse_instant, StudyClock};
use crate::reliability::study::domain::{
    CompetingSensitivity, LifeAnalysis, LifeAnalysisRequest, LifeDiagnostics, PmPlanCandidate, ReliabilityStudy,
    StudyRecord, RECORD_FAILURE,
};
use crate::reliability::study::life::{analyse_life, LifeInputs, LIFE_CONFIDENCE};
use crate::reliability::study::pm_interval::PlanTrigger;
use crate::reliability::study::records::{build_dataset, build_dataset_with, BuiltDataset, BASIS_OPERATING};
use crate::reliability::study::store::{get, get_cost_profile, COMPETING_IGNORE, COMPETING_SUSPEND};
use crate::reliability::trend::{analyse_trend, SystemHistory, TrendAnalysis, TREND_DETERIORATING, TREND_IMPROVING};
use crate::reliability::weibull_fit::{fit_weibull_censored_with_ci, WeibullObservation};
use crate::reliability::weibull_gof::goodness_of_fit;

/// Mean calendar hours in a year.
pub const HOURS_PER_YEAR: f64 = 8766.0;

/// Operating hours per calendar hour of each equipment over the part of the period its data
/// covers (1 on calendar time).
#[must_use]
pub fn operating_ratios(built: &BuiltDataset) -> HashMap<i64, f64> {
    let mut out = HashMap::new();
    for info in &built.dataset.clocks {
        let clock = built
            .clocks
            .get(&info.equipment_id)
            .cloned()
            .unwrap_or(StudyClock::Calendar);
        let covered = info.calendar_hours * clock.coverage(built.period_start, built.period_end);
        if covered > 0.0 && info.period_hours > 0.0 {
            out.insert(info.equipment_id, info.period_hours / covered);
        }
    }
    out
}

/// PM plans that target the study equipment with an interval strategy, and their interval in
/// study hours.
pub async fn pm_candidates(
    db: &DatabaseConnection,
    study: &ReliabilityStudy,
    operating: bool,
    ratios: &HashMap<i64, f64>,
) -> AppResult<Vec<PmPlanCandidate>> {
    let mut out = Vec::new();
    for asset in &study.assets {
        let rows = db
            .query_all(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT p.id, p.code, p.title, p.strategy_type,
                        COALESCE(cv.trigger_definition_json,
                                 (SELECT v.trigger_definition_json FROM pm_plan_versions v
                                  WHERE v.pm_plan_id = p.id ORDER BY v.version_no DESC, v.entity_sync_id DESC LIMIT 1)) AS trig
                 FROM pm_plans p
                 LEFT JOIN pm_plan_versions cv ON cv.id = p.current_version_id
                 WHERE p.asset_scope_type = 'equipment' AND p.asset_scope_id = ? AND p.is_active = 1
                   AND p.strategy_type IN ('fixed', 'floating', 'meter')
                   AND COALESCE(p.lifecycle_status, 'active') NOT IN ('retired', 'suspended')
                 ORDER BY p.code ASC",
                [asset.equipment_id.into()],
            ))
            .await?;
        for r in &rows {
            let trig: Option<String> = get(r, "trig")?;
            let strategy: String = get(r, "strategy_type")?;
            let Some(trig) = trig else {
                continue;
            };
            let meter_hours = meter_counts_hours(db, &trig).await?;
            let parsed = PlanTrigger::parse(&strategy, &trig, meter_hours);
            let (value, unit) = parsed
                .as_ref()
                .ok()
                .and_then(PlanTrigger::displayed_interval)
                .map_or((None, None), |(v, u)| (Some(v), Some(u)));
            let interval = parsed.and_then(|p| p.interval_hours(operating, ratios.get(&asset.equipment_id).copied()));
            out.push(PmPlanCandidate {
                pm_plan_id: get(r, "id")?,
                code: get(r, "code")?,
                title: get(r, "title")?,
                equipment_id: asset.equipment_id,
                asset_code: asset.asset_code.clone(),
                strategy_type: strategy,
                interval_value: value,
                interval_unit: unit,
                interval_hours: interval.ok(),
                interval_note: interval.err().map(str::to_string),
            });
        }
    }
    Ok(out)
}

/// Whether a meter trigger counts operating hours (`operating_hours` source or an `HOURS` meter).
pub async fn meter_counts_hours(db: &DatabaseConnection, trigger_json: &str) -> AppResult<bool> {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(trigger_json) else {
        return Ok(false);
    };
    if v.get("meter_source").and_then(serde_json::Value::as_str).map(str::trim) == Some("operating_hours") {
        return Ok(true);
    }
    let Some(meter_id) = v.get("asset_meter_id").and_then(serde_json::Value::as_i64) else {
        return Ok(false);
    };
    Ok(db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT 1 FROM equipment_meters WHERE id = ? AND upper(meter_type) = 'HOURS'",
            [meter_id.into()],
        ))
        .await?
        .is_some())
}

/// Costs that apply: typed in the request, saved on the study, or the class default.
async fn resolve_costs(
    db: &DatabaseConnection,
    study: &ReliabilityStudy,
    req: &LifeAnalysisRequest,
) -> AppResult<(
    Option<f64>,
    Option<f64>,
    String,
    Option<String>,
    Option<i64>,
    Option<String>,
)> {
    let classes: Vec<Option<i64>> = study.assets.iter().map(|a| a.class_id).collect();
    let shared_class = match classes.first() {
        Some(Some(c)) if classes.iter().all(|x| *x == Some(*c)) => Some(*c),
        _ => None,
    };
    let class_name = shared_class.and_then(|c| {
        study
            .assets
            .iter()
            .find(|a| a.class_id == Some(c))
            .and_then(|a| a.class_name.clone())
    });
    if req.planned_cost.is_some() && req.failure_cost.is_some() {
        return Ok((
            req.planned_cost,
            req.failure_cost,
            "input".into(),
            None,
            shared_class,
            class_name,
        ));
    }
    if study.planned_cost.is_some() && study.failure_cost.is_some() {
        return Ok((
            study.planned_cost,
            study.failure_cost,
            "study".into(),
            study.cost_currency_code.clone(),
            shared_class,
            class_name,
        ));
    }
    if let Some(c) = shared_class {
        if let Some(p) = get_cost_profile(db, c).await? {
            return Ok((
                Some(p.planned_cost),
                Some(p.failure_cost),
                "class_default".into(),
                p.currency_code,
                shared_class,
                class_name,
            ));
        }
    }
    Ok((None, None, "missing".into(), None, shared_class, class_name))
}

pub async fn life_analysis(
    db: &DatabaseConnection,
    req: LifeAnalysisRequest,
) -> AppResult<(LifeAnalysis, BuiltDataset)> {
    let built = build_dataset(db, req.study_id).await?;
    let study = &built.dataset.study;
    let operating = built.dataset.effective_time_basis == BASIS_OPERATING;
    let ratios = operating_ratios(&built);
    let plans = pm_candidates(db, study, operating, &ratios).await?;
    let selected = req
        .pm_plan_id
        .or(study.pm_plan_id)
        .filter(|id| plans.iter().any(|p| p.pm_plan_id == *id))
        .or_else(|| plans.iter().find(|p| p.interval_hours.is_some()).map(|p| p.pm_plan_id));
    let current_interval =
        selected.and_then(|id| plans.iter().find(|p| p.pm_plan_id == id).and_then(|p| p.interval_hours));
    let hours_per_year = if ratios.is_empty() {
        None
    } else {
        Some(ratios.values().sum::<f64>() * HOURS_PER_YEAR)
    };
    let operating_ratio = (!ratios.is_empty()).then(|| ratios.values().sum::<f64>() / ratios.len() as f64);
    let (planned, failure, cost_source, currency, cost_class_id, cost_class_name) =
        resolve_costs(db, study, &req).await?;
    let result = analyse_life(&LifeInputs {
        observations: built.observations.clone(),
        planned_cost: planned,
        failure_cost: failure,
        current_interval,
        hours_per_year,
    });
    let analysis = LifeAnalysis {
        effective_time_basis: built.dataset.effective_time_basis.clone(),
        n_failures: result.n_failures,
        n_suspensions: result.n_suspensions,
        min_failures: crate::reliability::weibull_fit::WEIBULL_MIN_ADEQUATE_N as i64,
        fit: result.fit,
        fit_issue: result.fit_issue.map(str::to_string),
        plot_points: result.plot_points,
        band: result.band,
        curve: result.curve,
        cost: result.cost,
        cost_source,
        cost_currency_code: currency,
        cost_class_id,
        cost_class_name,
        pm_plans: plans,
        selected_pm_plan_id: selected,
        operating_hours_per_year: hours_per_year,
        asset_count: study.assets.len() as i64,
        operating_ratio,
    };
    Ok((analysis, built))
}

/// Failure records counted in the trend and in the "MTBF before" of a decision: the failures of the analysis, plus failures left out of
/// the Weibull only because their age is unknown or zero (their instant still dates a failure of
/// the equipment) when they carry a failure mode, as the analysis requires by default.
pub(crate) fn counts_in_trend(r: &StudyRecord) -> bool {
    if r.kind != RECORD_FAILURE {
        return false;
    }
    let age_only = matches!(r.state_reason.as_deref(), Some("no_known_start" | "zero_age"));
    r.included || (age_only && !r.flags.iter().any(|f| f == "mode_missing"))
}

/// Failure instants of each study equipment, in study hours from the period start.
pub fn study_trend(built: &BuiltDataset) -> AppResult<Option<TrendAnalysis>> {
    let clock_of = |id: i64| built.clocks.get(&id).cloned().unwrap_or(StudyClock::Calendar);
    let mut failures: BTreeMap<i64, Vec<f64>> = BTreeMap::new();
    for r in built.dataset.records.iter().filter(|r| counts_in_trend(r)) {
        let at = parse_instant(&r.event_at)?;
        let clock = clock_of(r.equipment_id);
        let t = clock.hours_between(built.period_start, at);
        // A failure outside the period is not part of the trend (it would void the whole test).
        if t > 0.0 && t <= clock.hours_between(built.period_start, built.period_end) {
            failures.entry(r.equipment_id).or_default().push(t);
        }
    }
    let systems: Vec<SystemHistory> = built
        .dataset
        .study
        .assets
        .iter()
        .map(|a| SystemHistory {
            end: clock_of(a.equipment_id).hours_between(built.period_start, built.period_end),
            failures: failures.remove(&a.equipment_id).unwrap_or_default(),
        })
        .collect();
    Ok(analyse_trend(&systems, LIFE_CONFIDENCE))
}

fn positive_observations(obs: &[WeibullObservation]) -> Vec<WeibullObservation> {
    obs.iter()
        .copied()
        .filter(|o| o.hours.is_finite() && o.hours > 0.0)
        .collect()
}

/// Fit of a single-mode study with the other competing-modes choice.
async fn competing_sensitivity(
    db: &DatabaseConnection,
    built: &BuiltDataset,
) -> AppResult<Option<CompetingSensitivity>> {
    let study = &built.dataset.study;
    if study.failure_mode_id.is_none() {
        return Ok(None);
    }
    let alternative = if study.competing_modes == COMPETING_SUSPEND {
        COMPETING_IGNORE
    } else {
        COMPETING_SUSPEND
    };
    let other = build_dataset_with(db, study.id, Some(alternative)).await?;
    let obs = positive_observations(&other.observations);
    let n_failures = obs.iter().filter(|o| !o.censored).count() as i64;
    let fit = fit_weibull_censored_with_ci(&obs);
    let fitted = fit.adequate_sample && fit.beta > 0.0 && fit.eta > 0.0;
    Ok(Some(CompetingSensitivity {
        alternative: alternative.to_string(),
        n_failures,
        n_suspensions: obs.len() as i64 - n_failures,
        beta: fitted.then_some(fit.beta),
        eta: fitted.then_some(fit.eta),
    }))
}

/// Diagnostics of a study's life analysis — goodness of fit, trend, competing-modes
/// sensitivity — for the study screen and its report. Costs play no part, so the screen asks for
/// them once, not on every cost change. The bootstrap runs on a blocking thread, within
/// `weibull_gof::GOF_BOOTSTRAP_BUDGET`.
pub async fn life_diagnostics(db: &DatabaseConnection, study_id: i64) -> AppResult<LifeDiagnostics> {
    let (analysis, built) = life_analysis(
        db,
        LifeAnalysisRequest {
            study_id,
            ..LifeAnalysisRequest::default()
        },
    )
    .await?;
    let goodness_of_fit = match &analysis.fit {
        Some(fit) => {
            let obs = positive_observations(&built.observations);
            let (beta, eta) = (fit.beta, fit.eta);
            tokio::task::spawn_blocking(move || goodness_of_fit(&obs, beta, eta))
                .await
                .map_err(|e| AppError::Internal(anyhow::anyhow!("goodness-of-fit task: {e}")))?
        }
        None => None,
    };
    let trend = study_trend(&built)?;
    let renewal_doubtful = trend
        .as_ref()
        .is_some_and(|t| t.verdict == TREND_DETERIORATING || t.verdict == TREND_IMPROVING);
    Ok(LifeDiagnostics {
        goodness_of_fit,
        trend,
        renewal_doubtful,
        competing_sensitivity: competing_sensitivity(db, &built).await?,
    })
}
