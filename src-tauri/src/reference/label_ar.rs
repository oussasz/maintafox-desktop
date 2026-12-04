//! Arabic labels of reference data, for the phone.
//!
//! The desktop is French / English; the phone is also Arabic. A list value the phone shows keeps
//! its French label (`reference_values.label`, or the table's own name), its English label where
//! the list has one (`metadata_json.label_en`), and an optional Arabic label beside it:
//! - `metadata_json.label_ar` for reference values (urgency levels, work-order types);
//! - the nullable column `permit_types.name_ar` for permit types (migration 300).
//!
//! The Arabic label travels with its row like every other column (universal-entity-sync). The
//! phone shows it on an Arabic screen and the French label when it is empty, never a code.
//!
//! Stored as typed: an Arabic label that was cleared is kept as an empty text where the row keeps
//! metadata (`""`), so the starter labels of the product ([`crate::reference::urgency_scale`])
//! fill only a value that never had one and never undo a plant's choice.

use std::collections::HashMap;

use crate::errors::AppResult;

/// Longest Arabic label accepted (characters).
pub const LABEL_AR_MAX_CHARS: usize = 120;

/// Refusal code of an Arabic label longer than [`LABEL_AR_MAX_CHARS`] (translated by the desktop).
pub const CODE_LABEL_AR_TOO_LONG: &str = "GATE_LABEL_AR_TOO_LONG";

/// The Arabic label as stored: trimmed; empty when there is none (the phone shows French).
/// Length is the only rule.
pub fn clean_label_ar(raw: &str) -> AppResult<String> {
    let label = raw.trim();
    if label.chars().count() > LABEL_AR_MAX_CHARS {
        return Err(crate::errors::org_validation_failed(
            CODE_LABEL_AR_TOO_LONG,
            format!("The Arabic label is too long ({LABEL_AR_MAX_CHARS} characters at most)."),
            HashMap::from([("max".to_string(), LABEL_AR_MAX_CHARS.to_string())]),
        ));
    }
    Ok(label.to_string())
}

/// SQL giving the Arabic label of the reference value aliased `alias` (`metadata_json.label_ar`),
/// NULL when it has none, the label is empty or the metadata is not valid JSON.
pub fn metadata_label_ar_sql(alias: &str) -> String {
    format!(
        "NULLIF(TRIM(CASE WHEN json_valid({alias}.metadata_json) \
                          THEN json_extract({alias}.metadata_json, '$.label_ar') END), '')"
    )
}

/// The Arabic label held in a reference value's metadata, `None` when it has none or it is empty.
pub fn metadata_label_ar(metadata_json: Option<&str>) -> Option<String> {
    let value: serde_json::Value = serde_json::from_str(metadata_json?).ok()?;
    value
        .get("label_ar")
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(str::to_string)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_arabic_label_is_trimmed_and_only_its_length_is_checked() {
        assert_eq!(clean_label_ar("  عاجل  ").expect("label"), "عاجل");
        assert_eq!(clean_label_ar("   ").expect("empty"), "");
        assert!(clean_label_ar(&"ع".repeat(LABEL_AR_MAX_CHARS)).is_ok());
        let err = clean_label_ar(&"ع".repeat(LABEL_AR_MAX_CHARS + 1)).expect_err("too long");
        assert!(format!("{err:?}").contains(CODE_LABEL_AR_TOO_LONG), "{err:?}");
    }

    #[test]
    fn the_metadata_label_is_read_only_when_it_is_text() {
        assert_eq!(
            metadata_label_ar(Some(r#"{"label_ar":" طارئ "}"#)).as_deref(),
            Some("طارئ")
        );
        assert_eq!(metadata_label_ar(Some(r#"{"label_ar":""}"#)), None);
        assert_eq!(metadata_label_ar(Some(r#"{"label_en":"Low"}"#)), None);
        assert_eq!(metadata_label_ar(Some("not json")), None);
        assert_eq!(metadata_label_ar(None), None);
    }
}
