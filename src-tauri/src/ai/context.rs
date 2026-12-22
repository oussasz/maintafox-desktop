//! The fact sheet given to Dalil and Marko (plan §2 "Limites selon le rôle", ADR-006 §4).
//!
//! Every read goes through the same IPC commands as the screens (`get_wo`, `list_wo`,
//! `get_asset_by_id`, `get_asset_history_summary`), so the AI sees exactly what the person may
//! see, with their permissions and their sites. Only maintenance fields are copied: no person's
//! salary, absence, health, evaluation, credentials or audit trail is ever read here.

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::errors::{AppError, AppResult};
use crate::state::AppState;

/// What the person attached to the question.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ContextRef {
    #[serde(rename_all = "camelCase")]
    WorkOrder { id: i64 },
    #[serde(rename_all = "camelCase")]
    Equipment { id: i64 },
}

/// One field of a card. `key` is a stable code the window translates; `value` is the business
/// value as stored (dates in ISO, numbers as plain decimals) so the window formats it. For an
/// order's type and status `value` is the code, translated like on the order screens, and
/// `label` the stored label of that code.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Field {
    pub key: String,
    pub value: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

/// One record of the plant, read with the person's rights. The window shows it as a card in the
/// answer, and the model gets the same fields as text, cited as `[S1]`, `[S2]`…
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    /// `S1`, `S2`… as cited in the answer.
    pub key: String,
    /// `workOrder` or `equipment`.
    pub kind: String,
    /// For the link to the record only; never shown.
    pub id: i64,
    /// Business label (code and title), never a raw id.
    pub label: String,
    pub fields: Vec<Field>,
    /// A record the question is about (full card), or one line of the recent history.
    pub primary: bool,
}

#[derive(Debug, Default)]
pub struct FactSheet {
    pub text: String,
    pub sources: Vec<Source>,
}

/// French label of a field for the model's fact sheet (the window has its own translations).
fn field_label(key: &str) -> &'static str {
    match key {
        "type" => "Type",
        "status" => "Statut",
        "assetStatus" => "Statut de l'équipement",
        "urgency" => "Urgence",
        "equipment" => "Équipement",
        "description" => "Description",
        "actualStart" => "Début réel",
        "actualEnd" => "Fin réelle",
        "closedAt" => "Clôture",
        "date" => "Date",
        "downtimeHours" => "Arrêt de production (h)",
        "durationHours" => "Durée réelle (h)",
        "rootCause" => "Cause racine",
        "correctiveAction" => "Action corrective",
        "notes" => "Notes",
        "failureMode" => "Mode de défaillance",
        "failureMechanism" => "Mécanisme",
        "failureCause" => "Cause",
        "failureEffect" => "Effet",
        "failureNotes" => "Notes de défaillance",
        "class" => "Classe",
        "family" => "Famille",
        "criticality" => "Criticité",
        "manufacturer" => "Fabricant",
        "model" => "Modèle",
        "site" => "Site",
        "commissionedAt" => "Mise en service",
        "workOrders" => "OT au total",
        "preventive" => "Préventifs",
        "failures" => "Défaillances",
        "availabilityPercent" => "Disponibilité (%)",
        _ => "Info",
    }
}

/// French name of an order status for the fact sheet, as on the French order screens (older codes
/// read as the status that replaced them). `None` for a code this version does not know.
fn status_label_fr(code: &str) -> Option<&'static str> {
    Some(match code {
        "draft" => "Brouillon",
        "planning" | "awaiting_approval" | "planned" => "En planification",
        "ready" | "released" | "ready_to_schedule" | "assigned" => "Prêt",
        "in_progress" => "En cours",
        "on_hold" | "waiting_for_prerequisite" | "paused" => "En attente",
        "completed" | "mechanically_complete" | "technically_verified" => "Terminé",
        "closed" => "Clôturé",
        "cancelled" => "Annulé",
        _ => return None,
    })
}

