//! WO labor tracking — intervener time entries and hours accumulation.
//!
//! Phase 2 - Sub-phase 05 - File 02 - Sprint S1.
//!
//! `work_order_interveners` records per-person labor segments: start time, end time,
//! computed or manually entered hours, and hourly rate. The aggregate
//! `active_labor_hours` on `work_orders` is written back at mechanical completion.
//!
//! Business rules:
//!   - Entries may be added when WO is not yet closed/cancelled.
//!   - If both `started_at` and `ended_at` are provided at insert, `hours_worked` is
//!     auto-computed from the elapsed duration.
//!   - `remove_labor_entry` is only allowed while the WO is in draft, planned, or assigned.

use crate::errors::{AppError, AppResult};
use crate::wo::workflow::state_machine::status_i18n_key;
use chrono::{DateTime, TimeZone, Utc};
use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement, TransactionTrait};
use serde::{Deserialize, Serialize};

// ═══════════════════════════════════════════════════════════════════════════════
// Types
// ═══════════════════════════════════════════════════════════════════════════════

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WoIntervener {
    pub id: i64,
    pub work_order_id: i64,
    /// Login of the person, when they have one.
    pub intervener_id: Option<i64>,
    /// The person (personnel register) — set for everyone booked since migration 190.
    #[serde(default)]
    pub personnel_id: Option<i64>,
    /// Paid at the overtime rate.
    #[serde(default)]
    pub is_overtime: bool,
    pub skill_id: Option<i64>,
    pub started_at: Option<String>,
    pub ended_at: Option<String>,
    pub hours_worked: Option<f64>,
    pub hourly_rate: Option<f64>,
    pub notes: Option<String>,
    /// The person's name (personnel register), else the login's display name.
    #[serde(default)]
    pub intervener_display_name: Option<String>,
    /// Skill label from reference_values when skill_id is set.
    #[serde(default)]
    pub skill_label: Option<String>,
    /// How `hourly_rate` was obtained: `provided` | `rate_card` | `missing`.
    #[serde(default = "default_rate_source")]
    pub rate_source: String,
}

fn default_rate_source() -> String {
    "missing".to_string()
}

#[derive(Debug, Clone, Deserialize)]
pub struct AddLaborInput {
    pub wo_id: i64,
    pub intervener_id: i64,
    pub skill_id: Option<i64>,
    pub started_at: Option<String>,
    pub ended_at: Option<String>,
    pub hours_worked: Option<f64>,
    pub hourly_rate: Option<f64>,
    pub notes: Option<String>,
}

// ═══════════════════════════════════════════════════════════════════════════════
// Helpers
// ═══════════════════════════════════════════════════════════════════════════════

fn decode_err(field: &str, e: sea_orm::DbErr) -> AppError {
    AppError::Internal(anyhow::anyhow!("WoIntervener row decode error for '{field}': {e}"))
}

fn map_intervener(row: &sea_orm::QueryResult) -> AppResult<WoIntervener> {
    let hourly_rate = row
        .try_get::<Option<f64>>("", "hourly_rate")
        .map_err(|e| decode_err("hourly_rate", e))?;
    Ok(WoIntervener {
        id: row.try_get::<i64>("", "id").map_err(|e| decode_err("id", e))?,
        work_order_id: row
            .try_get::<i64>("", "work_order_id")
            .map_err(|e| decode_err("work_order_id", e))?,
        intervener_id: row
            .try_get::<Option<i64>>("", "intervener_id")
            .map_err(|e| decode_err("intervener_id", e))?,
        personnel_id: row
            .try_get::<Option<i64>>("", "personnel_id")
            .map_err(|e| decode_err("personnel_id", e))?,
        is_overtime: row
            .try_get::<i64>("", "is_overtime")
            .map_err(|e| decode_err("is_overtime", e))?
            != 0,
        skill_id: row
            .try_get::<Option<i64>>("", "skill_id")
            .map_err(|e| decode_err("skill_id", e))?,
        started_at: row
            .try_get::<Option<String>>("", "started_at")
            .map_err(|e| decode_err("started_at", e))?,
        ended_at: row
            .try_get::<Option<String>>("", "ended_at")
            .map_err(|e| decode_err("ended_at", e))?,
        hours_worked: row
            .try_get::<Option<f64>>("", "hours_worked")
            .map_err(|e| decode_err("hours_worked", e))?,
        hourly_rate,
        notes: row
            .try_get::<Option<String>>("", "notes")
            .map_err(|e| decode_err("notes", e))?,
        intervener_display_name: row
            .try_get::<Option<String>>("", "intervener_display_name")
            .unwrap_or(None),
        skill_label: row.try_get::<Option<String>>("", "skill_label").unwrap_or(None),
        // Persisted snapshot — treat non-null as rate_card (or prior override).
        rate_source: if hourly_rate.is_some() {
            "rate_card".to_string()
        } else {
            "missing".to_string()
        },
    })
}

