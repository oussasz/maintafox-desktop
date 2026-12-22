//! Timetables (Classes horaires) behind capacity — SAP PM work-centre shift sequences, Maximo
//! shift patterns.
//!
//! - A Classe horaire (ORG.SCHEDULE_CLASS reference value) has dated versions
//!   (`schedule_class_versions`): a cycle (a week, or an N-day rotation from a start date), each
//!   cycle day's shift and break, and the utilisation factor — the share of shift time available
//!   for work orders. A version in force is never edited: a change is a new version from a date.
//! - A team works to one Classe horaire from a date (`team_schedule_assignments`); its members
//!   inherit it.
//! - A person may have dated exceptions (`personnel_schedule_exceptions`): another Classe horaire
//!   and/or a part-time percentage. A person's own home Classe horaire (set on their record) also
//!   takes precedence over the team's.
//!
//! Rows flagged `to_review` were created by the upgrade (migration 197) and stay flagged until a
//! planner confirms them or replaces them.

use std::collections::{HashMap, HashSet};

use chrono::{Datelike, NaiveDate};
use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement, TransactionTrait};
use serde::{Deserialize, Serialize};

use crate::errors::{org_validation_failed, AppError, AppResult};
use crate::personnel::calendar::SiteWeekBook;
use crate::reference::schedule_patterns::{
    default_weekday_details, load_details, ScheduleDayPattern, DEFAULT_SCHEDULE_CLASS_CODE,
};

