//! Work-order types and their maintenance nature (EN 13306).
//!
//! Two SYSTEM reference domains (`reference::audience`), maintained by Maintafox:
//!
//! - `WORK.MAINTENANCE_NATURES` — the protected nature of maintenance, after the EN 13306
//!   classification of maintenance types:
//!   - corrective maintenance, *immediate* (carried out without delay after a fault is detected)
//!     or *deferred* (delayed according to given maintenance rules);
//!   - preventive maintenance, *predetermined* (systematic, by time or usage), *condition-based*
//!     (on the monitored condition, including inspection) or *predictive* (forecast from the
//!     analysis of the degradation);
//!   - *improvement / modification* (actions that improve the intrinsic dependability or change
//!     the function of the item).
//! - `WORK.ORDER_TYPES` — the OT types a planner picks. Each type carries exactly one nature in
//!   `reference_values.semantic_tag` (the nature code); `metadata_json.nature_default` marks the
//!   type the program uses when it must create an OT of a nature (DI conversion, PM generation).
//!
//! Every rule of the program that depends on the kind of work (failure coding at close-out, RAMS
//! failure events, SMRP planned / reactive / emergency work, asset failure history, PM renewals in
//! reliability studies, spare-part demand source) tests the **nature**, never a type code, so a
//! type added later under an existing nature follows the same rules.
//!
//! Labels: `reference_values.label` is French, `metadata_json.label_en` English and
//! `metadata_json.label_ar` Arabic (shown by the phone; `reference::label_ar`).
//!
//! Company sub-types (`WORK.ORDER_SUBTYPES`, owner decision 2026-10-15): a plant's own types, each
//! under one protected nature; an OT may carry one, the rules keep reading the nature.

use sea_orm::{ConnectionTrait, DbBackend, QueryResult, Statement};
use serde::{Deserialize, Serialize};

use crate::errors::{AppError, AppResult};
use crate::reference::audience::DomainAudience;
use crate::reference::system_catalog_integrity::{ensure_domain, ensure_published_set};

pub const NATURES_DOMAIN: &str = "WORK.MAINTENANCE_NATURES";
pub const WORK_ORDER_TYPES_DOMAIN: &str = "WORK.ORDER_TYPES";

/// Protected maintenance nature (EN 13306).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MaintenanceNature {
    CorrectiveImmediate,
    CorrectiveDeferred,
    PreventivePredetermined,
    PreventiveConditionBased,
    PreventivePredictive,
    Improvement,
}

impl MaintenanceNature {
    pub const ALL: [MaintenanceNature; 6] = [
        Self::CorrectiveImmediate,
        Self::CorrectiveDeferred,
        Self::PreventivePredetermined,
        Self::PreventiveConditionBased,
        Self::PreventivePredictive,
        Self::Improvement,
    ];

    /// Corrective natures: the work follows a failure or a fault.
    pub const CORRECTIVE: [MaintenanceNature; 2] = [Self::CorrectiveImmediate, Self::CorrectiveDeferred];

    /// Preventive natures.
    pub const PREVENTIVE: [MaintenanceNature; 3] = [
        Self::PreventivePredetermined,
        Self::PreventiveConditionBased,
        Self::PreventivePredictive,
    ];

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::CorrectiveImmediate => "corrective_immediate",
            Self::CorrectiveDeferred => "corrective_deferred",
            Self::PreventivePredetermined => "preventive_predetermined",
            Self::PreventiveConditionBased => "preventive_condition_based",
            Self::PreventivePredictive => "preventive_predictive",
            Self::Improvement => "improvement",
        }
    }

    /// The nature named by a stored tag, read with [`NATURE_TAG_TRIM`] — the same characters the
    /// SQL readers strip (`trimmed_tag!`), so a tag is a nature for every reader or for none.
    pub fn parse(raw: &str) -> Option<Self> {
        let tag = raw.trim_matches(NATURE_TAG_TRIM);
        Self::ALL.into_iter().find(|n| n.as_str() == tag)
    }

    /// The work follows a failure or a fault (failure coding and RAMS apply).
    pub const fn is_corrective(self) -> bool {
        matches!(self, Self::CorrectiveImmediate | Self::CorrectiveDeferred)
    }

    pub const fn is_preventive(self) -> bool {
        matches!(
            self,
            Self::PreventivePredetermined | Self::PreventiveConditionBased | Self::PreventivePredictive
        )
    }

    /// Planned before execution (SMRP "planned work"): preventive natures and improvement.
    pub const fn is_planned(self) -> bool {
        self.is_preventive() || matches!(self, Self::Improvement)
    }

    /// SMRP "emergency work": corrective work done without delay.
    pub const fn is_emergency(self) -> bool {
        matches!(self, Self::CorrectiveImmediate)
    }
}

/// Characters stripped around a stored nature tag, in Rust ([`MaintenanceNature::parse`]) and in
/// SQL (`trimmed_tag!`): space, tab, line feed, carriage return.
pub const NATURE_TAG_TRIM: &[char] = &[' ', '\t', '\n', '\r'];

/// SQL expression (literal, usable in `concat!`): column `$col` trimmed of [`NATURE_TAG_TRIM`].
/// The one SQL reading of a stored nature tag; other modules use [`trimmed_tag_sql`],
/// [`tag_is_nature_sql`] and [`nature_code_sql`], built on it.
macro_rules! trimmed_tag {
    ($col:literal) => {
        concat!("TRIM(", $col, ", ' ' || char(9) || char(10) || char(13))")
    };
}

/// SQL list literal of nature codes (`'a', 'b'`) for `IN (…)`. The codes are compile-time
/// constants, never user input. Compare them with [`tag_is_nature_sql`], never with the raw tag.
pub fn nature_sql_list(natures: &[MaintenanceNature]) -> String {
    natures
        .iter()
        .map(|n| format!("'{}'", n.as_str()))
        .collect::<Vec<_>>()
        .join(", ")
}