const LABOR_SELECT: &str = "\
    SELECT woi.id, woi.work_order_id, woi.intervener_id, woi.personnel_id, woi.is_overtime, woi.skill_id, \
    woi.started_at, woi.ended_at, woi.hours_worked, woi.hourly_rate, woi.notes, \
    COALESCE(p.full_name, ua.display_name, ua.username) AS intervener_display_name, \
    rv.label AS skill_label \
 FROM work_order_interveners woi \
 LEFT JOIN user_accounts ua ON ua.id = woi.intervener_id \
 LEFT JOIN personnel p ON p.id = COALESCE(woi.personnel_id, ua.personnel_id) \
 LEFT JOIN reference_values rv ON rv.id = woi.skill_id";

/// Load the WO status code for a guard check.
async fn load_wo_status_code(db: &impl ConnectionTrait, wo_id: i64) -> AppResult<String> {
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT wos.code AS status_code \
             FROM work_orders wo \
             JOIN work_order_statuses wos ON wos.id = wo.status_id \
             WHERE wo.id = ?",
            [wo_id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "WorkOrder".into(),
            id: wo_id.to_string(),
        })?;
    row.try_get::<String>("", "status_code")
        .map_err(|e| decode_err("status_code", e))
}

/// Compute elapsed hours between two ISO timestamp strings.
/// Returns `None` if either string is not parseable.
fn elapsed_hours(start: &str, end: &str) -> Option<f64> {
    signed_elapsed_hours(start, end).filter(|h| *h > 0.0)
}

/// Hours from `start` to `end`, negative or zero when the end is not after the start.
fn signed_elapsed_hours(start: &str, end: &str) -> Option<f64> {
    let parse = |s: &str| -> Option<chrono::DateTime<chrono::FixedOffset>> {
        chrono::DateTime::parse_from_rfc3339(s).ok().or_else(|| {
            chrono::NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M:%SZ")
                .ok()
                .map(|dt| dt.and_utc().fixed_offset())
        })
    };
    let s = parse(start)?;
    let e = parse(end)?;
    Some(e.signed_duration_since(s).num_seconds() as f64 / 3600.0)
}

/// Clock tolerance of labour times: a time may be this much later than this device's clock, and an
/// end this much earlier than a start recorded by another device.
const CLOCK_TOLERANCE_MINUTES: i64 = 5;

/// Stable codes of the labour refusals (texts in `errors:gateError`).
pub mod labor_codes {
    pub const WRONG_STATUS: &str = "GATE_LABOR_WRONG_STATUS";
}

/// Labour is booked and closed only while the WO is in progress or on hold (as task results and
/// tool use, `wo::tasks::TASK_RECORDING_STATUSES`).
fn require_labor_recording_status(status_code: &str) -> AppResult<()> {
    if crate::wo::tasks::TASK_RECORDING_STATUSES.contains(&status_code) {
        return Ok(());
    }
    Err(AppError::ValidationFailed(vec![format!(
        "{}:status={status_code}: La main-d'œuvre ne se saisit ou ne se clôture que pendant l'exécution (en cours ou \
         en attente), pas au statut '{status_code}'. (Labour is recorded only while the work order is in progress or \
         on hold.)",
        labor_codes::WRONG_STATUS
    )]))
}