/// Longest rotation (eight weeks).
pub const MAX_CYCLE_DAYS: i64 = 56;
/// Days of a weekly cycle (cycle day 1 = Monday … 7 = Sunday).
pub const WEEK_DAYS: i64 = 7;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ScheduleCycleDay {
    pub cycle_day: i64,
    pub shift_start: String,
    pub shift_end: String,
    #[serde(default)]
    pub break_minutes: i64,
    pub is_rest_day: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ScheduleClassVersion {
    pub id: i64,
    pub entity_sync_id: String,
    pub reference_value_id: i64,
    pub class_code: String,
    pub class_label: String,
    pub is_continuous: bool,
    pub effective_from: String,
    pub cycle_length_days: i64,
    pub rotation_start_date: Option<String>,
    pub days: Vec<ScheduleCycleDay>,
    pub utilisation_percent: f64,
    pub review_status: Option<String>,
    pub note: Option<String>,
    pub row_version: i64,
    /// Working days and net hours (shift minus break) over one cycle.
    pub working_days_per_cycle: i64,
    pub net_hours_per_cycle: f64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ScheduleClassVersionInput {
    pub id: Option<i64>,
    pub expected_row_version: Option<i64>,
    pub reference_value_id: i64,
    pub effective_from: String,
    pub cycle_length_days: i64,
    pub rotation_start_date: Option<String>,
    pub days: Vec<ScheduleCycleDay>,
    /// Continuous operation (3×8, 24/7): works through the site's rest days and holidays.
    #[serde(default)]
    pub is_continuous: bool,
    pub utilisation_percent: f64,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct TeamScheduleAssignment {
    pub id: i64,
    pub entity_sync_id: String,
    pub team_id: i64,
    pub schedule_reference_value_id: Option<i64>,
    pub schedule_code: Option<String>,
    pub schedule_label: Option<String>,
    pub effective_from: String,
    pub review_status: Option<String>,
    pub row_version: i64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct TeamScheduleAssignmentInput {
    pub team_id: i64,
    /// `None`: the team stops working to a Classe horaire from that date.
    pub schedule_reference_value_id: Option<i64>,
    pub effective_from: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct PersonnelScheduleException {
    pub id: i64,
    pub entity_sync_id: String,
    pub personnel_id: i64,
    pub schedule_reference_value_id: Option<i64>,
    pub schedule_code: Option<String>,
    pub schedule_label: Option<String>,
    pub work_percent: Option<f64>,
    pub valid_from: String,
    pub valid_to: Option<String>,
    pub reason: Option<String>,
    pub row_version: i64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PersonnelScheduleExceptionInput {
    pub id: Option<i64>,
    pub expected_row_version: Option<i64>,
    pub personnel_id: i64,
    pub schedule_reference_value_id: Option<i64>,
    pub work_percent: Option<f64>,
    pub valid_from: String,
    pub valid_to: Option<String>,
    pub reason: Option<String>,
}

fn decode_err(field: &str, err: impl std::fmt::Display) -> AppError {
    AppError::Internal(anyhow::anyhow!("timetable decode '{field}': {err}"))
}

fn issue(code: &str, message: &str) -> AppError {
    org_validation_failed(code, message, HashMap::new())
}

fn issue_with(code: &str, message: &str, params: &[(&str, String)]) -> AppError {
    org_validation_failed(
        code,
        message,
        params.iter().map(|(k, v)| ((*k).to_string(), v.clone())).collect(),
    )
}

fn today() -> NaiveDate {
    crate::clock::now().date_naive()
}

fn now_text() -> String {
    crate::clock::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

fn parse_date(raw: &str, code: &str) -> AppResult<NaiveDate> {
    NaiveDate::parse_from_str(raw.trim(), "%Y-%m-%d").map_err(|_| issue(code, "Enter the date as YYYY-MM-DD."))
}

/// A change takes effect today or later: past capacity and plans are never rewritten.
fn require_not_past(day: NaiveDate) -> AppResult<()> {
    if day < today() {
        return Err(issue_with(
            "TIMETABLE_DATE_IN_PAST",
            "A timetable change applies from today or a later date; past capacity is never rewritten.",
            &[("today", today().to_string())],
        ));
    }
    Ok(())
}

fn parse_hhmm(raw: &str) -> Option<chrono::NaiveTime> {
    chrono::NaiveTime::parse_from_str(raw.trim(), "%H:%M")
        .ok()
        .or_else(|| chrono::NaiveTime::parse_from_str(raw.trim(), "%H:%M:%S").ok())
}

/// Shift length in minutes; a shift ending at or before its start runs past midnight.
pub fn gross_minutes(start: &str, end: &str) -> Option<i64> {
    let s = parse_hhmm(start)?;
    let e = parse_hhmm(end)?;
    let mut minutes = (e - s).num_minutes();
    if minutes <= 0 {
        minutes += 24 * 60;
    }
    Some(minutes)
}

/// Net minutes of a cycle day (shift minus break), 0 for a rest day.
pub fn net_minutes(day: &ScheduleCycleDay) -> i64 {
    if day.is_rest_day {
        return 0;
    }
    gross_minutes(&day.shift_start, &day.shift_end).map_or(0, |g| (g - day.break_minutes).max(0))
}

/// Cycle day (1-based) of `day`: the ISO weekday for a weekly cycle without a rotation start,
/// otherwise the position in the rotation counted from its start date.
pub fn cycle_day_of(day: NaiveDate, cycle_length_days: i64, rotation_start: Option<NaiveDate>) -> i64 {
    match rotation_start {
        Some(start) => (day - start).num_days().rem_euclid(cycle_length_days.max(1)) + 1,
        None => i64::from(day.weekday().number_from_monday()),
    }
}

fn validate_version(input: &ScheduleClassVersionInput) -> AppResult<(NaiveDate, Option<NaiveDate>)> {
    let effective_from = parse_date(&input.effective_from, "TIMETABLE_DATE_INVALID")?;
    if !(1.0..=100.0).contains(&input.utilisation_percent) || !input.utilisation_percent.is_finite() {
        return Err(issue(
            "TIMETABLE_UTILISATION_RANGE",
            "Enter the utilisation factor as a percentage between 1 and 100.",
        ));
    }
    let n = input.cycle_length_days;
    if !(1..=MAX_CYCLE_DAYS).contains(&n) {
        return Err(issue_with(
            "TIMETABLE_CYCLE_LENGTH",
            "A rotation lasts between 1 and 56 days.",
            &[("max", MAX_CYCLE_DAYS.to_string())],
        ));
    }
    let rotation_start = match input
        .rotation_start_date
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => Some(parse_date(raw, "TIMETABLE_DATE_INVALID")?),
        None if n == WEEK_DAYS => None,
        None => {
            return Err(issue(
                "TIMETABLE_ROTATION_START_REQUIRED",
                "Give the date on which day 1 of the rotation falls.",
            ))
        }
    };
    let mut seen = HashSet::new();
    for d in &input.days {
        if !(1..=n).contains(&d.cycle_day) || !seen.insert(d.cycle_day) {
            return Err(issue(
                "TIMETABLE_DAYS_INCOMPLETE",
                "Describe each day of the cycle exactly once.",
            ));
        }
        if d.is_rest_day {
            continue;
        }
        let gross = gross_minutes(&d.shift_start, &d.shift_end).ok_or_else(|| {
            issue_with(
                "TIMETABLE_TIME_INVALID",
                "Enter shift times as HH:MM.",
                &[("day", d.cycle_day.to_string())],
            )
        })?;
        if d.break_minutes < 0 || d.break_minutes >= gross {
            return Err(issue_with(
                "TIMETABLE_BREAK_TOO_LONG",
                "The break must be shorter than the shift.",
                &[("day", d.cycle_day.to_string())],
            ));
        }
    }
    if i64::try_from(seen.len()).unwrap_or(0) != n {
        return Err(issue(
            "TIMETABLE_DAYS_INCOMPLETE",
            "Describe each day of the cycle exactly once.",
        ));
    }
    if !input.days.iter().any(|d| !d.is_rest_day) {
        return Err(issue(
            "TIMETABLE_NO_WORKING_DAY",
            "A timetable needs at least one working day.",
        ));
    }
    Ok((effective_from, rotation_start))
}

// ═══════════════════════════════════════════════════════════════════════════════
// Classe horaire versions
// ═══════════════════════════════════════════════════════════════════════════════

const VERSION_SELECT: &str = "SELECT v.id, v.entity_sync_id, v.reference_value_id, rv.code AS class_code, \
        rv.label AS class_label, v.is_continuous, v.effective_from, v.cycle_length_days, v.rotation_start_date, \
        v.days_json, v.utilisation_percent, v.review_status, v.note, v.row_version \
     FROM schedule_class_versions v JOIN reference_values rv ON rv.id = v.reference_value_id";

fn parse_days(raw: &str) -> AppResult<Vec<ScheduleCycleDay>> {
    let mut days: Vec<ScheduleCycleDay> = serde_json::from_str(raw).map_err(|e| decode_err("days_json", e))?;
    days.sort_by_key(|d| d.cycle_day);
    Ok(days)
}

fn map_version(r: &sea_orm::QueryResult) -> AppResult<ScheduleClassVersion> {
    let days = parse_days(
        &r.try_get::<String>("", "days_json")
            .map_err(|e| decode_err("days_json", e))?,
    )?;
    let working_days_per_cycle = i64::try_from(days.iter().filter(|d| !d.is_rest_day).count()).unwrap_or(0);
    let net_hours_per_cycle = days.iter().map(net_minutes).sum::<i64>() as f64 / 60.0;
    Ok(ScheduleClassVersion {
        id: r.try_get("", "id").map_err(|e| decode_err("id", e))?,
        entity_sync_id: r
            .try_get("", "entity_sync_id")
            .map_err(|e| decode_err("entity_sync_id", e))?,
        reference_value_id: r
            .try_get("", "reference_value_id")
            .map_err(|e| decode_err("reference_value_id", e))?,
        class_code: r.try_get("", "class_code").map_err(|e| decode_err("class_code", e))?,
        class_label: r.try_get("", "class_label").map_err(|e| decode_err("class_label", e))?,
        is_continuous: r
            .try_get::<i64>("", "is_continuous")
            .map_err(|e| decode_err("is_continuous", e))?
            != 0,
        effective_from: r
            .try_get("", "effective_from")
            .map_err(|e| decode_err("effective_from", e))?,
        cycle_length_days: r
            .try_get("", "cycle_length_days")
            .map_err(|e| decode_err("cycle_length_days", e))?,
        rotation_start_date: r.try_get("", "rotation_start_date").ok().flatten(),
        days,
        utilisation_percent: r
            .try_get("", "utilisation_percent")
            .map_err(|e| decode_err("utilisation_percent", e))?,
        review_status: r.try_get("", "review_status").ok().flatten(),
        note: r.try_get("", "note").ok().flatten(),
        row_version: r.try_get("", "row_version").map_err(|e| decode_err("row_version", e))?,
        working_days_per_cycle,
        net_hours_per_cycle: (net_hours_per_cycle * 100.0).round() / 100.0,
    })
}

/// Versions of one Classe horaire, oldest first (`None`: every Classe horaire).
pub async fn list_class_versions(
    db: &impl ConnectionTrait,
    reference_value_id: Option<i64>,
) -> AppResult<Vec<ScheduleClassVersion>> {
    let (sql, values): (String, Vec<sea_orm::Value>) = match reference_value_id {
        Some(id) => (
            format!("{VERSION_SELECT} WHERE v.reference_value_id = ? ORDER BY v.effective_from, v.id"),
            vec![id.into()],
        ),
        None => (
            format!("{VERSION_SELECT} ORDER BY rv.label, v.effective_from, v.id"),
            Vec::new(),
        ),
    };
    db.query_all(Statement::from_sql_and_values(DbBackend::Sqlite, &sql, values))
        .await?
        .iter()
        .map(map_version)
        .collect()
}

async fn get_version(db: &impl ConnectionTrait, id: i64) -> AppResult<ScheduleClassVersion> {
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!("{VERSION_SELECT} WHERE v.id = ?"),
            [id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "ScheduleClassVersion".into(),
            id: id.to_string(),
        })?;
    map_version(&row)
}

/// Open work orders planned on a version (`work_orders.shift_class_version_id`, migration 202):
/// shown before an edit of a version not yet in force. They keep the window they were planned
/// with; the planning tab tells the planner the timetable changed since.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct VersionWorkOrderImpact {
    pub work_orders: i64,
    /// The first few work-order codes, by planned start.
    pub codes: Vec<String>,
}

pub async fn version_work_order_impact(
    db: &impl ConnectionTrait,
    version_id: i64,
) -> AppResult<VersionWorkOrderImpact> {
    let rows = db
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT wo.code FROM work_orders wo JOIN work_order_statuses s ON s.id = wo.status_id \
                 WHERE wo.shift_class_version_id = ? AND {} \
                 ORDER BY wo.planned_start, wo.id",
                crate::wo::backlog::NOT_CLOSED_SQL
            ),
            [version_id.into()],
        ))
        .await?;
    let codes: Vec<String> = rows
        .iter()
        .filter_map(|r| r.try_get::<String>("", "code").ok())
        .collect();
    Ok(VersionWorkOrderImpact {
        work_orders: codes.len() as i64,
        codes: codes.into_iter().take(5).collect(),
    })
}

/// Creates a version from a date (today or later), or edits one not yet in force. Saving a
/// version settles the review of the Classe horaire's earlier versions.
pub async fn upsert_class_version(
    db: &DatabaseConnection,
    input: ScheduleClassVersionInput,
    actor_id: i64,
) -> AppResult<ScheduleClassVersion> {
    let (effective_from, rotation_start) = validate_version(&input)?;
    require_not_past(effective_from)?;
    crate::reference::schedule_patterns::assert_schedule_reference_value_active(db, input.reference_value_id).await?;
    let mut days = input.days.clone();
    days.sort_by_key(|d| d.cycle_day);
    for d in &mut days {
        d.shift_start = d.shift_start.trim().to_string();
        d.shift_end = d.shift_end.trim().to_string();
    }
    let days_json = serde_json::to_string(&days).map_err(|e| AppError::Internal(anyhow::anyhow!(e)))?;
    let note = input
        .note
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let txn = db.begin().await?;
    if txn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT 1 AS x FROM schedule_class_versions WHERE reference_value_id = ? AND effective_from = ? AND id <> ?",
            [
                input.reference_value_id.into(),
                effective_from.to_string().into(),
                input.id.unwrap_or(0).into(),
            ],
        ))
        .await?
        .is_some()
    {
        return Err(issue(
            "TIMETABLE_VERSION_DUPLICATE",
            "This Classe horaire already has a version starting that day; edit it instead.",
        ));
    }
    let now = now_text();
    let id = if let Some(id) = input.id {
        let current = get_version(&txn, id).await?;
        if current.reference_value_id != input.reference_value_id {
            return Err(issue(
                "TIMETABLE_VERSION_MISMATCH",
                "This version belongs to another Classe horaire.",
            ));
        }
        if parse_date(&current.effective_from, "TIMETABLE_DATE_INVALID")? <= today() {
            return Err(issue(
                "TIMETABLE_VERSION_IN_FORCE",
                "This version is already in force: add a new version from a date instead.",
            ));
        }
        let res = txn
            .execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "UPDATE schedule_class_versions SET effective_from = ?, cycle_length_days = ?, rotation_start_date = ?, \
                 days_json = ?, is_continuous = ?, utilisation_percent = ?, note = ?, review_status = NULL, \
                 row_version = row_version + 1, updated_at = ? WHERE id = ? AND row_version = ?",
                [
                    effective_from.to_string().into(),
                    input.cycle_length_days.into(),
                    rotation_start.map(|d| d.to_string()).into(),
                    days_json.into(),
                    i64::from(input.is_continuous).into(),
                    input.utilisation_percent.into(),
                    note.into(),
                    now.clone().into(),
                    id.into(),
                    input.expected_row_version.unwrap_or(current.row_version).into(),
                ],
            ))
            .await?;
        if res.rows_affected() == 0 {
            return Err(issue(
                "RECORD_CHANGED_ELSEWHERE",
                "This record was changed by someone else; reload and try again.",
            ));
        }
        id
    } else {
        txn.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT INTO schedule_class_versions \
             (entity_sync_id, reference_value_id, effective_from, cycle_length_days, rotation_start_date, days_json, \
              is_continuous, utilisation_percent, review_status, note, row_version, created_by_id, created_at, \
              updated_at) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?, ?)",
            [
                crate::sync::identity::new_entity_sync_id().into(),
                input.reference_value_id.into(),
                effective_from.to_string().into(),
                input.cycle_length_days.into(),
                rotation_start.map(|d| d.to_string()).into(),
                days_json.into(),
                i64::from(input.is_continuous).into(),
                input.utilisation_percent.into(),
                note.into(),
                actor_id.into(),
                now.clone().into(),
                now.clone().into(),
            ],
        ))
        .await?;
        txn.query_one(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT last_insert_rowid() AS id".to_string(),
        ))
        .await?
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("no id after insert")))?
        .try_get("", "id")
        .map_err(|e| decode_err("id", e))?
    };
    settle_class_review(&txn, input.reference_value_id, &now).await?;
    if input.cycle_length_days == WEEK_DAYS && rotation_start.is_none() && effective_from <= today() {
        mirror_weekly_rows(&txn, input.reference_value_id, &days).await?;
    }
    let saved = get_version(&txn, id).await?;
    txn.commit().await?;
    Ok(saved)
}