/// SQL expression: the stored tag in column `col` (a `WORK.ORDER_TYPES` value's `semantic_tag`,
/// e.g. `"wot.semantic_tag"`) trimmed like [`MaintenanceNature::parse`] trims it. `col` is a
/// column name written in the code, never user input.
pub(crate) fn trimmed_tag_sql(col: &str) -> String {
    format!(trimmed_tag!("{}"), col)
}

/// SQL predicate, 0 or 1 (never NULL): the tag in column `col` names one of `natures` — true
/// exactly when [`MaintenanceNature::parse`] finds one of them. Parenthesised: `NOT` negates it.
pub(crate) fn tag_is_nature_sql(col: &str, natures: &[MaintenanceNature]) -> String {
    format!(
        "(COALESCE({}, '') IN ({}))",
        trimmed_tag_sql(col),
        nature_sql_list(natures)
    )
}

/// SQL expression: the nature code named by the tag in column `col`, NULL when it names none —
/// what `MaintenanceNature::parse(..).map(as_str)` returns, for selecting, grouping and joining.
pub(crate) fn nature_code_sql(col: &str) -> String {
    let tag = trimmed_tag_sql(col);
    format!(
        "(CASE WHEN {tag} IN ({}) THEN {tag} END)",
        nature_sql_list(&MaintenanceNature::ALL)
    )
}

struct NatureSeed {
    nature: MaintenanceNature,
    label_fr: &'static str,
    label_en: &'static str,
    description: &'static str,
}

const NATURE_SEEDS: &[NatureSeed] = &[
    NatureSeed {
        nature: MaintenanceNature::CorrectiveImmediate,
        label_fr: "Corrective immédiate",
        label_en: "Immediate corrective",
        description: "Maintenance corrective exécutée sans délai après la détection d'une panne (EN 13306).",
    },
    NatureSeed {
        nature: MaintenanceNature::CorrectiveDeferred,
        label_fr: "Corrective différée",
        label_en: "Deferred corrective",
        description: "Maintenance corrective différée selon des règles de maintenance données (EN 13306).",
    },
    NatureSeed {
        nature: MaintenanceNature::PreventivePredetermined,
        label_fr: "Préventive systématique",
        label_en: "Predetermined preventive",
        description: "Maintenance préventive exécutée selon un échéancier établi en temps ou en usage (EN 13306).",
    },
    NatureSeed {
        nature: MaintenanceNature::PreventiveConditionBased,
        label_fr: "Préventive conditionnelle",
        label_en: "Condition-based",
        description:
            "Maintenance préventive déclenchée par l'évaluation de l'état du bien, inspection comprise (EN 13306).",
    },
    NatureSeed {
        nature: MaintenanceNature::PreventivePredictive,
        label_fr: "Préventive prévisionnelle",
        label_en: "Predictive",
        description:
            "Maintenance conditionnelle exécutée suivant une prévision tirée de l'analyse de la dégradation (EN 13306).",
    },
    NatureSeed {
        nature: MaintenanceNature::Improvement,
        label_fr: "Amélioration / modification",
        label_en: "Improvement / modification",
        description:
            "Actions qui améliorent la sûreté de fonctionnement du bien ou en modifient la fonction (EN 13306).",
    },
];

struct TypeSeed {
    code: &'static str,
    label_fr: &'static str,
    label_en: &'static str,
    /// Arabic label the phone shows (`metadata_json.label_ar`, `reference::label_ar`).
    label_ar: &'static str,
    nature: MaintenanceNature,
    /// Type used when the program creates an OT of this nature.
    nature_default: bool,
}

/// The OT types shipped by Maintafox. Codes before migration 198 are kept (`emergency`,
/// `corrective`, `preventive`, `overhaul`, `condition_based`, `inspection`, `improvement`);
/// `predictive` is new, so that every nature has a type.
const TYPE_SEEDS: &[TypeSeed] = &[
    TypeSeed {
        code: "emergency",
        label_fr: "Dépannage d'urgence",
        label_en: "Emergency repair",
        label_ar: "إصلاح طارئ",
        nature: MaintenanceNature::CorrectiveImmediate,
        nature_default: true,
    },
    TypeSeed {
        code: "corrective",
        label_fr: "Corrective",
        label_en: "Corrective",
        label_ar: "صيانة تصحيحية",
        nature: MaintenanceNature::CorrectiveDeferred,
        nature_default: true,
    },
    TypeSeed {
        code: "preventive",
        label_fr: "Préventive systématique",
        label_en: "Preventive (time-based)",
        label_ar: "صيانة وقائية دورية",
        nature: MaintenanceNature::PreventivePredetermined,
        nature_default: true,
    },
    TypeSeed {
        code: "overhaul",
        label_fr: "Révision générale",
        label_en: "Overhaul",
        label_ar: "إصلاح شامل",
        nature: MaintenanceNature::PreventivePredetermined,
        nature_default: false,
    },
    TypeSeed {
        code: "condition_based",
        label_fr: "Préventive conditionnelle",
        label_en: "Condition-based",
        label_ar: "صيانة وقائية حسب الحالة",
        nature: MaintenanceNature::PreventiveConditionBased,
        nature_default: true,
    },
    TypeSeed {
        code: "inspection",
        label_fr: "Inspection",
        label_en: "Inspection",
        label_ar: "تفتيش",
        nature: MaintenanceNature::PreventiveConditionBased,
        nature_default: false,
    },
    TypeSeed {
        code: "predictive",
        label_fr: "Préventive prévisionnelle",
        label_en: "Predictive",
        label_ar: "صيانة تنبؤية",
        nature: MaintenanceNature::PreventivePredictive,
        nature_default: true,
    },
    TypeSeed {
        code: "improvement",
        label_fr: "Amélioration / modification",
        label_en: "Improvement / modification",
        label_ar: "تحسين / تعديل",
        nature: MaintenanceNature::Improvement,
        nature_default: true,
    },
];