/// Labour entries still open when their WO is cancelled or closed are closed at that moment, in the
/// same transaction (lead decision, AU-99 review N3): no entry stays open on a WO where labour can
/// no longer be closed. Hours not entered are counted from the start to `at`; the note says why, and
/// the WO's audit trail records how many were closed. Returns that number.
pub(crate) async fn close_open_labor_at_end(
    conn: &impl ConnectionTrait,
    wo_id: i64,
    at: &str,
    actor_id: i64,
    end: LaborEnd,
) -> AppResult<u64> {
    let (note, action) = match end {
        LaborEnd::Cancelled => ("Clôturée par l'annulation de l'OT", "labor_closed_by_cancellation"),
        LaborEnd::Closed => ("Clôturée par la clôture de l'OT", "labor_closed_by_closeout"),
    };
    let closed = conn
        .execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE work_order_interveners SET \
                ended_at = ?, \
                hours_worked = CASE \
                    WHEN COALESCE(hours_worked, 0) > 0 THEN hours_worked \
                    WHEN started_at IS NOT NULL AND julianday(?) > julianday(started_at) \
                        THEN ROUND((julianday(?) - julianday(started_at)) * 24, 2) \
                    ELSE hours_worked END, \
                notes = CASE WHEN notes IS NULL OR trim(notes) = '' THEN ? ELSE notes || ' — ' || ? END, \
                changed_by_id = ? \
             WHERE work_order_id = ? AND ended_at IS NULL",
            [
                at.into(),
                at.into(),
                at.into(),
                note.into(),
                note.into(),
                actor_id.into(),
                wo_id.into(),
            ],
        ))
        .await?
        .rows_affected();
    if closed > 0 {
        crate::wo::audit::insert_wo_change_event(
            conn,
            &crate::wo::audit::WoAuditInput {
                wo_id: Some(wo_id),
                action: action.into(),
                actor_id: Some(actor_id),
                summary: Some(format!(
                    "{closed} entrée(s) de main-d'œuvre ouverte(s) clôturée(s) : {note}"
                )),
                details_json: Some(serde_json::json!({ "closed": closed, "at": at }).to_string()),
                requires_step_up: false,
                apply_result: "applied".into(),
            },
        )
        .await?;
    }
    Ok(closed)
}

/// Why open labour is closed by the WO's end ([`close_open_labor_at_end`]).
#[derive(Debug, Clone, Copy)]
pub(crate) enum LaborEnd {
    Cancelled,
    Closed,
}

// ═══════════════════════════════════════════════════════════════════════════════
// A) add_labor_entry
// ═══════════════════════════════════════════════════════════════════════════════

/// `changed_by`: the person booking the labour (`work_order_interveners.changed_by_id`, migration
/// 309; the author re-checked on arrival by `wo::lines_sync_check`). `None` only where no person
/// acts.
pub async fn add_labor_entry_by(
    db: &DatabaseConnection,
    input: AddLaborInput,
    changed_by: Option<i64>,
) -> AppResult<WoIntervener> {
    add_labor_entry_in(db, input, changed_by, &chrono::Local).await
}

/// [`add_labor_entry_by`] with the time zone whose calendar day prices the labour.
pub(crate) async fn add_labor_entry_in<Tz: TimeZone>(
    db: &DatabaseConnection,
    input: AddLaborInput,
    changed_by: Option<i64>,
    tz: &Tz,
) -> AppResult<WoIntervener> {
    let personnel_id = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT ua.personnel_id FROM user_accounts ua JOIN personnel p ON p.id = ua.personnel_id \
             WHERE ua.id = ? AND ua.deleted_at IS NULL",
            [input.intervener_id.into()],
        ))
        .await?
        .and_then(|row| row.try_get::<Option<i64>>("", "personnel_id").ok())
        .flatten();
    book_labor(
        db,
        LaborBooking {
            wo_id: input.wo_id,
            intervener_id: Some(input.intervener_id),
            personnel_id,
            is_overtime: false,
            skill_id: input.skill_id,
            started_at: input.started_at,
            ended_at: input.ended_at,
            hours_worked: input.hours_worked,
            hourly_rate: input.hourly_rate,
            notes: input.notes,
            changed_by,
        },
        tz,
    )
    .await
}

/// [`add_labor_entry_by`] without a person (test helpers).
#[cfg(test)]
pub async fn add_labor_entry(db: &DatabaseConnection, input: AddLaborInput) -> AppResult<WoIntervener> {
    add_labor_entry_by(db, input, None).await
}

/// Labour for a person of the register, with or without a login (contractor technicians,
/// shop-floor staff). Their login, when they have one, is recorded too.
#[derive(Debug, Clone, Deserialize)]
pub struct AddPersonnelLaborInput {
    pub wo_id: i64,
    pub personnel_id: i64,
    #[serde(default)]
    pub is_overtime: bool,
    pub skill_id: Option<i64>,
    pub started_at: Option<String>,
    pub ended_at: Option<String>,
    pub hours_worked: Option<f64>,
    pub hourly_rate: Option<f64>,
    pub notes: Option<String>,
}