/// What the model reads for a field: a label, never the code when one is known.
fn sheet_value(field: &Field) -> &str {
    let stored = field.label.as_deref().unwrap_or(&field.value);
    if field.key == "status" {
        status_label_fr(&field.value).unwrap_or(stored)
    } else {
        stored
    }
}

const FIELD_MAX: usize = 600;
const SHEET_MAX: usize = 7_000;
const RECENT_WORK_ORDERS: i64 = 8;

/// Removes control characters and clips a field.
pub fn clean(text: &str) -> String {
    let t: String = text
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if t.chars().count() > FIELD_MAX {
        t.chars().take(FIELD_MAX).collect::<String>() + "…"
    } else {
        t
    }
}

fn push(fields: &mut Vec<Field>, key: &str, value: Option<impl AsRef<str>>) {
    if let Some(v) = value {
        let v = clean(v.as_ref());
        if !v.is_empty() {
            fields.push(Field {
                key: key.into(),
                value: v,
                label: None,
            });
        }
    }
}

/// A field whose `value` is a code: the window translates it, the stored label goes with it.
fn push_coded(fields: &mut Vec<Field>, key: &str, code: Option<&str>, label: Option<&str>) {
    let before = fields.len();
    push(fields, key, code);
    if fields.len() > before {
        if let Some(f) = fields.last_mut() {
            f.label = label.map(clean).filter(|l| !l.is_empty());
        }
    }
}

/// Type and status of an order, the same for the attached order and for a history line.
fn push_type_and_status(
    fields: &mut Vec<Field>,
    type_code: Option<&str>,
    type_label: Option<&str>,
    status_code: Option<&str>,
    status_label: Option<&str>,
) {
    push_coded(fields, "type", type_code, type_label);
    push_coded(fields, "status", status_code, status_label);
}

fn num(v: Option<f64>) -> Option<String> {
    v.map(|h| format!("{h:.1}"))
}

impl FactSheet {
    fn add(&mut self, kind: &str, id: i64, label: String, fields: Vec<Field>, primary: bool) -> String {
        let key = format!("S{}", self.sources.len() + 1);
        if !self.text.is_empty() {
            self.text.push('\n');
        }
        let kind_word = if kind == "workOrder" {
            "Ordre de travail"
        } else {
            "Équipement"
        };
        self.text.push_str(&format!("[{key}] {kind_word} {label}\n"));
        for f in &fields {
            self.text
                .push_str(&format!("  {} : {}\n", field_label(&f.key), sheet_value(f)));
        }
        self.sources.push(Source {
            key: key.clone(),
            kind: kind.into(),
            id,
            label,
            fields,
            primary,
        });
        key
    }

    fn has(&self, kind: &str, id: i64) -> bool {
        self.sources.iter().any(|s| s.kind == kind && s.id == id)
    }

    fn clip(mut self) -> Self {
        if self.text.chars().count() > SHEET_MAX {
            self.text = self.text.chars().take(SHEET_MAX).collect::<String>() + "\n…";
        }
        self
    }
}

fn wo_label(wo: &crate::wo::domain::WorkOrder) -> String {
    clean(&format!("{} — {}", wo.code, wo.title))
}