/// Codes of the types Maintafox ships (for the migration of `work_order_types`).
pub fn shipped_type_codes() -> impl Iterator<Item = &'static str> {
    TYPE_SEEDS.iter().map(|t| t.code)
}

fn seeded_sync_id(domain: &str, code: &str) -> String {
    crate::sync::identity::seeded_entity_sync_id("reference_values", &format!("{domain}:{code}"))
}

#[allow(clippy::too_many_arguments)]
async fn insert_value(
    conn: &impl ConnectionTrait,
    domain: &str,
    code: &str,
    label: &str,
    description: Option<&str>,
    sort_order: i64,
    semantic_tag: Option<&str>,
    metadata_json: &str,
) -> AppResult<()> {
    conn.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "INSERT OR IGNORE INTO reference_values \
         (entity_sync_id, set_id, parent_id, code, label, description, sort_order, color_hex, icon_name, \
          semantic_tag, external_code, is_active, metadata_json) \
         SELECT ?, rs.id, NULL, ?, ?, ?, ?, NULL, NULL, ?, NULL, 1, ? \
           FROM reference_domains d \
           JOIN reference_sets rs ON rs.domain_id = d.id AND rs.status = 'published' \
          WHERE UPPER(TRIM(d.code)) = ? \
            AND NOT EXISTS ( \
                SELECT 1 FROM reference_values rv JOIN reference_sets s2 ON s2.id = rv.set_id \
                 WHERE s2.domain_id = d.id AND LOWER(TRIM(rv.code)) = LOWER(TRIM(?))) \
          ORDER BY rs.version_no DESC LIMIT 1",
        [
            seeded_sync_id(domain, code).into(),
            code.into(),
            label.into(),
            description.map(str::to_string).into(),
            sort_order.into(),
            semantic_tag.map(str::to_string).into(),
            metadata_json.into(),
            domain.into(),
            code.into(),
        ],
    ))
    .await?;
    Ok(())
}

/// Ensures both SYSTEM domains and their shipped values. Existing values are never rewritten
/// except the nature tag and the default flag of the shipped types, which belong to the product.
pub async fn ensure_work_order_type_catalog(conn: &impl ConnectionTrait) -> AppResult<()> {
    ensure_domain(
        conn,
        NATURES_DOMAIN,
        "Natures de maintenance (EN 13306)",
        "flat",
        "system_seeded",
        0,
        DomainAudience::System,
    )
    .await?;
    ensure_published_set(conn, NATURES_DOMAIN).await?;
    for (i, seed) in NATURE_SEEDS.iter().enumerate() {
        let meta = serde_json::json!({ "origin": "system", "label_en": seed.label_en, "standard": "EN 13306" });
        insert_value(
            conn,
            NATURES_DOMAIN,
            seed.nature.as_str(),
            seed.label_fr,
            Some(seed.description),
            (i as i64) + 1,
            Some("maintenance_nature"),
            &meta.to_string(),
        )
        .await?;
    }

    ensure_domain(
        conn,
        WORK_ORDER_TYPES_DOMAIN,
        "Types d'OT",
        "flat",
        "system_seeded",
        0,
        DomainAudience::System,
    )
    .await?;
    ensure_published_set(conn, WORK_ORDER_TYPES_DOMAIN).await?;
    ensure_subtype_catalog(conn).await?;
    for (i, seed) in TYPE_SEEDS.iter().enumerate() {
        // The labels of a shipped type belong to the product (the domain is SYSTEM: a plant does
        // not edit them), the Arabic one included, so they are re-asserted with its nature below.
        let meta = serde_json::json!({
            "origin": "system",
            "label_en": seed.label_en,
            "label_ar": seed.label_ar,
            "nature_default": seed.nature_default,
        });
        insert_value(
            conn,
            WORK_ORDER_TYPES_DOMAIN,
            seed.code,
            seed.label_fr,
            None,
            (i as i64) + 1,
            Some(seed.nature.as_str()),
            &meta.to_string(),
        )
        .await?;
        // The nature of a shipped type is the product's decision: re-assert it.
        conn.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE reference_values SET semantic_tag = ?, metadata_json = ? \
              WHERE LOWER(TRIM(code)) = ? AND set_id IN ( \
                SELECT rs.id FROM reference_sets rs JOIN reference_domains d ON d.id = rs.domain_id \
                 WHERE UPPER(TRIM(d.code)) = ?) \
                AND (semantic_tag IS NOT ? OR metadata_json IS NOT ?)",
            [
                seed.nature.as_str().into(),
                meta.to_string().into(),
                seed.code.into(),
                WORK_ORDER_TYPES_DOMAIN.into(),
                seed.nature.as_str().into(),
                meta.to_string().into(),
            ],
        ))
        .await?;
    }
    Ok(())
}

// ─── Reads ──────────────────────────────────────────────────────────────────────

/// One OT type with its nature, as the OT screens and the reference tree show it.
#[derive(Debug, Clone, Serialize)]
pub struct WorkOrderTypeOption {
    /// `reference_values.id` (what `work_orders.type_id` holds).
    pub id: i64,
    pub code: String,
    pub label: String,
    pub label_en: String,
    /// Nature code, `None` only for a type migrated from a plant's own list without a nature.
    pub nature: Option<String>,
    pub nature_label: Option<String>,
    pub nature_label_en: Option<String>,
    /// Shipped by Maintafox (always true unless migrated from a plant's own list).
    pub is_system: bool,
    pub is_active: bool,
}