/// `changed_by`: the person booking the labour (as [`add_labor_entry_by`]).
pub async fn add_personnel_labor_entry(
    db: &DatabaseConnection,
    input: AddPersonnelLaborInput,
    changed_by: Option<i64>,
) -> AppResult<WoIntervener> {
    let person = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT p.employment_status, \
                    (SELECT ua.id FROM user_accounts ua \
                      WHERE ua.personnel_id = p.id AND ua.deleted_at IS NULL AND ua.is_active = 1 \
                      ORDER BY ua.id LIMIT 1) AS user_id \
             FROM personnel p WHERE p.id = ?",
            [input.personnel_id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "Personnel".into(),
            id: input.personnel_id.to_string(),
        })?;
    let status: String = person.try_get("", "employment_status").unwrap_or_default();
    if status != "active" {
        return Err(crate::errors::org_validation_failed(
            "LABOR_PERSON_INACTIVE",
            "This person is no longer active: labour cannot be booked to them.",
            std::collections::HashMap::new(),
        ));
    }
    book_labor(
        db,
        LaborBooking {
            wo_id: input.wo_id,
            intervener_id: person.try_get::<Option<i64>>("", "user_id").ok().flatten(),
            personnel_id: Some(input.personnel_id),
            is_overtime: input.is_overtime,
            skill_id: input.skill_id,
            started_at: input.started_at,
            ended_at: input.ended_at,
            hours_worked: input.hours_worked,
            hourly_rate: input.hourly_rate,
            notes: input.notes,
            changed_by,
        },
        &chrono::Local,
    )
    .await
}

struct LaborBooking {
    wo_id: i64,
    intervener_id: Option<i64>,
    personnel_id: Option<i64>,
    is_overtime: bool,
    skill_id: Option<i64>,
    started_at: Option<String>,
    ended_at: Option<String>,
    hours_worked: Option<f64>,
    hourly_rate: Option<f64>,
    notes: Option<String>,
    changed_by: Option<i64>,
}

/// The calendar day in `tz` a labour entry is priced at: the day of its start, else of its end, else
/// of `now`. The form shows the rate of that same local day before the entry is saved.
fn work_day<Tz: TimeZone>(started_at: Option<&str>, ended_at: Option<&str>, now: DateTime<Utc>, tz: &Tz) -> String {
    let at = [started_at, ended_at]
        .into_iter()
        .flatten()
        .find_map(|raw| crate::wo::time::parse_utc_timestamp(raw, "started_at").ok())
        .unwrap_or(now);
    crate::clock::day_in(at, tz)
}

async fn book_labor<Tz: TimeZone>(db: &DatabaseConnection, input: LaborBooking, tz: &Tz) -> AppResult<WoIntervener> {
    let txn = db.begin().await?;
    let status_code = load_wo_status_code(&txn, input.wo_id).await?;
    require_labor_recording_status(&status_code)?;

    // Labour is recorded after the fact: a start or end later than now (clock tolerance aside)
    // would book hours that have not been worked.
    let latest_allowed = crate::clock::now() + chrono::Duration::minutes(CLOCK_TOLERANCE_MINUTES);
    for (raw, field) in [(&input.started_at, "started_at"), (&input.ended_at, "ended_at")] {
        if let Some(raw) = raw.as_deref().filter(|s| !s.trim().is_empty()) {
            let at = crate::wo::time::parse_utc_timestamp(raw, field)?;
            if at > latest_allowed {
                return Err(AppError::ValidationFailed(vec![
                    "GATE_WO_LABOR_FUTURE: Les heures de main-d'œuvre ne peuvent pas être dans le futur.".to_string(),
                ]));
            }
        }
    }

    // The person must hold what the work order requires (or a supervisor override must have
    // been recorded beforehand — `record_qualification_override`).
    match (input.personnel_id, input.intervener_id) {
        (Some(pid), _) => {
            crate::qualification::gate::enforce_work_order_assignment(&txn, pid, input.wo_id, None).await?;
        }
        // A login without a personnel card cannot be checked: refused when anything is required.
        (None, Some(uid)) => crate::qualification::gate::enforce_user_on_work_order(&txn, uid, input.wo_id).await?,
        (None, None) => {}
    }

    // Hours from the two timestamps; hours given with them are the net time (a break deducted)
    // and are kept when they fit in the span (L1-36).
    let computed_hours = match (&input.started_at, &input.ended_at) {
        (Some(s), Some(e)) => match signed_elapsed_hours(s, e) {
            Some(gross) if gross <= 0.0 => {
                return Err(AppError::ValidationFailed(vec![
                    "GATE_WO_LABOR_END_BEFORE_START: La fin doit être après le début.".to_string(),
                ]));
            }
            Some(gross) => match input.hours_worked {
                Some(net) if net > 0.0 && net <= gross + 1e-9 => Some(net),
                _ => Some(gross),
            },
            None => input.hours_worked,
        },
        _ => input.hours_worked,
    };

    let (resolved_rate, rate_source) = if let Some(rate) = input.hourly_rate {
        (Some(rate), "provided".to_string())
    } else {
        // Frozen at booking: the rate card valid on the day the work was done, on the calendar of
        // the device that books it — a later card change never re-prices it, and every PC reads
        // the stored rate.
        let work_day = work_day(
            input.started_at.as_deref(),
            input.ended_at.as_deref(),
            crate::clock::now(),
            tz,
        );
        match input.personnel_id {
            Some(pid) => match crate::personnel::queries::resolve_rate_pair_on(&txn, pid, &work_day).await? {
                Some((normal, overtime)) => (
                    Some(if input.is_overtime { overtime } else { normal }),
                    "rate_card".to_string(),
                ),
                None => (None, "missing".to_string()),
            },
            None => (None, "missing".to_string()),
        }
    };

    txn.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "INSERT INTO work_order_interveners \
         (work_order_id, intervener_id, personnel_id, is_overtime, skill_id, started_at, ended_at, hours_worked, \
          hourly_rate, notes, entity_sync_id, changed_by_id) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [
            input.wo_id.into(),
            input.intervener_id.into(),
            input.personnel_id.into(),
            i64::from(input.is_overtime).into(),
            input.skill_id.into(),
            input.started_at.clone().into(),
            input.ended_at.clone().into(),
            computed_hours.into(),
            resolved_rate.into(),
            input.notes.clone().into(),
            crate::sync::identity::new_entity_sync_id().into(),
            input.changed_by.into(),
        ],
    ))
    .await?;

    // Return the inserted row
    let row = txn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!("{LABOR_SELECT} WHERE woi.rowid = last_insert_rowid()"),
            [],
        ))
        .await?
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("Failed to re-read labor entry after insert")))?;
    let mut entry = map_intervener(&row)?;
    entry.rate_source = rate_source;
    txn.commit().await?;
    Ok(entry)
}

