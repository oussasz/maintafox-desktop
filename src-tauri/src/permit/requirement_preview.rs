//! The permits an order would require, told before it is saved (0.9.5, B2 "permis annoncé").
//!
//! Read only: the plant's published rules (`permit::requirement_rules`) are matched exactly as they
//! are when the order is written (the same list, the same reading of the equipment's class and
//! criticality, the same matching). Nothing is recorded, and nothing here opens or closes a gate:
//! the save applies the rules itself, whatever a screen showed.
//!
//! A draft being edited already carries a set of required permits, some of them lifted: what is told
//! is what that set would hold once saved (`wo::queries::update_wo_draft_fields`).

use sea_orm::{ConnectionTrait, DbBackend, Statement};
use serde::{Deserialize, Serialize};

use super::required_set::{from_query_row, RequiredSet, SELECT_COLUMNS, SELECT_JOIN};
use super::requirement_rules::{
    equipment_class_code, equipment_criticality_code, evaluate_with, matching_types_with, received_rule_once_saved,
    PublishedRules, WorkFacts, DOMAIN,
};
use crate::errors::{AppError, AppResult};
use crate::wo::types::{
    default_type_for_nature, resolve_work_order_type_code_by_id, resolve_work_order_type_id_by_code, MaintenanceNature,
};

/// What is being prepared: an order on an equipment, or an equipment being described.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct PermitPreviewInput {
    /// The draft being edited. Its own equipment and OT type stand for those not given, as when it
    /// is saved.
    #[serde(default)]
    pub wo_id: Option<i64>,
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

/// One permit type the order would require, with the rule that gives it. Without a rule and a type:
/// the requirement of a request flagged "sécurité", in force again.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PermitPreviewItem {
    pub rule_code: Option<String>,
    pub rule_label: Option<String>,
    pub permit_type_code: Option<String>,
    pub permit_type_name: Option<String>,
}

fn given(code: Option<&str>) -> Option<String> {
    code.map(str::trim).filter(|c| !c.is_empty()).map(str::to_string)
}