const TYPE_SELECT: &str = concat!(
    "SELECT t.id, t.code, t.label, t.semantic_tag, t.is_active, t.metadata_json, \
            n.label AS nature_label, n.metadata_json AS nature_metadata \
       FROM reference_values t \
       JOIN reference_sets rs ON rs.id = t.set_id AND rs.status = 'published' \
       JOIN reference_domains d ON d.id = rs.domain_id AND UPPER(TRIM(d.code)) = 'WORK.ORDER_TYPES' \
       LEFT JOIN reference_values n ON n.code = ",
    trimmed_tag!("t.semantic_tag"),
    " AND n.set_id IN ( \
            SELECT nrs.id FROM reference_sets nrs JOIN reference_domains nd ON nd.id = nrs.domain_id \
             WHERE UPPER(TRIM(nd.code)) = 'WORK.MAINTENANCE_NATURES' AND nrs.status = 'published')"
);

fn decode(e: sea_orm::DbErr) -> AppError {
    AppError::Internal(anyhow::anyhow!("WORK.ORDER_TYPES row decode: {e}"))
}

fn meta_str(raw: Option<&str>, key: &str) -> Option<String> {
    raw.and_then(|m| serde_json::from_str::<serde_json::Value>(m).ok())
        .and_then(|v| v.get(key).and_then(|x| x.as_str()).map(str::to_string))
}

fn map_type(row: &QueryResult) -> AppResult<WorkOrderTypeOption> {
    let label: String = row.try_get("", "label").map_err(decode)?;
    let meta: Option<String> = row.try_get("", "metadata_json").map_err(decode)?;
    let nature_meta: Option<String> = row.try_get("", "nature_metadata").map_err(decode)?;
    let nature_label: Option<String> = row.try_get("", "nature_label").map_err(decode)?;
    let nature: Option<String> = row
        .try_get::<Option<String>>("", "semantic_tag")
        .map_err(decode)?
        .and_then(|t| MaintenanceNature::parse(&t))
        .map(|n| n.as_str().to_string());
    Ok(WorkOrderTypeOption {
        id: row.try_get("", "id").map_err(decode)?,
        code: row.try_get("", "code").map_err(decode)?,
        label_en: meta_str(meta.as_deref(), "label_en").unwrap_or_else(|| label.clone()),
        is_system: meta_str(meta.as_deref(), "origin").as_deref() == Some("system"),
        label,
        nature_label_en: meta_str(nature_meta.as_deref(), "label_en").or_else(|| nature_label.clone()),
        nature_label: nature.as_ref().and(nature_label),
        nature,
        is_active: row.try_get::<i64>("", "is_active").map_err(decode)? != 0,
    })
}

/// SQL predicate (alias `t` = a `WORK.ORDER_TYPES` value, no bind): the type carries no
/// maintenance nature the program knows — read like [`MaintenanceNature::parse`] (the tag
/// trimmed), so a type is "without nature" here exactly when the readers find none. Such a type
/// counts in no work mix (planned / reactive / emergency) and is listed for review.
pub fn without_nature_sql() -> String {
    format!("NOT {}", tag_is_nature_sql("t.semantic_tag", &MaintenanceNature::ALL))
}

/// An OT type without a maintenance nature, with how many work orders use it.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct WorkOrderTypeToReview {
    pub id: i64,
    pub code: String,
    pub label: String,
    pub is_active: bool,
    /// Work orders of this type (any status).
    pub work_order_count: i64,
}

/// OT types of the published list that carry no maintenance nature (a plant's own type carried
/// over by migration 198, or received from a PC that has it), with their use. Read only.
pub async fn list_types_without_nature(conn: &impl ConnectionTrait) -> AppResult<Vec<WorkOrderTypeToReview>> {
    let rows = conn
        .query_all(Statement::from_string(
            DbBackend::Sqlite,
            format!(
                "SELECT t.id, t.code, t.label, t.is_active, \
                        (SELECT COUNT(*) FROM work_orders wo WHERE wo.type_id = t.id) AS n \
                   FROM reference_values t \
                   JOIN reference_sets rs ON rs.id = t.set_id AND rs.status = 'published' \
                   JOIN reference_domains d ON d.id = rs.domain_id AND UPPER(TRIM(d.code)) = 'WORK.ORDER_TYPES' \
                  WHERE {} \
                  ORDER BY t.sort_order ASC, t.code ASC",
                without_nature_sql()
            ),
        ))
        .await?;
    rows.iter()
        .map(|r| {
            Ok(WorkOrderTypeToReview {
                id: r.try_get("", "id").map_err(decode)?,
                code: r.try_get("", "code").map_err(decode)?,
                label: r.try_get("", "label").map_err(decode)?,
                is_active: r.try_get::<i64>("", "is_active").map_err(decode)? != 0,
                work_order_count: r.try_get("", "n").map_err(decode)?,
            })
        })
        .collect()
}

/// Keep the "to review" flag (`metadata_json.nature_review_required`) in step with the nature:
/// set on every OT type without a nature (as migration 198 did for the types it carried over —
/// also those received later by sync), removed from a type that now has one (given through the
/// nature command, the reference editor or another PC). Only the flag changes: no code, label,
/// nature or work order. Idempotent (integrity pass). Returns the number of types changed.
pub async fn flag_types_without_nature(conn: &impl ConnectionTrait) -> AppResult<u64> {
    let cleared = conn
        .execute(Statement::from_string(
            DbBackend::Sqlite,
            format!(
                "UPDATE reference_values AS t \
                    SET metadata_json = json_remove(t.metadata_json, '$.nature_review_required') \
                  WHERE t.set_id IN (SELECT rs.id FROM reference_sets rs JOIN reference_domains d ON d.id = rs.domain_id \
                                      WHERE UPPER(TRIM(d.code)) = 'WORK.ORDER_TYPES') \
                    AND NOT ({}) \
                    AND json_valid(t.metadata_json) \
                    AND json_extract(t.metadata_json, '$.nature_review_required') IS NOT NULL",
                without_nature_sql()
            ),
        ))
        .await?
        .rows_affected();
    let result = conn
        .execute(Statement::from_string(
            DbBackend::Sqlite,
            format!(
                "UPDATE reference_values AS t \
                    SET metadata_json = json_set(CASE WHEN json_valid(t.metadata_json) THEN t.metadata_json \
                                                      ELSE '{{}}' END, '$.nature_review_required', json('true')) \
                  WHERE t.set_id IN (SELECT rs.id FROM reference_sets rs JOIN reference_domains d ON d.id = rs.domain_id \
                                      WHERE UPPER(TRIM(d.code)) = 'WORK.ORDER_TYPES') \
                    AND {} \
                    AND COALESCE(CASE WHEN json_valid(t.metadata_json) \
                                      THEN json_extract(t.metadata_json, '$.nature_review_required') END, 0) <> 1",
                without_nature_sql()
            ),
        ))
        .await?;
    Ok(result.rows_affected() + cleared)
}