// ═══════════════════════════════════════════════════════════════════════════════
// B) close_labor_entry
// ═══════════════════════════════════════════════════════════════════════════════

pub async fn close_labor_entry(
    db: &DatabaseConnection,
    intervener_id: i64,
    ended_at: String,
    actor_id: i64,
) -> AppResult<WoIntervener> {
    let txn = db.begin().await?;

    // Load the entry to validate it's open and compute elapsed hours
    let row = txn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!("{LABOR_SELECT} WHERE woi.id = ?"),
            [intervener_id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "WoIntervener".into(),
            id: intervener_id.to_string(),
        })?;

    let entry = map_intervener(&row)?;
    require_labor_recording_status(&load_wo_status_code(&txn, entry.work_order_id).await?)?;

    if entry.ended_at.is_some() {
        return Err(AppError::ValidationFailed(vec![
            "GATE_WO_LABOR_ALREADY_CLOSED: Cette entrée de main-d'œuvre est déjà clôturée.".to_string(),
        ]));
    }

    let tolerance = chrono::Duration::minutes(CLOCK_TOLERANCE_MINUTES);
    let latest_allowed = crate::clock::now() + tolerance;
    // A start that cannot be read gives no hours and nothing to compare the end with.
    let start = entry.started_at.as_deref().and_then(|raw| {
        crate::wo::time::parse_utc_timestamp(raw, "started_at")
            .ok()
            .map(|at| (raw, at))
    });
    // No end can be right for a start still to come: only its author can correct the start.
    if start.is_some_and(|(_, at)| at > latest_allowed) {
        return Err(AppError::ValidationFailed(vec![
            "GATE_WO_LABOR_START_IN_FUTURE: Le début enregistré est dans le futur. La personne qui l'a saisi doit le \
             corriger sur son téléphone."
                .to_string(),
        ]));
    }
    let end = crate::wo::time::parse_utc_timestamp(&ended_at, "ended_at")?;
    if end > latest_allowed {
        return Err(AppError::ValidationFailed(vec![
            "GATE_WO_LABOR_FUTURE: Les heures de main-d'œuvre ne peuvent pas être dans le futur.".to_string(),
        ]));
    }
    let ended_at = match start {
        Some((_, at)) if at - end > tolerance => {
            return Err(AppError::ValidationFailed(vec![
                "GATE_WO_LABOR_END_BEFORE_START: La fin doit être après le début.".to_string(),
            ]));
        }
        // Started by a device whose clock is a little ahead: the entry ends at its start, so that
        // no stored end precedes its start.
        Some((raw, at)) if end < at => raw.to_string(),
        _ => ended_at,
    };

    // Compute elapsed hours if started_at is available
    let computed_hours = entry
        .started_at
        .as_deref()
        .and_then(|s| elapsed_hours(s, &ended_at))
        .or(entry.hours_worked);

    txn.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE work_order_interveners SET ended_at = ?, hours_worked = ?, changed_by_id = ? WHERE id = ?",
        [
            ended_at.clone().into(),
            computed_hours
                .map(sea_orm::Value::from)
                .unwrap_or(sea_orm::Value::from(None::<f64>)),
            actor_id.into(),
            intervener_id.into(),
        ],
    ))
    .await?;

    // Return updated row
    let updated = txn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!("{LABOR_SELECT} WHERE woi.id = ?"),
            [intervener_id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "WoIntervener".into(),
            id: intervener_id.to_string(),
        })?;
    let entry = map_intervener(&updated)?;
    txn.commit().await?;
    Ok(entry)
}