/// A planner confirms the Classe horaire as it stands (for instance the 100 % and the day shift the
/// upgrade gave it): its versions are no longer flagged for review.
pub async fn confirm_class_review(
    db: &DatabaseConnection,
    reference_value_id: i64,
) -> AppResult<Vec<ScheduleClassVersion>> {
    let txn = db.begin().await?;
    settle_class_review(&txn, reference_value_id, &now_text()).await?;
    txn.commit().await?;
    list_class_versions(db, Some(reference_value_id)).await
}

async fn settle_class_review(conn: &impl ConnectionTrait, reference_value_id: i64, now: &str) -> AppResult<()> {
    conn.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE schedule_class_versions SET review_status = NULL, row_version = row_version + 1, updated_at = ? \
         WHERE reference_value_id = ? AND review_status IS NOT NULL",
        [now.into(), reference_value_id.into()],
    ))
    .await?;
    Ok(())
}

/// The weekly rows (`schedule_details`) the attendance views read follow the version in force.
async fn mirror_weekly_rows(
    conn: &impl ConnectionTrait,
    reference_value_id: i64,
    days: &[ScheduleCycleDay],
) -> AppResult<()> {
    for d in days {
        let updated = conn
            .execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "UPDATE schedule_details SET shift_start = ?, shift_end = ?, is_rest_day = ? \
                 WHERE reference_value_id = ? AND day_of_week = ?",
                [
                    d.shift_start.clone().into(),
                    d.shift_end.clone().into(),
                    i64::from(d.is_rest_day).into(),
                    reference_value_id.into(),
                    d.cycle_day.into(),
                ],
            ))
            .await?;
        if updated.rows_affected() == 0 {
            conn.execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "INSERT INTO schedule_details (reference_value_id, day_of_week, shift_start, shift_end, is_rest_day) \
                 VALUES (?, ?, ?, ?, ?)",
                [
                    reference_value_id.into(),
                    d.cycle_day.into(),
                    d.shift_start.clone().into(),
                    d.shift_end.clone().into(),
                    i64::from(d.is_rest_day).into(),
                ],
            ))
            .await?;
        }
    }
    Ok(())
}