/// Writes the nature of type `type_id` only while it still has none (compare-and-set: the
/// condition is in the UPDATE itself), clearing its review flag. `false` when the type has a
/// nature by then — never overwritten.
pub(crate) async fn write_nature_if_unset(
    conn: &impl ConnectionTrait,
    type_id: i64,
    nature: MaintenanceNature,
) -> AppResult<bool> {
    let updated = conn
        .execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "UPDATE reference_values AS t \
                    SET semantic_tag = ?, \
                        metadata_json = json_remove(CASE WHEN json_valid(t.metadata_json) THEN t.metadata_json \
                                                         ELSE '{{}}' END, '$.nature_review_required') \
                  WHERE t.id = ? AND {}",
                without_nature_sql()
            ),
            [nature.as_str().into(), type_id.into()],
        ))
        .await?;
    Ok(updated.rows_affected() == 1)
}

/// Test seam: a nature written by "someone else" between the read and the write of
/// [`set_work_order_type_nature`] (only for the type code stored here; codes, not ids, because
/// every test database numbers its rows the same way).
#[cfg(test)]
pub(crate) static CONCURRENT_NATURE_WRITE_FOR: std::sync::Mutex<Option<&'static str>> = std::sync::Mutex::new(None);

/// Stable codes of the nature-setting refusals.
pub mod nature_codes {
    pub const RIGHT_REQUIRED: &str = "WO_TYPE_NATURE_RIGHT_REQUIRED";
    pub const REASON_REQUIRED: &str = "WO_TYPE_NATURE_REASON_REQUIRED";
    pub const UNKNOWN_NATURE: &str = "WO_TYPE_NATURE_UNKNOWN";
    pub const TYPE_NOT_FOUND: &str = "WO_TYPE_NATURE_TYPE_NOT_FOUND";
    pub const SYSTEM_TYPE: &str = "WO_TYPE_NATURE_SYSTEM_TYPE";
    pub const ALREADY_SET: &str = "WO_TYPE_NATURE_ALREADY_SET";
}

/// Shortest reason accepted to give a type its nature (the audit trail's "why").
pub const MIN_NATURE_REASON_CHARS: usize = 10;

#[derive(Debug, Clone, Deserialize)]
pub struct SetWorkOrderTypeNatureInput {
    /// `reference_values.id` of the OT type.
    pub type_id: i64,
    /// One of the maintenance natures (`MaintenanceNature` code).
    pub nature: String,
    pub reason: String,
}

/// How the audit of a work-order type names it: the type's sync id (the same on every PC), or a
/// device-marked key for a row without one (no capture installed).
pub async fn audit_type_ref(conn: &impl ConnectionTrait, type_id: i64) -> AppResult<String> {
    Ok(
        crate::sync::identity::optional_entity_sync_id(conn, "reference_values", type_id)
            .await?
            .unwrap_or_else(|| format!("local-{type_id}")),
    )
}