// ═══════════════════════════════════════════════════════════════════════════════
// B1b) correct_own_labor_entry — a person corrects the times of their own entry
// ═══════════════════════════════════════════════════════════════════════════════

/// Corrects the start and end of an entry booked to `actor_id` (a timer started late, or stopped
/// after the break), while labour can still be recorded. A running entry keeps running: only its
/// start is corrected. A finished one keeps an end. Its hours are the new span; the rate frozen at
/// booking is kept.
pub async fn correct_own_labor_entry(
    db: &DatabaseConnection,
    intervener_id: i64,
    started_at: String,
    ended_at: Option<String>,
    actor_id: i64,
) -> AppResult<WoIntervener> {
    let txn = db.begin().await?;
    let row = txn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!("{LABOR_SELECT} WHERE woi.id = ?"),
            [intervener_id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "WoIntervener".into(),
            id: intervener_id.to_string(),
        })?;
    let entry = map_intervener(&row)?;
    require_labor_recording_status(&load_wo_status_code(&txn, entry.work_order_id).await?)?;

    let own = txn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT 1 AS own FROM work_order_interveners woi WHERE woi.id = ? AND (woi.intervener_id = ? \
                OR woi.personnel_id = (SELECT personnel_id FROM user_accounts WHERE id = ?))",
            [intervener_id.into(), actor_id.into(), actor_id.into()],
        ))
        .await?
        .is_some();
    if !own {
        return Err(AppError::ValidationFailed(vec![
            "GATE_WO_LABOR_NOT_OWN: Vous ne pouvez corriger que vos propres heures.".to_string(),
        ]));
    }
    if entry.ended_at.is_some() && ended_at.is_none() {
        return Err(AppError::ValidationFailed(vec![
            "GATE_WO_LABOR_END_REQUIRED: Indiquez l'heure de fin de cette entrée terminée.".to_string(),
        ]));
    }
    // A running entry is stopped by `close_labor_entry`, not by a correction.
    let ended_at = if entry.ended_at.is_some() { ended_at } else { None };

    let latest_allowed = crate::clock::now() + chrono::Duration::minutes(CLOCK_TOLERANCE_MINUTES);
    let times = std::iter::once((&started_at, "started_at")).chain(ended_at.as_ref().map(|e| (e, "ended_at")));
    for (raw, field) in times {
        if crate::wo::time::parse_utc_timestamp(raw, field)? > latest_allowed {
            return Err(AppError::ValidationFailed(vec![
                "GATE_WO_LABOR_FUTURE: Les heures de main-d'œuvre ne peuvent pas être dans le futur.".to_string(),
            ]));
        }
    }
    // Without an end, the hours recorded with the entry stay (a running one has none).
    let hours = match ended_at.as_deref() {
        Some(end) => {
            let Some(span) = signed_elapsed_hours(&started_at, end).filter(|span| *span > 0.0) else {
                return Err(AppError::ValidationFailed(vec![
                    "GATE_WO_LABOR_END_BEFORE_START: La fin doit être après le début.".to_string(),
                ]));
            };
            // A break deducted when the entry was booked stays deducted (L1-36).
            let deducted = match (&entry.started_at, &entry.ended_at, entry.hours_worked) {
                (Some(s), Some(e), Some(net)) if net > 0.0 => {
                    signed_elapsed_hours(s, e).map_or(0.0, |gross| (gross - net).max(0.0))
                }
                _ => 0.0,
            };
            let net = span - deducted;
            if net <= 1e-9 {
                return Err(AppError::ValidationFailed(vec![
                    "GATE_WO_LABOR_BREAK_TOO_LONG: La pause déduite est plus longue que la durée saisie.".to_string(),
                ]));
            }
            Some(net)
        }
        None => entry.hours_worked,
    };

    txn.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE work_order_interveners SET started_at = ?, ended_at = ?, hours_worked = ?, changed_by_id = ? \
         WHERE id = ?",
        [
            started_at.clone().into(),
            ended_at.clone().into(),
            hours
                .map(sea_orm::Value::from)
                .unwrap_or(sea_orm::Value::from(None::<f64>)),
            actor_id.into(),
            intervener_id.into(),
        ],
    ))
    .await?;
    crate::wo::audit::insert_wo_change_event(
        &txn,
        &crate::wo::audit::WoAuditInput {
            wo_id: Some(entry.work_order_id),
            action: "labor_corrected".into(),
            actor_id: Some(actor_id),
            summary: Some("Heures de main-d'œuvre corrigées par leur auteur".to_string()),
            details_json: Some(
                serde_json::json!({
                    "labor_id": intervener_id,
                    "before": { "started_at": entry.started_at, "ended_at": entry.ended_at, "hours_worked": entry.hours_worked },
                    "after": { "started_at": started_at, "ended_at": ended_at, "hours_worked": hours },
                })
                .to_string(),
            ),
            requires_step_up: false,
            apply_result: "applied".into(),
        },
    )
    .await?;

    let updated = txn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!("{LABOR_SELECT} WHERE woi.id = ?"),
            [intervener_id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "WoIntervener".into(),
            id: intervener_id.to_string(),
        })?;
    let entry = map_intervener(&updated)?;
    txn.commit().await?;
    Ok(entry)
}