/// Whether a timetable's days have the hours of weekly rows (which have no break), whatever the
/// rest days.
fn same_hours(days: &[ScheduleCycleDay], rows: &[ScheduleDayPattern]) -> bool {
    days.len() == rows.len()
        && days.iter().all(|d| {
            d.break_minutes == 0
                && rows.iter().any(|r| {
                    r.day_of_week == d.cycle_day && r.shift_start == d.shift_start && r.shift_end == d.shift_end
                })
        })
}

/// Whether a timetable's days say the same as weekly rows: hours and rest days.
fn same_week(days: &[ScheduleCycleDay], rows: &[ScheduleDayPattern]) -> bool {
    same_hours(days, rows)
        && days.iter().all(|d| {
            rows.iter()
                .any(|r| r.day_of_week == d.cycle_day && r.is_rest_day == d.is_rest_day)
        })
}

/// Whether anybody or anything works to this Classe horaire, or was planned on this version.
async fn class_is_used(conn: &impl ConnectionTrait, version: &ScheduleClassVersion) -> AppResult<bool> {
    let row = conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "WITH c(class_id, version_id) AS (SELECT ?, ?) \
             SELECT EXISTS (SELECT 1 FROM personnel x JOIN c ON x.home_schedule_reference_value_id = c.class_id) \
                 OR EXISTS (SELECT 1 FROM team_schedule_assignments x JOIN c ON x.schedule_reference_value_id = c.class_id) \
                 OR EXISTS (SELECT 1 FROM personnel_schedule_exceptions x JOIN c ON x.schedule_reference_value_id = c.class_id) \
                 OR EXISTS (SELECT 1 FROM equipment x JOIN c ON x.rams_schedule_reference_value_id = c.class_id) \
                 OR EXISTS (SELECT 1 FROM work_orders x JOIN c ON x.shift_class_version_id = c.version_id) AS used",
            [version.reference_value_id.into(), version.id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("timetable use: no row")))?;
    Ok(row.try_get::<i64>("", "used").map_err(|e| decode_err("used", e))? != 0)
}