/// Give a plant's own OT type (carried over without a nature, flagged "to review") its maintenance
/// nature, once. The person holds the reference-data manage right (or is an administrator),
/// checked here; a reason of 10 characters or more is required. The nature is written only while
/// the type still has none (a second person setting it at the same moment is refused, never
/// overwritten), the review flag is cleared, and an audit event records who, when, why and
/// old → new, all in one transaction. Shipped types keep the nature Maintafox gives them.
pub async fn set_work_order_type_nature(
    db: &sea_orm::DatabaseConnection,
    input: SetWorkOrderTypeNatureInput,
    actor_id: i64,
) -> AppResult<WorkOrderTypeOption> {
    use sea_orm::TransactionTrait;
    let params = |pairs: &[(&str, String)]| crate::errors::issue_params(pairs);
    let reason = input.reason.trim().to_string();
    if reason.chars().count() < MIN_NATURE_REASON_CHARS {
        return Err(crate::errors::org_validation_failed(
            nature_codes::REASON_REQUIRED,
            format!("Give a reason of at least {MIN_NATURE_REASON_CHARS} characters."),
            params(&[("min", MIN_NATURE_REASON_CHARS.to_string())]),
        ));
    }
    let Some(nature) = MaintenanceNature::parse(input.nature.trim()) else {
        return Err(crate::errors::org_validation_failed(
            nature_codes::UNKNOWN_NATURE,
            format!("'{}' is not a maintenance nature.", input.nature.trim()),
            params(&[("nature", input.nature.trim().to_string())]),
        ));
    };
    let txn = db.begin().await?;
    if !crate::settings::site::holds_tenant_right(&txn, actor_id, crate::rbac::permissions::REF_MANAGE).await? {
        return Err(crate::errors::org_validation_failed(
            nature_codes::RIGHT_REQUIRED,
            "Giving a work-order type its nature needs the reference-data manage right.".to_string(),
            std::collections::HashMap::new(),
        ));
    }
    let row = txn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT t.code, t.semantic_tag, t.metadata_json FROM reference_values t \
               JOIN reference_sets rs ON rs.id = t.set_id \
               JOIN reference_domains d ON d.id = rs.domain_id \
              WHERE t.id = ? AND UPPER(TRIM(d.code)) = 'WORK.ORDER_TYPES'",
            [input.type_id.into()],
        ))
        .await?
        .ok_or_else(|| {
            crate::errors::org_validation_failed(
                nature_codes::TYPE_NOT_FOUND,
                "This work-order type does not exist.".to_string(),
                params(&[("typeId", input.type_id.to_string())]),
            )
        })?;
    let code: String = row.try_get("", "code").map_err(decode)?;
    let old_tag: Option<String> = row.try_get("", "semantic_tag").map_err(decode)?;
    let meta: Option<String> = row.try_get("", "metadata_json").map_err(decode)?;
    if meta_str(meta.as_deref(), "origin").as_deref() == Some("system") {
        return Err(crate::errors::org_validation_failed(
            nature_codes::SYSTEM_TYPE,
            format!("'{code}' is a Maintafox type: its nature is fixed."),
            params(&[("code", code)]),
        ));
    }
    if old_tag.as_deref().and_then(MaintenanceNature::parse).is_some() {
        return Err(crate::errors::org_validation_failed(
            nature_codes::ALREADY_SET,
            format!("'{code}' already has a nature."),
            params(&[("code", code)]),
        ));
    }
    #[cfg(test)]
    if *CONCURRENT_NATURE_WRITE_FOR
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        == Some(code.as_str())
    {
        txn.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE reference_values SET semantic_tag = 'improvement' WHERE id = ?",
            [input.type_id.into()],
        ))
        .await?;
    }
    // Only while it still has none: a concurrent change is refused, never overwritten.
    if !write_nature_if_unset(&txn, input.type_id, nature).await? {
        return Err(crate::errors::org_validation_failed(
            nature_codes::ALREADY_SET,
            format!("'{code}' already has a nature."),
            params(&[("code", code)]),
        ));
    }
    // The type is named by its sync id, the same on every PC: the audit travels (`sync::row_spec`,
    // audit_events) and stays unchanged in the audit chain (`audit::chain`) if the value is deleted
    // later (a discarded draft set). A row without a sync id (no capture installed) keeps a
    // device-marked key.
    let type_ref = audit_type_ref(&txn, input.type_id).await?;
    crate::audit::writer::write_audit_event_in(
        &txn,
        crate::audit::writer::AuditEventInput {
            action_code: "wo_type.nature.set".to_string(),
            target_type: Some("work_order_type".to_string()),
            target_id: Some(type_ref),
            actor_id: Some(actor_id),
            auth_context: "session".to_string(),
            result: "success".to_string(),
            before_hash: None,
            after_hash: None,
            retention_class: "standard".to_string(),
            details_json: Some(serde_json::json!({
                "code": code,
                "old_nature": old_tag,
                "new_nature": nature.as_str(),
                "reason": reason,
            })),
        },
    )
    .await?;
    let out = type_by(&txn, "t.id = ?", input.type_id.into())
        .await?
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("type {} missing after update", input.type_id)))?;
    txn.commit().await?;
    Ok(out)
}

/// Every OT type (active and inactive), in the product order.
pub async fn list_work_order_types(conn: &impl ConnectionTrait) -> AppResult<Vec<WorkOrderTypeOption>> {
    let rows = conn
        .query_all(Statement::from_string(
            DbBackend::Sqlite,
            format!("{TYPE_SELECT} ORDER BY t.sort_order ASC, t.code ASC"),
        ))
        .await?;
    rows.iter().map(map_type).collect()
}

async fn type_by(
    conn: &impl ConnectionTrait,
    clause: &str,
    value: sea_orm::Value,
) -> AppResult<Option<WorkOrderTypeOption>> {
    let row = conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!("{TYPE_SELECT} WHERE {clause} LIMIT 1"),
            [value],
        ))
        .await?;
    row.as_ref().map(map_type).transpose()
}

/// Id of an active OT type by code (OT creation).
pub async fn resolve_work_order_type_id_by_code(conn: &impl ConnectionTrait, type_code: &str) -> AppResult<i64> {
    let normalized = type_code.trim().to_ascii_lowercase();
    if normalized.is_empty() {
        return Err(AppError::ValidationFailed(vec![
            "GATE_WO_TYPE_REQUIRED: Le type d'OT est obligatoire (type_code).".into(),
        ]));
    }
    let found = type_by(conn, "LOWER(TRIM(t.code)) = ?", normalized.clone().into()).await?;
    match found {
        None => Err(AppError::ValidationFailed(vec![format!(
            "GATE_WO_TYPE_UNKNOWN: Type d'OT introuvable (type_code='{normalized}')."
        )])),
        Some(t) if !t.is_active => Err(AppError::ValidationFailed(vec![format!(
            "GATE_WO_TYPE_INACTIVE: Type d'OT inactif (type_code='{normalized}')."
        )])),
        Some(t) => Ok(t.id),
    }
}

/// Code of an active OT type by id.
pub async fn resolve_work_order_type_code_by_id(conn: &impl ConnectionTrait, type_id: i64) -> AppResult<String> {
    match type_by(conn, "t.id = ?", type_id.into()).await? {
        None => Err(AppError::ValidationFailed(vec![format!(
            "GATE_WO_TYPE_UNKNOWN: Type d'OT introuvable (type_id={type_id})."
        )])),
        Some(t) if !t.is_active => Err(AppError::ValidationFailed(vec![format!(
            "GATE_WO_TYPE_INACTIVE: Type d'OT inactif (type_id={type_id})."
        )])),
        Some(t) => Ok(t.code),
    }
}

/// The OT type the program uses when it creates an OT of `nature` (DI conversion, PM).
pub async fn default_type_for_nature(
    conn: &impl ConnectionTrait,
    nature: MaintenanceNature,
) -> AppResult<WorkOrderTypeOption> {
    let candidates = list_work_order_types(conn).await?;
    candidates
        .into_iter()
        .filter(|t| t.is_active && t.nature.as_deref() == Some(nature.as_str()))
        .max_by_key(|t| t.is_system && t.code == default_code(nature))
        .ok_or_else(|| {
            AppError::Internal(anyhow::anyhow!(
                "WORK.ORDER_TYPES has no active type of nature '{}'",
                nature.as_str()
            ))
        })
}