// ═══════════════════════════════════════════════════════════════════════════════
// B2) list_labor_candidates — people who can be booked on a WO
// ═══════════════════════════════════════════════════════════════════════════════

/// A person from the personnel register who has a login (labour entries reference
/// `user_accounts`, so only linked personnel can be booked).
#[derive(Debug, Clone, Serialize)]
pub struct WoLaborCandidate {
    pub user_id: i64,
    pub personnel_id: i64,
    pub employee_code: String,
    pub full_name: String,
    pub position_name: Option<String>,
    pub availability_status: String,
}

/// Active personnel linked to an active, non-deleted login, ordered by name.
pub async fn list_labor_candidates(db: &DatabaseConnection) -> AppResult<Vec<WoLaborCandidate>> {
    let rows = db
        .query_all(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT
                (SELECT ua.id FROM user_accounts ua
                  WHERE ua.personnel_id = p.id AND ua.deleted_at IS NULL AND ua.is_active = 1
                  ORDER BY ua.id LIMIT 1) AS user_id,
                p.id AS personnel_id,
                p.employee_code,
                p.full_name,
                pos.name AS position_name,
                p.availability_status
             FROM personnel p
             LEFT JOIN positions pos ON pos.id = p.position_id
             WHERE p.employment_status = 'active'
               AND EXISTS (SELECT 1 FROM user_accounts ua
                            WHERE ua.personnel_id = p.id AND ua.deleted_at IS NULL AND ua.is_active = 1)
             ORDER BY p.full_name COLLATE NOCASE ASC, p.id ASC"
                .to_string(),
        ))
        .await?;

    rows.iter()
        .map(|row| {
            Ok(WoLaborCandidate {
                user_id: row
                    .try_get::<i64>("", "user_id")
                    .map_err(|e| AppError::Internal(anyhow::anyhow!("user_id decode: {e}")))?,
                personnel_id: row
                    .try_get::<i64>("", "personnel_id")
                    .map_err(|e| AppError::Internal(anyhow::anyhow!("personnel_id decode: {e}")))?,
                employee_code: row.try_get::<String>("", "employee_code").unwrap_or_default(),
                full_name: row.try_get::<String>("", "full_name").unwrap_or_default(),
                position_name: row.try_get::<Option<String>>("", "position_name").unwrap_or(None),
                availability_status: row
                    .try_get::<String>("", "availability_status")
                    .unwrap_or_else(|_| "available".to_string()),
            })
        })
        .collect()
}

/// A person who can be booked for labour: every active person of the register, with or
/// without a login (contractor technicians included).
#[derive(Debug, Clone, Serialize)]
pub struct WoLaborPerson {
    pub personnel_id: i64,
    pub user_id: Option<i64>,
    pub employee_code: String,
    pub full_name: String,
    pub position_name: Option<String>,
    pub employment_type: String,
    pub company_name: Option<String>,
    pub availability_status: String,
    /// The signed-in user's own personnel card.
    pub is_self: bool,
    pub team_id: Option<i64>,
    pub team_name: Option<String>,
}