/// The delivered day timetable, if no person ever edited it: delivered as it is, or since then only
/// aligned by [`align_default_timetable_with_site_week`].
///
/// Every edit through the timetable service adds a version or settles the review
/// (`review_status`), and an edit of the weekly rows alone makes them differ from the version. So a
/// version still to review whose rest days are not the delivered ones was either aligned by the
/// app, which dates the change (`updated_at`), or built by the upgrade from weekly rows a person had
/// edited, which has the date it was created. `row_version` cannot tell them apart: it is a local
/// counter that also moves when a change arrives from another PC.
async fn untouched_default_version(conn: &impl ConnectionTrait) -> AppResult<Option<ScheduleClassVersion>> {
    let class_ids: Vec<i64> = conn
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT DISTINCT v.reference_value_id AS class_id FROM schedule_class_versions v \
             JOIN reference_values rv ON rv.id = v.reference_value_id WHERE rv.code = ?",
            [DEFAULT_SCHEDULE_CLASS_CODE.into()],
        ))
        .await?
        .iter()
        .map(|r| r.try_get::<i64>("", "class_id").map_err(|e| decode_err("class_id", e)))
        .collect::<AppResult<_>>()?;
    let [class_id] = class_ids.as_slice() else {
        return Ok(None);
    };
    let mut versions = list_class_versions(conn, Some(*class_id)).await?;
    if versions.len() != 1 {
        return Ok(None);
    }
    let version = versions.remove(0);
    let delivered_id = crate::sync::identity::seeded_entity_sync_id(
        "schedule_class_versions",
        &format!("{}:{}", version.class_code, version.effective_from),
    );
    let delivered_days = default_weekday_details();
    let unedited = version.entity_sync_id == delivered_id
        && version.review_status.as_deref() == Some("to_review")
        && version.note.is_none()
        && version.rotation_start_date.is_none()
        && !version.is_continuous
        && same_hours(&version.days, &delivered_days)
        && same_week(&version.days, &load_details(conn, version.reference_value_id).await?)
        && (same_week(&version.days, &delivered_days) || changed_since_created(conn, version.id).await?);
    Ok(unedited.then_some(version))
}

async fn changed_since_created(conn: &impl ConnectionTrait, version_id: i64) -> AppResult<bool> {
    let row = conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT updated_at <> created_at AS changed FROM schedule_class_versions WHERE id = ?",
            [version_id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("timetable version {version_id}: no row")))?;
    Ok(row
        .try_get::<i64>("", "changed")
        .map_err(|e| decode_err("changed", e))?
        != 0)
}

/// The delivered day timetable works the days every site's week works. Every database is delivered
/// with a Monday–Friday day timetable and a Friday–Saturday site rest: together they leave four
/// working days.
///
/// Called in the transaction that creates a company's first administrator and in the one that
/// changes every site's week, not by a migration: a migration also runs on a PC that is about to
/// join an existing company, cannot know whether the timetable is in use there, and its writes are
/// not synchronised, so two PCs of one company could compute different capacities. Here it is an
/// ordinary captured change, signed by whoever is signed in, that every other PC receives. It names
/// no author (`created_by_id` stays empty): nobody wrote this timetable.
///
/// Only the delivered timetable is changed, and only if nobody edited or uses it. A week set for a
/// later date counts already, because nothing runs on the day it starts. Returns whether the
/// timetable changed.
///
/// A timetable that cannot be read is logged and left as it is: it must not stop the company's
/// founding or the change of its week. Everything is read before the first write, so only a
/// database error can come after one; those are returned, and the caller's transaction rolls back.
pub async fn align_default_timetable_with_site_week(conn: &impl ConnectionTrait) -> AppResult<bool> {
    match align_untouched_default(conn).await {
        Err(e) if !matches!(e, AppError::Database(_)) => {
            tracing::warn!(error = %e, "default timetable not aligned with the site week");
            Ok(false)
        }
        result => result,
    }
}

async fn align_untouched_default(conn: &impl ConnectionTrait) -> AppResult<bool> {
    let Some(version) = untouched_default_version(conn).await? else {
        return Ok(false);
    };
    if class_is_used(conn, &version).await? {
        return Ok(false);
    }
    let book = SiteWeekBook::load(conn, None).await?;
    let Some(rest_days) = book.latest_rest_days() else {
        return Ok(false);
    };
    let days: Vec<ScheduleCycleDay> = version
        .days
        .iter()
        .map(|d| ScheduleCycleDay {
            is_rest_day: rest_days.contains(&d.cycle_day),
            ..d.clone()
        })
        .collect();
    if days == version.days || days.iter().all(|d| d.is_rest_day) {
        return Ok(false);
    }
    let days_json = serde_json::to_string(&days).map_err(|e| decode_err("days_json", e))?;
    conn.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE schedule_class_versions SET days_json = ?, row_version = row_version + 1, updated_at = ? WHERE id = ?",
        [days_json.into(), now_text().into(), version.id.into()],
    ))
    .await?;
    mirror_weekly_rows(conn, version.reference_value_id, &days).await?;
    Ok(true)
}