fn default_code(nature: MaintenanceNature) -> &'static str {
    TYPE_SEEDS
        .iter()
        .find(|t| t.nature == nature && t.nature_default)
        .map(|t| t.code)
        .unwrap_or("")
}

/// Nature of the work order `wo_id` (`None` for a migrated type without a nature).
pub async fn work_order_nature(conn: &impl ConnectionTrait, wo_id: i64) -> AppResult<Option<MaintenanceNature>> {
    let row = conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT t.semantic_tag AS nature FROM work_orders wo \
               LEFT JOIN reference_values t ON t.id = wo.type_id \
              WHERE wo.id = ?",
            [wo_id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "WorkOrder".into(),
            id: wo_id.to_string(),
        })?;
    let raw: Option<String> = row.try_get("", "nature").map_err(decode)?;
    Ok(raw.as_deref().and_then(MaintenanceNature::parse))
}

/// "Vraie panne" (migration 303): whether a work order of `nature` with the stored
/// "vraie panne" value `stored` ([`stored_failure_sql`]) counts as a failure of its equipment
/// (EN 13306 §3.1). Only corrective work can be a failure; an undecided corrective work order
/// (`None`: open, or written by a PC without the column) is one. The one Rust reading of the flag; SQL readers use
/// [`effective_failure_sql`], which gives the same answer.
pub const fn effective_is_failure(nature: Option<MaintenanceNature>, stored: Option<bool>) -> bool {
    let corrective = match nature {
        Some(n) => n.is_corrective(),
        None => false,
    };
    corrective
        && match stored {
            Some(v) => v,
            None => true,
        }
}

/// SQL expression: the "vraie panne" value a reader passes to [`effective_is_failure`] for the work
/// order aliased `wo` (e.g. `"wo"`, `"fw"`): `1` when the work order already raised its failure
/// record (`failure_events`, source `work_order`), else its stored `is_failure` (NULL undecided).
/// A recorded failure stays one whatever the flag says — a close received from a PC without the
/// column, or a flag changed elsewhere while the close was in flight, cannot leave a record that the
/// gates and figures disagree with. `wo` is an alias written in the code, never user input.
pub(crate) fn stored_failure_sql(wo: &str) -> String {
    format!(
        "(CASE WHEN EXISTS (SELECT 1 FROM failure_events fe \
                             WHERE fe.source_type = 'work_order' AND fe.source_id = {wo}.id) \
               THEN 1 ELSE {wo}.is_failure END)"
    )
}

/// SQL predicate, 0 or 1 (never NULL): [`effective_is_failure`] of the work order aliased `wo`
/// whose type's tag is `tag_col` (e.g. `"wo"`, `"wot.semantic_tag"`), its stored value read
/// through [`stored_failure_sql`]. Both are names written in the code, never user input.
pub(crate) fn effective_failure_sql(wo: &str, tag_col: &str) -> String {
    format!(
        "({} AND COALESCE({}, 1) = 1)",
        tag_is_nature_sql(tag_col, &MaintenanceNature::CORRECTIVE),
        stored_failure_sql(wo)
    )
}

/// The nature of the work order `wo_id` and its "vraie panne" value as readers see it
/// ([`stored_failure_sql`]: `Some(true)` once its failure record exists).
pub async fn work_order_failure_inputs(
    conn: &impl ConnectionTrait,
    wo_id: i64,
) -> AppResult<(Option<MaintenanceNature>, Option<bool>)> {
    let row = conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT t.semantic_tag AS nature, {} AS is_failure FROM work_orders wo \
                   LEFT JOIN reference_values t ON t.id = wo.type_id \
                  WHERE wo.id = ?",
                stored_failure_sql("wo")
            ),
            [wo_id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "WorkOrder".into(),
            id: wo_id.to_string(),
        })?;
    let raw: Option<String> = row.try_get("", "nature").map_err(decode)?;
    let stored: Option<i64> = row.try_get("", "is_failure").map_err(decode)?;
    Ok((
        raw.as_deref().and_then(MaintenanceNature::parse),
        stored.map(|v| v != 0),
    ))
}

/// Whether the work order `wo_id` is a real failure ([`effective_is_failure`]).
pub async fn work_order_is_failure(conn: &impl ConnectionTrait, wo_id: i64) -> AppResult<bool> {
    let (nature, stored) = work_order_failure_inputs(conn, wo_id).await?;
    Ok(effective_is_failure(nature, stored))
}

/// The shipped request types (`DI.REQUEST_TYPE`) that name the work of the OT they become:
/// `(request type code, nature)`. Written as the semantic tag of those values (startup seed and
/// migration 198); the conversion reads the tag, never this table, so a plant's own request type
/// follows the same rule once tagged.
pub const DI_REQUEST_TYPE_NATURES: &[(&str, MaintenanceNature)] = &[
    ("preventive", MaintenanceNature::PreventivePredetermined),
    ("calibration", MaintenanceNature::PreventivePredetermined),
    ("inspection", MaintenanceNature::PreventiveConditionBased),
    ("installation", MaintenanceNature::Improvement),
    ("improvement", MaintenanceNature::Improvement),
];

/// Nature named by the request type `code` (its semantic tag in `DI.REQUEST_TYPE`); `None` for a
/// repair, observation or other request, whose OT is corrective.
pub async fn nature_for_request_type(conn: &impl ConnectionTrait, code: &str) -> AppResult<Option<MaintenanceNature>> {
    let tag: Option<String> = conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT v.semantic_tag FROM reference_values v \
               JOIN reference_sets rs ON rs.id = v.set_id AND rs.status = 'published' \
               JOIN reference_domains d ON d.id = rs.domain_id \
              WHERE UPPER(TRIM(d.code)) = 'DI.REQUEST_TYPE' AND UPPER(TRIM(v.code)) = UPPER(TRIM(?)) \
              ORDER BY rs.version_no DESC LIMIT 1",
            [code.into()],
        ))
        .await?
        .map(|r| r.try_get::<Option<String>>("", "semantic_tag"))
        .transpose()
        .map_err(decode)?
        .flatten();
    Ok(tag.as_deref().and_then(MaintenanceNature::parse))
}