fn wo_fields(r: &crate::wo::queries::WoGetResponse) -> Vec<Field> {
    let wo = &r.wo;
    let mut l = vec![];
    push_type_and_status(
        &mut l,
        wo.type_code.as_deref(),
        wo.type_label.as_deref(),
        wo.status_code.as_deref(),
        wo.status_label.as_deref(),
    );
    push(&mut l, "urgency", wo.urgency_label.as_ref());
    push(
        &mut l,
        "equipment",
        wo.asset_code
            .as_ref()
            .map(|c| format!("{c} — {}", wo.asset_label.clone().unwrap_or_default())),
    );
    push(&mut l, "description", wo.description.as_ref());
    push(&mut l, "actualStart", wo.actual_start.as_ref());
    push(&mut l, "actualEnd", wo.actual_end.as_ref());
    push(&mut l, "closedAt", wo.closed_at.as_ref());
    push(&mut l, "downtimeHours", num(wo.downtime_hours));
    push(&mut l, "durationHours", num(wo.actual_duration_hours));
    push(&mut l, "rootCause", wo.root_cause_summary.as_ref());
    push(&mut l, "correctiveAction", wo.corrective_action_summary.as_ref());
    push(&mut l, "notes", wo.notes.as_ref());
    if let Some(f) = &r.failure_detail {
        push(&mut l, "failureMode", f.failure_mode_label.as_ref());
        push(&mut l, "failureMechanism", f.failure_mechanism_label.as_ref());
        push(&mut l, "failureCause", f.failure_cause_label.as_ref());
        push(&mut l, "failureEffect", f.failure_effect_label.as_ref());
        push(&mut l, "failureNotes", f.notes.as_ref());
    }
    l
}

/// True for refusals that only mean "this part is not for you": the sheet goes on without it.
fn is_refusal(e: &AppError) -> bool {
    matches!(
        e,
        AppError::PermissionDenied(_)
            | AppError::Permission { .. }
            | AppError::NotFound { .. }
            | AppError::OrgValidationFailed(_)
            | AppError::LicenseDenied { .. }
    )
}