// ═══════════════════════════════════════════════════════════════════════════════
// Team links
// ═══════════════════════════════════════════════════════════════════════════════

const TEAM_LINK_SELECT: &str = "SELECT a.id, a.entity_sync_id, a.team_id, a.schedule_reference_value_id, \
        rv.code AS schedule_code, rv.label AS schedule_label, a.effective_from, a.review_status, a.row_version \
     FROM team_schedule_assignments a LEFT JOIN reference_values rv ON rv.id = a.schedule_reference_value_id";

fn map_team_link(r: &sea_orm::QueryResult) -> AppResult<TeamScheduleAssignment> {
    Ok(TeamScheduleAssignment {
        id: r.try_get("", "id").map_err(|e| decode_err("id", e))?,
        entity_sync_id: r
            .try_get("", "entity_sync_id")
            .map_err(|e| decode_err("entity_sync_id", e))?,
        team_id: r.try_get("", "team_id").map_err(|e| decode_err("team_id", e))?,
        schedule_reference_value_id: r.try_get("", "schedule_reference_value_id").ok().flatten(),
        schedule_code: r.try_get("", "schedule_code").ok().flatten(),
        schedule_label: r.try_get("", "schedule_label").ok().flatten(),
        effective_from: r
            .try_get("", "effective_from")
            .map_err(|e| decode_err("effective_from", e))?,
        review_status: r.try_get("", "review_status").ok().flatten(),
        row_version: r.try_get("", "row_version").map_err(|e| decode_err("row_version", e))?,
    })
}

/// A team's Classe horaire history, oldest first.
pub async fn list_team_schedule(db: &impl ConnectionTrait, team_id: i64) -> AppResult<Vec<TeamScheduleAssignment>> {
    db.query_all(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        format!("{TEAM_LINK_SELECT} WHERE a.team_id = ? ORDER BY a.effective_from, a.id"),
        [team_id.into()],
    ))
    .await?
    .iter()
    .map(map_team_link)
    .collect()
}

/// Links a team to a Classe horaire from a date (today or later). A link already starting that
/// day is replaced; earlier links stay as history and their review is settled.
pub async fn set_team_schedule(
    db: &DatabaseConnection,
    input: TeamScheduleAssignmentInput,
    actor_id: i64,
) -> AppResult<Vec<TeamScheduleAssignment>> {
    let from = parse_date(&input.effective_from, "TIMETABLE_DATE_INVALID")?;
    require_not_past(from)?;
    if let Some(class_id) = input.schedule_reference_value_id {
        crate::reference::schedule_patterns::assert_schedule_reference_value_active(db, class_id).await?;
    }
    let txn = db.begin().await?;
    if txn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT 1 AS x FROM teams WHERE id = ? AND deleted_at IS NULL",
            [input.team_id.into()],
        ))
        .await?
        .is_none()
    {
        return Err(AppError::NotFound {
            entity: "Team".into(),
            id: input.team_id.to_string(),
        });
    }
    let now = now_text();
    let updated = txn
        .execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE team_schedule_assignments SET schedule_reference_value_id = ?, review_status = NULL, \
             row_version = row_version + 1, updated_at = ? WHERE team_id = ? AND effective_from = ?",
            [
                input.schedule_reference_value_id.into(),
                now.clone().into(),
                input.team_id.into(),
                from.to_string().into(),
            ],
        ))
        .await?;
    if updated.rows_affected() == 0 {
        txn.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT INTO team_schedule_assignments \
             (entity_sync_id, team_id, schedule_reference_value_id, effective_from, review_status, row_version, \
              created_by_id, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, 1, ?, ?, ?)",
            [
                crate::sync::identity::new_entity_sync_id().into(),
                input.team_id.into(),
                input.schedule_reference_value_id.into(),
                from.to_string().into(),
                actor_id.into(),
                now.clone().into(),
                now.clone().into(),
            ],
        ))
        .await?;
    }
    settle_team_review(&txn, input.team_id, &now).await?;
    txn.commit().await?;
    list_team_schedule(db, input.team_id).await
}

/// A planner confirms the team's Classe horaire link as migrated.
pub async fn confirm_team_schedule_review(
    db: &DatabaseConnection,
    team_id: i64,
) -> AppResult<Vec<TeamScheduleAssignment>> {
    settle_team_review(db, team_id, &now_text()).await?;
    list_team_schedule(db, team_id).await
}

async fn settle_team_review(conn: &impl ConnectionTrait, team_id: i64, now: &str) -> AppResult<()> {
    conn.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE team_schedule_assignments SET review_status = NULL, row_version = row_version + 1, updated_at = ? \
         WHERE team_id = ? AND review_status IS NOT NULL",
        [now.into(), team_id.into()],
    ))
    .await?;
    Ok(())
}

// ═══════════════════════════════════════════════════════════════════════════════
// Person exceptions
// ═══════════════════════════════════════════════════════════════════════════════

const EXCEPTION_SELECT: &str = "SELECT x.id, x.entity_sync_id, x.personnel_id, x.schedule_reference_value_id, \
        rv.code AS schedule_code, rv.label AS schedule_label, x.work_percent, x.valid_from, x.valid_to, x.reason, \
        x.row_version \
     FROM personnel_schedule_exceptions x LEFT JOIN reference_values rv ON rv.id = x.schedule_reference_value_id";