// ─── Company sub-types ──────────────────────────────────────────────────────────

/// COMPANY list of the plant's own OT sub-types (owner decision 2026-10-15). Each value hangs
/// under one protected nature (`reference_values.parent_id` → a value of
/// `WORK.MAINTENANCE_NATURES`, enforced by `reference::values`). An OT may carry a sub-type
/// (`work_orders.subtype_id`) whose nature matches its type's nature; every rule keeps reading
/// the type's nature.
pub const SUBTYPES_DOMAIN: &str = "WORK.ORDER_SUBTYPES";

/// Stable gate code of an OT sub-type that does not fit the OT (translated under `errors:gateError`).
pub const GATE_WO_SUBTYPE_INVALID: &str = "GATE_WO_SUBTYPE_INVALID";

/// Ensures the (empty) COMPANY domain of the sub-types and its published set. The plant fills it.
pub async fn ensure_subtype_catalog(conn: &impl ConnectionTrait) -> AppResult<()> {
    ensure_domain(
        conn,
        SUBTYPES_DOMAIN,
        "Sous-types d'OT",
        "flat",
        "tenant_managed",
        1,
        DomainAudience::Company,
    )
    .await?;
    ensure_published_set(conn, SUBTYPES_DOMAIN).await
}

/// One sub-type with the nature it belongs to.
#[derive(Debug, Clone, Serialize)]
pub struct WorkOrderSubtypeOption {
    pub id: i64,
    pub code: String,
    pub label: String,
    pub nature: Option<String>,
    pub is_active: bool,
}

const SUBTYPE_SELECT: &str = "SELECT st.id, st.code, st.label, st.is_active, n.code AS nature \
       FROM reference_values st \
       JOIN reference_sets rs ON rs.id = st.set_id AND rs.status = 'published' \
       JOIN reference_domains d ON d.id = rs.domain_id AND UPPER(TRIM(d.code)) = 'WORK.ORDER_SUBTYPES' \
       LEFT JOIN reference_values n ON n.id = st.parent_id";

fn map_subtype(row: &QueryResult) -> AppResult<WorkOrderSubtypeOption> {
    Ok(WorkOrderSubtypeOption {
        id: row.try_get("", "id").map_err(decode)?,
        code: row.try_get("", "code").map_err(decode)?,
        label: row.try_get("", "label").map_err(decode)?,
        nature: row
            .try_get::<Option<String>>("", "nature")
            .map_err(decode)?
            .filter(|n| MaintenanceNature::parse(n).is_some()),
        is_active: row.try_get::<i64>("", "is_active").map_err(decode)? != 0,
    })
}

/// Every sub-type of the plant (active and inactive), by label.
pub async fn list_work_order_subtypes(conn: &impl ConnectionTrait) -> AppResult<Vec<WorkOrderSubtypeOption>> {
    let rows = conn
        .query_all(Statement::from_string(
            DbBackend::Sqlite,
            format!("{SUBTYPE_SELECT} ORDER BY st.sort_order ASC, st.label ASC"),
        ))
        .await?;
    rows.iter().map(map_subtype).collect()
}

/// Id of the active sub-type `code` when its nature is the nature of the OT type `type_id`.
pub async fn resolve_subtype_for_type(conn: &impl ConnectionTrait, code: &str, type_id: i64) -> AppResult<i64> {
    let refuse = |msg: String| AppError::ValidationFailed(vec![format!("{GATE_WO_SUBTYPE_INVALID}: {msg}")]);
    let row = conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!("{SUBTYPE_SELECT} WHERE UPPER(TRIM(st.code)) = UPPER(TRIM(?)) LIMIT 1"),
            [code.into()],
        ))
        .await?;
    let Some(row) = row else {
        return Err(refuse(format!("sous-type d'OT introuvable (code='{code}').")));
    };
    let subtype = map_subtype(&row)?;
    if !subtype.is_active {
        return Err(refuse(format!("sous-type d'OT inactif (code='{code}').")));
    }
    let type_nature = type_by(conn, "t.id = ?", type_id.into()).await?.and_then(|t| t.nature);
    if subtype.nature.is_none() || subtype.nature != type_nature {
        return Err(refuse(format!(
            "le sous-type '{}' relève d'une autre nature de maintenance que le type de l'OT.",
            subtype.label
        )));
    }
    Ok(subtype.id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_nature_has_exactly_one_default_type() {
        for nature in MaintenanceNature::ALL {
            let defaults = TYPE_SEEDS
                .iter()
                .filter(|t| t.nature == nature && t.nature_default)
                .count();
            assert_eq!(defaults, 1, "nature {}", nature.as_str());
        }
    }

    #[test]
    fn families_partition_the_natures() {
        for n in MaintenanceNature::ALL {
            let families = [
                n.is_corrective(),
                n.is_preventive(),
                n == MaintenanceNature::Improvement,
            ];
            assert_eq!(families.iter().filter(|f| **f).count(), 1, "{}", n.as_str());
            assert_eq!(MaintenanceNature::parse(n.as_str()), Some(n));
        }
        assert!(MaintenanceNature::Improvement.is_planned());
        assert!(!MaintenanceNature::CorrectiveDeferred.is_planned());
        assert!(MaintenanceNature::CorrectiveImmediate.is_emergency());
    }

    #[test]
    fn nature_sql_list_quotes_codes() {
        assert_eq!(
            nature_sql_list(&MaintenanceNature::CORRECTIVE),
            "'corrective_immediate', 'corrective_deferred'"
        );
    }
}