/// Every permit type the order would require once saved: the plant's rules (in the list's order)
/// and, for a draft being edited, what it already holds. Empty when no rule asks for one; the
/// requirement of a safety request never lifted is not repeated here (the form shows it itself).
pub async fn preview(db: &impl ConnectionTrait, input: PermitPreviewInput) -> AppResult<Vec<PermitPreviewItem>> {
    let rules = PublishedRules::load(db).await?;
    let draft = match input.wo_id {
        Some(id) => Some(Draft::read(db, id).await?),
        None => None,
    };
    let equipment_id = input.equipment_id.or(draft.as_ref().and_then(|d| d.equipment_id));
    let (class, criticality) = match equipment_id {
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
    let type_id = match given(input.work_type_code.as_deref()) {
        Some(code) => Some(resolve_work_order_type_id_by_code(db, &code).await?),
        None => draft.as_ref().map(|d| d.type_id),
    };
    let work_type = match type_id {
        // The code as the list writes it, which is what the rules are matched against.
        Some(id) => Some(resolve_work_order_type_code_by_id(db, id).await?),
        None if input.breakdown => Some(
            default_type_for_nature(db, MaintenanceNature::CorrectiveImmediate)
                .await?
                .code,
        ),
        None => None,
    };
    let matches = matching_types_with(
        &rules,
        &WorkFacts {
            class,
            work_type,
            criticality,
        },
    );
    let Some(draft) = draft else {
        let mut items = Vec::new();
        for (permit_type, rule) in &matches {
            items.push(item(db, rule, permit_type).await?);
        }
        return Ok(items);
    };
    let type_id = type_id.unwrap_or(draft.type_id);
    draft.once_saved(db, &rules, &matches, equipment_id, type_id).await
}

/// What a draft carries that decides what it requires once saved.
struct Draft {
    id: i64,
    equipment_id: Option<i64>,
    type_id: i64,
    site: Option<i64>,
    rule_code: Option<String>,
    /// The requirement of the draft's columns was lifted (a rule's, or a safety request's).
    lifted: bool,
    from_safety_request: bool,
    set: RequiredSet,
}

impl Draft {
    async fn read(db: &impl ConnectionTrait, wo_id: i64) -> AppResult<Self> {
        let row = db
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                format!(
                    "SELECT wo.equipment_id, wo.type_id, wo.entity_id, wo.permit_rule_code, \
                            wo.permit_rule_cleared_at, wo.permit_from_safety_di, {SELECT_COLUMNS} \
                       FROM work_orders wo {SELECT_JOIN} WHERE wo.id = ?"
                ),
                [wo_id.into()],
            ))
            .await?
            .ok_or_else(|| AppError::NotFound {
                entity: "WorkOrder".into(),
                id: wo_id.to_string(),
            })?;
        Ok(Self {
            id: wo_id,
            equipment_id: row.try_get("", "equipment_id")?,
            type_id: row.try_get("", "type_id")?,
            site: row.try_get("", "entity_id")?,
            rule_code: row.try_get("", "permit_rule_code")?,
            lifted: row.try_get::<Option<String>>("", "permit_rule_cleared_at")?.is_some(),
            from_safety_request: row.try_get::<i64>("", "permit_from_safety_di")? != 0,
            set: from_query_row(&row, wo_id)?,
        })
    }

    /// Whether saving with this equipment moves the draft to another site, where nothing lifted at
    /// its site holds (`permit_requirement::void_clearing_on_site_change`).
    async fn leaves_its_site(&self, db: &impl ConnectionTrait, equipment_id: Option<i64>) -> AppResult<bool> {
        let (Some(site), Some(equipment)) = (self.site.filter(|n| *n > 0), equipment_id) else {
            return Ok(false);
        };
        if self.equipment_id == Some(equipment) {
            return Ok(false);
        }
        let node = match db
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT installed_at_node_id FROM equipment WHERE id = ?",
                [equipment.into()],
            ))
            .await?
        {
            Some(row) => row.try_get::<Option<i64>>("", "installed_at_node_id")?,
            None => None,
        };
        // An equipment installed nowhere is refused by the save.
        Ok(node.is_some_and(|n| n > 0 && n != site))
    }

    /// The set not lifted once saved, in the order of the save: liftings void at another site, then
    /// the matching rules, which only add, then a rule received from another PC judged again here.
    async fn once_saved(
        mut self,
        db: &impl ConnectionTrait,
        rules: &PublishedRules,
        matches: &[(String, String)],
        equipment_id: Option<i64>,
        type_id: i64,
    ) -> AppResult<Vec<PermitPreviewItem>> {
        let moved = self.leaves_its_site(db, equipment_id).await?;
        if moved {
            self.set.withdraw_clearings();
        }
        // A draft without a rule gets its first one, and a lifting decided without it is withdrawn.
        let first_rule_type = match self.rule_code {
            Some(_) => None,
            None => {
                evaluate_with(db, rules, equipment_id, type_id, false)
                    .await?
                    .permit_type_code
            }
        };
        for (permit_type, rule) in matches {
            self.set.add(permit_type, rule);
        }
        let replaced = received_rule_once_saved(db, rules, self.id, equipment_id, type_id).await?;
        let mut items = Vec::new();
        for required in self.set.items() {
            let permit_type = required.permit_type_code.as_str();
            let first = first_rule_type.as_deref() == Some(permit_type);
            let new_rule = replaced
                .as_ref()
                .filter(|(_, given)| given.as_deref() == Some(permit_type))
                .map(|(rule, _)| rule);
            if required.clearing.is_none() || first || new_rule.is_some() {
                items.push(item(db, new_rule.unwrap_or(&required.rule_code), permit_type).await?);
            }
        }
        if items.is_empty() && moved && self.lifted && (self.rule_code.is_some() || self.from_safety_request) {
            items.push(PermitPreviewItem {
                rule_label: match self.rule_code.as_deref() {
                    Some(code) => Some(rule_label(db, code).await?.unwrap_or_else(|| code.to_string())),
                    None => None,
                },
                rule_code: self.rule_code,
                permit_type_code: None,
                permit_type_name: None,
            });
        }
        Ok(items)
    }
}

async fn item(db: &impl ConnectionTrait, rule: &str, permit_type: &str) -> AppResult<PermitPreviewItem> {
    Ok(PermitPreviewItem {
        rule_code: Some(rule.to_string()),
        rule_label: Some(rule_label(db, rule).await?.unwrap_or_else(|| rule.to_string())),
        permit_type_code: Some(permit_type.to_string()),
        permit_type_name: Some(
            permit_type_name(db, permit_type)
                .await?
                .unwrap_or_else(|| permit_type.to_string()),
        ),
    })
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