/// `only_personnel`: when set, the list holds that person alone (a technician without the
/// right to see the staff register books himself only). `viewer_personnel` marks `is_self`.
pub async fn list_labor_people(
    db: &DatabaseConnection,
    only_personnel: Option<i64>,
    viewer_personnel: Option<i64>,
) -> AppResult<Vec<WoLaborPerson>> {
    let rows = db
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT p.id AS personnel_id, \
                    (SELECT ua.id FROM user_accounts ua \
                      WHERE ua.personnel_id = p.id AND ua.deleted_at IS NULL AND ua.is_active = 1 \
                      ORDER BY ua.id LIMIT 1) AS user_id, \
                    p.employee_code, p.full_name, pos.name AS position_name, p.employment_type, \
                    ec.name AS company_name, p.availability_status, \
                    p.primary_team_id AS team_id, t.name AS team_name \
             FROM personnel p \
             LEFT JOIN positions pos ON pos.id = p.position_id \
             LEFT JOIN external_companies ec ON ec.id = p.external_company_id \
             LEFT JOIN teams t ON t.id = p.primary_team_id \
             WHERE p.employment_status = 'active' AND (?1 IS NULL OR p.id = ?1) \
             ORDER BY p.full_name COLLATE NOCASE ASC, p.id ASC",
            [only_personnel.into()],
        ))
        .await?;
    rows.iter()
        .map(|row| {
            let personnel_id = row
                .try_get::<i64>("", "personnel_id")
                .map_err(|e| AppError::Internal(anyhow::anyhow!("personnel_id decode: {e}")))?;
            Ok(WoLaborPerson {
                personnel_id,
                is_self: viewer_personnel == Some(personnel_id),
                team_id: row.try_get::<Option<i64>>("", "team_id").unwrap_or(None),
                team_name: row.try_get::<Option<String>>("", "team_name").unwrap_or(None),
                user_id: row.try_get::<Option<i64>>("", "user_id").unwrap_or(None),
                employee_code: row.try_get::<String>("", "employee_code").unwrap_or_default(),
                full_name: row.try_get::<String>("", "full_name").unwrap_or_default(),
                position_name: row.try_get::<Option<String>>("", "position_name").unwrap_or(None),
                employment_type: row
                    .try_get::<String>("", "employment_type")
                    .unwrap_or_else(|_| "employee".to_string()),
                company_name: row.try_get::<Option<String>>("", "company_name").unwrap_or(None),
                availability_status: row
                    .try_get::<String>("", "availability_status")
                    .unwrap_or_else(|_| "available".to_string()),
            })
        })
        .collect()
}

/// Hourly rates that will be frozen on a labour entry booked for `day` (`YYYY-MM-DD`).
#[derive(Debug, Clone, Serialize)]
pub struct WoLaborRatePreview {
    pub normal_rate: Option<f64>,
    pub overtime_rate: Option<f64>,
}

pub async fn preview_labor_rate(
    db: &DatabaseConnection,
    personnel_id: i64,
    day: &str,
) -> AppResult<WoLaborRatePreview> {
    let pair = crate::personnel::queries::resolve_rate_pair_on(db, personnel_id, day).await?;
    Ok(WoLaborRatePreview {
        normal_rate: pair.map(|p| p.0),
        overtime_rate: pair.map(|p| p.1),
    })
}

// ═══════════════════════════════════════════════════════════════════════════════
// C) list_labor_entries
// ═══════════════════════════════════════════════════════════════════════════════

pub async fn list_labor_entries(db: &DatabaseConnection, wo_id: i64) -> AppResult<Vec<WoIntervener>> {
    let rows = db
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!("{LABOR_SELECT} WHERE woi.work_order_id = ? ORDER BY woi.id ASC"),
            [wo_id.into()],
        ))
        .await?;
    rows.iter().map(map_intervener).collect()
}

// ═══════════════════════════════════════════════════════════════════════════════
// D) remove_labor_entry
// ═══════════════════════════════════════════════════════════════════════════════

pub async fn remove_labor_entry(db: &DatabaseConnection, intervener_id: i64, _actor_id: i64) -> AppResult<()> {
    // Load the entry to get wo_id
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT work_order_id FROM work_order_interveners WHERE id = ?",
            [intervener_id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "WoIntervener".into(),
            id: intervener_id.to_string(),
        })?;
    let wo_id: i64 = row
        .try_get::<i64>("", "work_order_id")
        .map_err(|e| decode_err("work_order_id", e))?;

    // Guard: only allowed in draft / planning / ready
    let status_code = load_wo_status_code(db, wo_id).await?;
    let allowed = matches!(status_code.as_str(), "draft" | "planning" | "ready");
    if !allowed {
        let status_key = status_i18n_key(&status_code);
        return Err(AppError::ValidationFailed(vec![format!(
            "GATE_WO_LABOR_DELETE_STATUS:status={status_key}: La suppression d'une entrée de main-d'œuvre n'est pas autorisée au statut '{status_code}'."
        )]));
    }

    // Universal Sync delete: skip staging (no outbox delete helper for interveners yet).
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "DELETE FROM work_order_interveners WHERE id = ?",
        [intervener_id.into()],
    ))
    .await?;

    Ok(())
}
