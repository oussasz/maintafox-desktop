//! The permits an order would require, told before it is created (0.9.5, B2 "permis annoncé").
//!
//! Read only: the plant's published rules (`permit::requirement_rules`) are matched exactly as they
//! are when the order is written (the same list, the same reading of the equipment's class and
//! criticality, the same matching). Nothing is recorded, and nothing here opens or closes a gate:
//! the create applies the rules itself, whatever a screen showed.

use sea_orm::{ConnectionTrait, DbBackend, Statement};
use serde::{Deserialize, Serialize};

use super::requirement_rules::{
    equipment_class_code, equipment_criticality_code, matching_types_with, PublishedRules, WorkFacts, DOMAIN,
};
use crate::errors::AppResult;
use crate::wo::types::{
    default_type_for_nature, resolve_work_order_type_code_by_id, resolve_work_order_type_id_by_code, MaintenanceNature,
};

/// What is being prepared: an order on an equipment, or an equipment being described.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct PermitPreviewInput {
    /// The equipment of the order; its own class and criticality are read, never those given below.
    #[serde(default)]
    pub equipment_id: Option<i64>,
    /// The OT type of the order. Absent for an equipment being described: a rule that names a work
    /// type then says nothing, since it does not apply to every order.
    #[serde(default)]
    pub work_type_code: Option<String>,
    /// A dépannage: with no type given, the plant's type for immediate corrective work, as
    /// `wo::depannage` chooses it.
    #[serde(default)]
    pub breakdown: bool,
    /// Class chosen in the equipment form (no `equipment_id`).
    #[serde(default)]
    pub class_code: Option<String>,
    /// Criticality chosen in the equipment form (no `equipment_id`).
    #[serde(default)]
    pub criticality_code: Option<String>,
}

/// One permit type the rules call for, with the first rule (list order) that gives it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PermitPreviewItem {
    pub rule_code: String,
    pub rule_label: String,
    pub permit_type_code: String,
    pub permit_type_name: String,
}

fn given(code: Option<&str>) -> Option<String> {
    code.map(str::trim).filter(|c| !c.is_empty()).map(str::to_string)
}

/// Every permit type the plant's rules would require, in the list's order; empty when none does.
pub async fn preview(db: &impl ConnectionTrait, input: PermitPreviewInput) -> AppResult<Vec<PermitPreviewItem>> {
    let rules = PublishedRules::load(db).await?;
    if rules.is_empty() {
        return Ok(Vec::new());
    }
    let (class, criticality) = match input.equipment_id {
        Some(id) => (
            equipment_class_code(db, id).await?,
            equipment_criticality_code(db, id).await?,
        ),
        None => (
            given(input.class_code.as_deref()),
            // A legacy word the form still shows reads as A-D, as it will once saved.
            given(input.criticality_code.as_deref())
                .map(|code| crate::assets::identity::normalize_criticality_to_canon(&code).unwrap_or(code)),
        ),
    };
    let work_type = match given(input.work_type_code.as_deref()) {
        // The code as the list writes it, which is what the rules are matched against.
        Some(code) => {
            let id = resolve_work_order_type_id_by_code(db, &code).await?;
            Some(resolve_work_order_type_code_by_id(db, id).await?)
        }
        None if input.breakdown => Some(
            default_type_for_nature(db, MaintenanceNature::CorrectiveImmediate)
                .await?
                .code,
        ),
        None => None,
    };
    let facts = WorkFacts {
        class,
        work_type,
        criticality,
    };
    let mut items = Vec::new();
    for (permit_type_code, rule_code) in matching_types_with(&rules, &facts) {
        items.push(PermitPreviewItem {
            rule_label: rule_label(db, &rule_code).await?.unwrap_or_else(|| rule_code.clone()),
            permit_type_name: permit_type_name(db, &permit_type_code)
                .await?
                .unwrap_or_else(|| permit_type_code.clone()),
            rule_code,
            permit_type_code,
        });
    }
    Ok(items)
}

/// The rule's name in the published list (its code when it has none).
async fn rule_label(db: &impl ConnectionTrait, code: &str) -> AppResult<Option<String>> {
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT rv.label FROM reference_values rv \
               JOIN reference_sets rs ON rs.id = rv.set_id AND rs.status = 'published' \
               JOIN reference_domains d ON d.id = rs.domain_id \
              WHERE UPPER(TRIM(d.code)) = ? AND rv.code = ? AND rv.is_active = 1 \
              ORDER BY rs.version_no DESC LIMIT 1",
            [DOMAIN.into(), code.into()],
        ))
        .await?;
    Ok(match row {
        Some(r) => given(r.try_get::<Option<String>>("", "label")?.as_deref()),
        None => None,
    })
}

async fn permit_type_name(db: &impl ConnectionTrait, code: &str) -> AppResult<Option<String>> {
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT name FROM permit_types WHERE code = ?",
            [code.into()],
        ))
        .await?;
    Ok(match row {
        Some(r) => given(r.try_get::<Option<String>>("", "name")?.as_deref()),
        None => None,
    })
}