async fn work_order_part(state: &State<'_, AppState>, sheet: &mut FactSheet, id: i64) -> AppResult<()> {
    if sheet.has("workOrder", id) {
        return Ok(());
    }
    let r = crate::commands::wo::get_wo(id, state.clone()).await?;
    let equipment = r.wo.equipment_id;
    sheet.add("workOrder", r.wo.id, wo_label(&r.wo), wo_fields(&r), true);
    if let Some(eq) = equipment {
        match equipment_part(state, sheet, eq).await {
            Ok(()) => {}
            Err(e) if is_refusal(&e) => {}
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

async fn equipment_part(state: &State<'_, AppState>, sheet: &mut FactSheet, id: i64) -> AppResult<()> {
    if sheet.has("equipment", id) {
        return Ok(());
    }
    let asset = crate::commands::assets::get_asset_by_id(id, state.clone()).await?;
    let mut l = vec![];
    push(&mut l, "class", asset.class_name.as_ref());
    push(&mut l, "family", asset.family_name.as_ref());
    push(&mut l, "criticality", asset.criticality_code.as_ref());
    // A lifecycle code (e.g. ACTIVE_IN_SERVICE): the window shows its translated label.
    push(&mut l, "assetStatus", Some(&asset.status_code));
    push(&mut l, "manufacturer", asset.manufacturer.as_ref());
    push(&mut l, "model", asset.model.as_ref());
    push(&mut l, "site", asset.org_node_name.as_ref());
    push(&mut l, "commissionedAt", asset.commissioned_at.as_ref());
    push(&mut l, "notes", asset.notes.as_ref());
    match crate::commands::assets::get_asset_history_summary(id, state.clone()).await {
        Ok(h) => {
            push(&mut l, "workOrders", Some(h.wo_count.to_string()));
            push(&mut l, "preventive", Some(h.pm_count.to_string()));
            push(&mut l, "failures", Some(h.failure_count.to_string()));
            push(&mut l, "availabilityPercent", num(h.availability_percent));
        }
        Err(e) if is_refusal(&e) => {}
        Err(e) => return Err(e),
    }
    let label = clean(&format!("{} — {}", asset.asset_code, asset.asset_name));
    sheet.add("equipment", asset.id, label, l, true);

    let filter = crate::wo::queries::WoListFilter {
        equipment_id: Some(id),
        limit: RECENT_WORK_ORDERS,
        offset: 0,
        ..Default::default()
    };
    match crate::commands::wo::list_wo(filter, state.clone()).await {
        Ok(page) => {
            for wo in page.items {
                if sheet.has("workOrder", wo.id) {
                    continue;
                }
                let mut l = vec![];
                push_type_and_status(
                    &mut l,
                    wo.type_code.as_deref(),
                    wo.type_label.as_deref(),
                    wo.status_code.as_deref(),
                    wo.status_label.as_deref(),
                );
                push(
                    &mut l,
                    "date",
                    Some(wo.actual_end.clone().unwrap_or_else(|| wo.created_at.clone())),
                );
                push(&mut l, "downtimeHours", num(wo.downtime_hours));
                push(&mut l, "rootCause", wo.root_cause_summary.as_ref());
                sheet.add("workOrder", wo.id, wo_label(&wo), l, false);
            }
        }
        Err(e) if is_refusal(&e) => {}
        Err(e) => return Err(e),
    }
    Ok(())
}

/// Codes typed in the question that may name a record (`CHD-01`, `P3`, `OT-2026-0415`): a
/// letter and a digit, at most 32 characters. At most `MAX_DETECTED` distinct ones.
pub fn code_candidates(question: &str) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    for raw in question.split(|c: char| !(c.is_alphanumeric() || c == '-' || c == '_' || c == '/')) {
        let t = raw.trim_matches(|c: char| c == '-' || c == '_' || c == '/');
        let n = t.chars().count();
        if !(2..=32).contains(&n) || !t.chars().any(|c| c.is_ascii_digit()) || !t.chars().any(|c| c.is_alphabetic()) {
            continue;
        }
        if !out.iter().any(|o| o.eq_ignore_ascii_case(t)) {
            out.push(t.to_string());
        }
        if out.len() >= MAX_DETECTED {
            break;
        }
    }
    out
}

const MAX_DETECTED: usize = 3;

/// Finds the records named by code in the question, with the person's own list rights: an exact
/// work-order code first, then an exact equipment code. Unknown codes are ignored.
pub async fn detect(state: &State<'_, AppState>, question: &str) -> Vec<ContextRef> {
    let mut found = vec![];
    for code in code_candidates(question) {
        let filter = crate::wo::queries::WoListFilter {
            search: Some(code.clone()),
            limit: 5,
            offset: 0,
            ..Default::default()
        };
        if let Ok(page) = crate::commands::wo::list_wo(filter, state.clone()).await {
            if let Some(wo) = page.items.iter().find(|w| w.code.eq_ignore_ascii_case(&code)) {
                found.push(ContextRef::WorkOrder { id: wo.id });
                continue;
            }
        }
        if let Ok(assets) =
            crate::commands::assets::list_assets(None, None, Some(code.clone()), Some(5), state.clone()).await
        {
            if let Some(a) = assets.iter().find(|a| a.asset_code.eq_ignore_ascii_case(&code)) {
                found.push(ContextRef::Equipment { id: a.id });
            }
        }
    }
    found
}

/// Builds the fact sheet for `refs` (the attached record first, then the ones named in the
/// question) with the signed-in person's rights. A record the person may not see is left out;
/// only the attached one (first) reports its refusal.
pub async fn build(state: &State<'_, AppState>, refs: &[ContextRef]) -> AppResult<FactSheet> {
    let mut sheet = FactSheet::default();
    for (i, r) in refs.iter().enumerate() {
        let part = match r {
            ContextRef::WorkOrder { id } => work_order_part(state, &mut sheet, *id).await,
            ContextRef::Equipment { id } => equipment_part(state, &mut sheet, *id).await,
        };
        match part {
            Ok(()) => {}
            Err(e) if i > 0 && is_refusal(&e) => {}
            Err(e) => return Err(e),
        }
    }
    Ok(sheet.clip())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clean_strips_control_characters_and_clips() {
        assert_eq!(clean("a\u{0}b\n\tc   d"), "a b c d");
        let long = "x".repeat(FIELD_MAX + 50);
        assert_eq!(clean(&long).chars().count(), FIELD_MAX + 1);
    }

    #[test]
    fn sources_are_numbered_and_labelled() {
        let mut s = FactSheet::default();
        let mut fields = vec![];
        push(&mut fields, "type", Some("Correctif"));
        push(&mut fields, "downtimeHours", num(Some(2.5)));
        push(&mut fields, "notes", None::<String>);
        let k1 = s.add("workOrder", 7, "OT-0007 — Pompe P3".into(), fields, true);
        let k2 = s.add("equipment", 3, "P3 — Pompe".into(), vec![], false);
        assert_eq!((k1.as_str(), k2.as_str()), ("S1", "S2"));
        assert!(s.text.starts_with("[S1] Ordre de travail OT-0007"));
        assert!(s.text.contains("  Type : Correctif\n"));
        assert!(s.text.contains("  Arrêt de production (h) : 2.5"));
        assert!(s.text.contains("[S2] Équipement P3 — Pompe"));
        assert_eq!(s.sources[0].fields.len(), 2, "empty fields are left out");
        assert!(s.has("equipment", 3) && !s.has("equipment", 7));
        let json = serde_json::to_value(&s.sources[0]).unwrap();
        assert_eq!(
            json["fields"][0],
            serde_json::json!({"key": "type", "value": "Correctif"})
        );
        assert_eq!(json["primary"], true);
    }

    #[test]
    fn the_sheet_names_the_status_in_french_and_the_card_gets_the_codes() {
        let mut s = FactSheet::default();
        let mut fields = vec![];
        push_type_and_status(
            &mut fields,
            Some("emergency"),
            Some("Dépannage d'urgence"),
            Some("closed"),
            Some("Closed"),
        );
        s.add("workOrder", 7, "OT-0007 — Pompe P3".into(), fields, false);
        assert!(s.text.contains("  Statut : Clôturé\n"), "{}", s.text);
        assert!(s.text.contains("  Type : Dépannage d'urgence\n"), "{}", s.text);
        assert!(
            !s.text.contains("Closed") && !s.text.contains("emergency"),
            "{}",
            s.text
        );
        let json = serde_json::to_value(&s.sources[0]).unwrap();
        assert_eq!(
            json["fields"],
            serde_json::json!([
                {"key": "type", "value": "emergency", "label": "Dépannage d'urgence"},
                {"key": "status", "value": "closed", "label": "Closed"},
            ])
        );
    }

    #[test]
    fn sheet_statuses_are_those_of_the_french_order_screens() {
        let ot: serde_json::Value =
            serde_json::from_str(include_str!("../../../src/i18n/locale-data/fr/ot.json")).unwrap();
        for (code, key) in [
            ("draft", "draft"),
            ("planning", "planning"),
            ("ready", "ready"),
            ("in_progress", "inProgress"),
            ("on_hold", "onHold"),
            ("completed", "completed"),
            ("closed", "closed"),
            ("cancelled", "cancelled"),
        ] {
            assert_eq!(status_label_fr(code), ot["status"][key].as_str(), "{code}");
        }
        assert_eq!(status_label_fr("released"), status_label_fr("ready"));
        assert_eq!(status_label_fr("not_a_status"), None);
    }

    #[test]
    fn codes_in_the_question() {
        assert_eq!(
            code_candidates("La CHD-01 fuit encore, voir OT-2026-0415 et la pompe P3."),
            vec!["CHD-01", "OT-2026-0415", "P3"]
        );
        assert!(code_candidates("la pompe vibre depuis 3 jours").is_empty());
        assert_eq!(code_candidates("p3 P3 p3").len(), 1);
        assert_eq!(code_candidates("A1 B2 C3 D4 E5").len(), MAX_DETECTED);
    }

    #[test]
    fn context_ref_wire_format() {
        let c: ContextRef = serde_json::from_str(r#"{"kind":"workOrder","id":12}"#).unwrap();
        assert_eq!(c, ContextRef::WorkOrder { id: 12 });
        let c: ContextRef = serde_json::from_str(r#"{"kind":"equipment","id":3}"#).unwrap();
        assert_eq!(c, ContextRef::Equipment { id: 3 });
    }
}