fn map_exception(r: &sea_orm::QueryResult) -> AppResult<PersonnelScheduleException> {
    Ok(PersonnelScheduleException {
        id: r.try_get("", "id").map_err(|e| decode_err("id", e))?,
        entity_sync_id: r
            .try_get("", "entity_sync_id")
            .map_err(|e| decode_err("entity_sync_id", e))?,
        personnel_id: r
            .try_get("", "personnel_id")
            .map_err(|e| decode_err("personnel_id", e))?,
        schedule_reference_value_id: r.try_get("", "schedule_reference_value_id").ok().flatten(),
        schedule_code: r.try_get("", "schedule_code").ok().flatten(),
        schedule_label: r.try_get("", "schedule_label").ok().flatten(),
        work_percent: r.try_get("", "work_percent").ok().flatten(),
        valid_from: r.try_get("", "valid_from").map_err(|e| decode_err("valid_from", e))?,
        valid_to: r.try_get("", "valid_to").ok().flatten(),
        reason: r.try_get("", "reason").ok().flatten(),
        row_version: r.try_get("", "row_version").map_err(|e| decode_err("row_version", e))?,
    })
}

pub async fn list_personnel_schedule_exceptions(
    db: &impl ConnectionTrait,
    personnel_id: i64,
) -> AppResult<Vec<PersonnelScheduleException>> {
    db.query_all(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        format!("{EXCEPTION_SELECT} WHERE x.personnel_id = ? ORDER BY x.valid_from, x.id"),
        [personnel_id.into()],
    ))
    .await?
    .iter()
    .map(map_exception)
    .collect()
}

async fn get_exception(db: &impl ConnectionTrait, id: i64) -> AppResult<PersonnelScheduleException> {
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!("{EXCEPTION_SELECT} WHERE x.id = ?"),
            [id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "PersonnelScheduleException".into(),
            id: id.to_string(),
        })?;
    map_exception(&row)
}

/// Records a dated exception (another Classe horaire and/or a part-time percentage). An
/// exception that has started can only be ended (its end date, today or later); one not yet
/// started can be changed freely. Exceptions of a person may not overlap.
pub async fn upsert_personnel_schedule_exception(
    db: &DatabaseConnection,
    input: PersonnelScheduleExceptionInput,
    actor_id: i64,
) -> AppResult<PersonnelScheduleException> {
    let from = parse_date(&input.valid_from, "TIMETABLE_DATE_INVALID")?;
    let to = match input.valid_to.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => Some(parse_date(raw, "TIMETABLE_DATE_INVALID")?),
        None => None,
    };
    if to.is_some_and(|t| t < from) {
        return Err(issue(
            "TIMETABLE_PERIOD_INVALID",
            "The end date comes before the start date.",
        ));
    }
    if input.schedule_reference_value_id.is_none() && input.work_percent.is_none() {
        return Err(issue(
            "TIMETABLE_EXCEPTION_EMPTY",
            "Choose another Classe horaire, a part-time percentage, or both.",
        ));
    }
    if let Some(p) = input.work_percent {
        if !p.is_finite() || p <= 0.0 || p > 100.0 {
            return Err(issue(
                "TIMETABLE_WORK_PERCENT_RANGE",
                "Enter the part-time percentage between 1 and 100.",
            ));
        }
    }
    if let Some(class_id) = input.schedule_reference_value_id {
        crate::reference::schedule_patterns::assert_schedule_reference_value_active(db, class_id).await?;
    }
    let reason = input
        .reason
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let txn = db.begin().await?;
    let current = match input.id {
        Some(id) => Some(get_exception(&txn, id).await?),
        None => None,
    };
    match &current {
        Some(c) if parse_date(&c.valid_from, "TIMETABLE_DATE_INVALID")? <= today() => {
            // Started: only its end may move, and not into the past.
            let same = c.personnel_id == input.personnel_id
                && c.schedule_reference_value_id == input.schedule_reference_value_id
                && c.work_percent == input.work_percent
                && c.valid_from == from.to_string();
            if !same {
                return Err(issue(
                    "TIMETABLE_EXCEPTION_STARTED",
                    "This exception has started: you can only set its end date; add a new one for other changes.",
                ));
            }
            if let Some(t) = to {
                if t < today() {
                    require_not_past(t)?;
                }
            }
        }
        _ => require_not_past(from)?,
    }
    let overlapping = txn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT valid_from FROM personnel_schedule_exceptions \
             WHERE personnel_id = ? AND id <> ? AND valid_from <= COALESCE(?, '9999-12-31') \
               AND COALESCE(valid_to, '9999-12-31') >= ? LIMIT 1",
            [
                input.personnel_id.into(),
                input.id.unwrap_or(0).into(),
                to.map(|d| d.to_string()).into(),
                from.to_string().into(),
            ],
        ))
        .await?;
    if let Some(row) = overlapping {
        let other: String = row.try_get("", "valid_from").map_err(|e| decode_err("valid_from", e))?;
        return Err(issue_with(
            "TIMETABLE_EXCEPTION_OVERLAP",
            "Another exception of this person covers part of these dates.",
            &[("from", other)],
        ));
    }
    let now = now_text();
    let id = if let Some(c) = current {
        let res = txn
            .execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "UPDATE personnel_schedule_exceptions SET schedule_reference_value_id = ?, work_percent = ?, \
                 valid_from = ?, valid_to = ?, reason = ?, row_version = row_version + 1, updated_at = ? \
                 WHERE id = ? AND row_version = ?",
                [
                    input.schedule_reference_value_id.into(),
                    input.work_percent.into(),
                    from.to_string().into(),
                    to.map(|d| d.to_string()).into(),
                    reason.into(),
                    now.into(),
                    c.id.into(),
                    input.expected_row_version.unwrap_or(c.row_version).into(),
                ],
            ))
            .await?;
        if res.rows_affected() == 0 {
            return Err(issue(
                "RECORD_CHANGED_ELSEWHERE",
                "This record was changed by someone else; reload and try again.",
            ));
        }
        c.id
    } else {
        if txn
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT 1 AS x FROM personnel WHERE id = ?",
                [input.personnel_id.into()],
            ))
            .await?
            .is_none()
        {
            return Err(AppError::NotFound {
                entity: "Personnel".into(),
                id: input.personnel_id.to_string(),
            });
        }
        txn.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT INTO personnel_schedule_exceptions \
             (entity_sync_id, personnel_id, schedule_reference_value_id, work_percent, valid_from, valid_to, reason, \
              row_version, created_by_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)",
            [
                crate::sync::identity::new_entity_sync_id().into(),
                input.personnel_id.into(),
                input.schedule_reference_value_id.into(),
                input.work_percent.into(),
                from.to_string().into(),
                to.map(|d| d.to_string()).into(),
                reason.into(),
                actor_id.into(),
                now.clone().into(),
                now.into(),
            ],
        ))
        .await?;
        txn.query_one(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT last_insert_rowid() AS id".to_string(),
        ))
        .await?
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("no id after insert")))?
        .try_get("", "id")
        .map_err(|e| decode_err("id", e))?
    };
    let saved = get_exception(&txn, id).await?;
    txn.commit().await?;
    Ok(saved)
}

/// Removes an exception that has not started yet (a started one is ended instead).
pub async fn delete_personnel_schedule_exception(db: &DatabaseConnection, id: i64) -> AppResult<()> {
    let current = get_exception(db, id).await?;
    if parse_date(&current.valid_from, "TIMETABLE_DATE_INVALID")? <= today() {
        return Err(issue(
            "TIMETABLE_EXCEPTION_STARTED",
            "This exception has started: you can only set its end date; add a new one for other changes.",
        ));
    }
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "DELETE FROM personnel_schedule_exceptions WHERE id = ?",
        [id.into()],
    ))
    .await?;
    Ok(())
}

// ═══════════════════════════════════════════════════════════════════════════════
// Resolution (used by capacity)
// ═══════════════════════════════════════════════════════════════════════════════

/// Dated versions of the Classes horaires a computation needs, loaded once.
#[derive(Default)]
pub struct ClassBook {
    versions: HashMap<i64, Vec<(NaiveDate, ScheduleClassVersion)>>,
}

impl ClassBook {
    pub async fn load(db: &impl ConnectionTrait, class_ids: &HashSet<i64>) -> AppResult<Self> {
        let mut versions: HashMap<i64, Vec<(NaiveDate, ScheduleClassVersion)>> = HashMap::new();
        for id in class_ids {
            for v in list_class_versions(db, Some(*id)).await? {
                if let Ok(from) = NaiveDate::parse_from_str(&v.effective_from, "%Y-%m-%d") {
                    versions.entry(*id).or_default().push((from, v));
                }
            }
        }
        for list in versions.values_mut() {
            list.sort_by_key(|(from, v)| (*from, v.id));
        }
        Ok(Self { versions })
    }

    /// The version of `class_id` in force on `day`.
    pub fn version_on(&self, class_id: i64, day: NaiveDate) -> Option<&ScheduleClassVersion> {
        self.versions
            .get(&class_id)?
            .iter()
            .rev()
            .find(|(from, _)| *from <= day)
            .map(|(_, v)| v)
    }

    /// The cycle day of `version` on `day`.
    pub fn line_on(version: &ScheduleClassVersion, day: NaiveDate) -> Option<&ScheduleCycleDay> {
        let start = version
            .rotation_start_date
            .as_deref()
            .and_then(|s| NaiveDate::parse_from_str(s, "%Y-%m-%d").ok());
        let n = cycle_day_of(day, version.cycle_length_days, start);
        version.days.iter().find(|d| d.cycle_day == n)
    }
}

/// A team's links, newest last, for picking the Classe horaire in force on a day.
pub async fn team_links(db: &impl ConnectionTrait, team_id: i64) -> AppResult<Vec<(NaiveDate, Option<i64>)>> {
    Ok(list_team_schedule(db, team_id)
        .await?
        .into_iter()
        .filter_map(|l| {
            NaiveDate::parse_from_str(&l.effective_from, "%Y-%m-%d")
                .ok()
                .map(|d| (d, l.schedule_reference_value_id))
        })
        .collect())
}

/// The link in force on `day` (links sorted oldest first).
pub fn link_on(links: &[(NaiveDate, Option<i64>)], day: NaiveDate) -> Option<i64> {
    links.iter().rev().find(|(from, _)| *from <= day).and_then(|(_, c)| *c)
}

/// A person's exceptions as date ranges.
pub struct ExceptionSpan {
    pub from: NaiveDate,
    pub to: Option<NaiveDate>,
    pub class_id: Option<i64>,
    pub work_percent: Option<f64>,
}

pub async fn exception_spans(db: &impl ConnectionTrait, personnel_id: i64) -> AppResult<Vec<ExceptionSpan>> {
    Ok(list_personnel_schedule_exceptions(db, personnel_id)
        .await?
        .into_iter()
        .filter_map(|x| {
            Some(ExceptionSpan {
                from: NaiveDate::parse_from_str(&x.valid_from, "%Y-%m-%d").ok()?,
                to: x
                    .valid_to
                    .as_deref()
                    .and_then(|t| NaiveDate::parse_from_str(t, "%Y-%m-%d").ok()),
                class_id: x.schedule_reference_value_id,
                work_percent: x.work_percent,
            })
        })
        .collect())
}

pub fn exception_on(spans: &[ExceptionSpan], day: NaiveDate) -> Option<&ExceptionSpan> {
    spans
        .iter()
        .rev()
        .find(|s| s.from <= day && s.to.is_none_or(|t| t >= day))
}
