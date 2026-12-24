use sea_orm::{ConnectionTrait, DatabaseConnection};

use crate::entitlements::domain::{EntitlementEnvelopeInput, ENTITLEMENT_SIGNATURE_ALG};
use crate::entitlements::module_gate::ModuleGate;
use crate::entitlements::queries;
use crate::entitlements::test_support::{now_rfc3339, sign_envelope};
use crate::entitlements::trusted_keys::TEST_ENTITLEMENT_KEY_ID;
use crate::errors::AppError;

async fn setup_db() -> DatabaseConnection {
    let db = crate::db::test_db::migrated().await;
    crate::license::security::ensure_default_licensing_trust_keys(&db)
        .await
        .expect("seed trusted signing keys (as startup.rs does)");
    db
}

fn base_envelope(envelope_id: &str, lineage_version: i64, previous: Option<&str>) -> EntitlementEnvelopeInput {
    let mut input = EntitlementEnvelopeInput {
        envelope_id: envelope_id.to_string(),
        previous_envelope_id: previous.map(|v| v.to_string()),
        lineage_version,
        issuer: "maintafox-vps".to_string(),
        key_id: TEST_ENTITLEMENT_KEY_ID.to_string(),
        signature_alg: ENTITLEMENT_SIGNATURE_ALG.to_string(),
        tier: "enterprise".to_string(),
        state: "active".to_string(),
        channel: "stable".to_string(),
        machine_slots: 5,
        feature_flags_json: r#"{}"#.to_string(),
        capabilities_json:
            r#"{"equipment":true,"inventory":true,"finance":true,"planning":true,"sync":true,"pm":true,"personnel":true}"#
                .to_string(),
        policy_json: r#"{"grace_allowed_modules":["sync","equipment","inventory"]}"#.to_string(),
        // Signed "now": the verifier enforces a 24h anti-replay window on issued_at, so a fixed
        // date turned these tests into time bombs once it was older than a day.
        issued_at: now_rfc3339(),
        valid_from: now_rfc3339(),
        valid_until: "2099-01-01T00:00:00Z".to_string(),
        offline_grace_until: "2099-01-03T00:00:00Z".to_string(),
        signature: String::new(),
    };
    input.signature = sign_envelope(&input);
    input
}

#[tokio::test]
async fn soft_lineage_refresh_supersedes_without_growing_rows() {
    let db = setup_db().await;
    let env1 = base_envelope("env-soft-1", 1, None);
    queries::apply_entitlement_envelope(&db, env1)
        .await
        .expect("apply soft v1");

    let mut env2 = base_envelope("env-soft-2", 1, None);
    env2.signature = sign_envelope(&env2);
    queries::apply_entitlement_envelope(&db, env2)
        .await
        .expect("apply soft refresh");

    let count: i64 = db
        .query_one(sea_orm::Statement::from_sql_and_values(
            sea_orm::DatabaseBackend::Sqlite,
            "SELECT COUNT(*) AS count FROM entitlement_envelopes",
            [],
        ))
        .await
        .expect("count query")
        .expect("count row")
        .try_get("", "count")
        .expect("count");
    assert_eq!(count, 1, "soft-lineage refresh must supersede in place");

    let summary = queries::get_entitlement_summary(&db).await.expect("summary");
    assert_eq!(summary.envelope_id.as_deref(), Some("env-soft-2"));
}

#[tokio::test]
async fn signed_envelope_persists_and_capability_check_is_enforced() {
    let db = setup_db().await;
    let envelope = base_envelope("env-001", 1, None);
    let applied = queries::apply_entitlement_envelope(&db, envelope)
        .await
        .expect("apply signed envelope");
    assert!(applied.verified);

    let summary = queries::get_entitlement_summary(&db).await.expect("summary");
    assert_eq!(summary.effective_state, "active");
    assert_eq!(summary.envelope_id.as_deref(), Some("env-001"));

    queries::enforce_capability_for_permission(&db, crate::rbac::permissions::INV_MANAGE)
        .await
        .expect("inventory capability allowed");
    queries::enforce_capability_for_permission(&db, crate::rbac::permissions::INV_VIEW)
        .await
        .expect("inventory view maps to same module");
}

#[tokio::test]
async fn malformed_signature_is_rejected_and_does_not_become_active() {
    let db = setup_db().await;
    let mut envelope = base_envelope("env-bad", 1, None);
    envelope.signature = "tampered-signature".to_string();
    let applied = queries::apply_entitlement_envelope(&db, envelope)
        .await
        .expect("store tampered envelope");
    assert!(!applied.verified);
    assert_eq!(applied.verification_result, "invalid_signature");

    let summary = queries::get_entitlement_summary(&db).await.expect("summary");
    // Legacy-safe fallback remains active when no valid envelope is available.
    assert_eq!(summary.effective_state, "active");
    assert!(summary.envelope_id.is_none());
}

/// The licence in force, sent again under its own id with other modules and a signature that does
/// not verify: refused, and the modules it includes stay (the permit gate depends on them).
#[tokio::test]
async fn an_unverified_envelope_never_rewrites_the_licence_in_force() {
    let db = setup_db().await;
    let mut signed = base_envelope("env-in-force", 1, None);
    signed.capabilities_json = r#"{"permits":true}"#.to_string();
    signed.signature = sign_envelope(&signed);
    queries::apply_entitlement_envelope(&db, signed.clone())
        .await
        .expect("licence");

    let mut forged = signed;
    forged.capabilities_json = r#"{"permits":false}"#.to_string();
    let applied = queries::apply_entitlement_envelope(&db, forged)
        .await
        .expect("answered");
    assert!(!applied.verified);
    assert!(crate::entitlements::module_gate::applies(&db, ModuleGate::Permit)
        .await
        .expect("gate"));
    let summary = queries::get_entitlement_summary(&db).await.expect("summary");
    assert_eq!(summary.envelope_id.as_deref(), Some("env-in-force"));
}

#[tokio::test]
async fn state_transitions_and_mid_session_policy_refresh_are_consistent() {
    let db = setup_db().await;
    let env1 = base_envelope("env-100", 1, None);
    queries::apply_entitlement_envelope(&db, env1).await.expect("apply v1");
    queries::enforce_capability_for_permission(&db, crate::rbac::permissions::FIN_MANAGE)
        .await
        .expect("finance write allowed in v1");

    let mut env2 = base_envelope("env-101", 2, Some("env-100"));
    env2.state = "suspended".to_string();
    env2.capabilities_json =
        r#"{"equipment":true,"inventory":true,"finance":false,"planning":true,"sync":true}"#.to_string();
    env2.signature = sign_envelope(&env2);
    queries::apply_entitlement_envelope(&db, env2)
        .await
        .expect("apply v2 suspended");

    let blocked = queries::enforce_capability_for_permission(&db, crate::rbac::permissions::FIN_MANAGE)
        .await
        .expect_err("finance write must be blocked when suspended");
    assert!(format!("{blocked}").contains("Entitlement capability blocked"));
    // Coded for the screen: which module, and that the licence is not in force.
    assert!(
        format!("{blocked}").contains("LICENCE_MODULE_OFF:module=finance,state=suspended:"),
        "{blocked}"
    );
    assert!(matches!(blocked, crate::errors::AppError::PermissionDenied(_)));

    let summary = queries::get_entitlement_summary(&db).await.expect("summary");
    assert_eq!(summary.state, "suspended");
    assert_eq!(summary.effective_state, "suspended");
}

#[tokio::test]
async fn entitlement_diagnostics_include_lineage_and_runbooks() {
    let db = setup_db().await;
    let env1 = base_envelope("env-diag-1", 1, None);
    queries::apply_entitlement_envelope(&db, env1).await.expect("apply v1");
    let env2 = base_envelope("env-diag-2", 2, Some("env-diag-1"));
    queries::apply_entitlement_envelope(&db, env2).await.expect("apply v2");

    let diagnostics = queries::get_entitlement_diagnostics(&db, Some(10))
        .await
        .expect("diagnostics");
    assert!(diagnostics.lineage.len() >= 2);
    assert!(!diagnostics.runbook_links.is_empty());
    assert_eq!(diagnostics.summary.envelope_id.as_deref(), Some("env-diag-2"));
}

#[tokio::test]
async fn lineage_requires_previous_reference_for_new_versions() {
    let db = setup_db().await;
    let env1 = base_envelope("env-lineage-1", 1, None);
    queries::apply_entitlement_envelope(&db, env1).await.expect("apply v1");

    let mut broken = base_envelope("env-lineage-2", 2, Some("missing-parent"));
    broken.signature = sign_envelope(&broken);
    let err = queries::apply_entitlement_envelope(&db, broken)
        .await
        .expect_err("lineage should fail");
    assert!(format!("{err}").contains("previous_envelope_id"));
}

#[tokio::test]
async fn compromised_signing_key_blocks_entitlement_acceptance() {
    let db = setup_db().await;
    crate::license::security::mark_key_compromised(&db, "maintafox-vps", TEST_ENTITLEMENT_KEY_ID, "incident drill")
        .await
        .expect("mark compromised");
    let envelope = base_envelope("env-compromised", 1, None);
    let err = queries::apply_entitlement_envelope(&db, envelope)
        .await
        .expect_err("compromised key must be rejected");
    match err {
        AppError::LicenseDenied { reason_code, .. } => assert_eq!(reason_code, "compromised_key"),
        other => panic!("expected compromised key denial, got: {other}"),
    }
}

/// Cross-language contract: `testdata/ed25519_vector.json` is produced by the control plane's
/// real signer (`maintafox-vendor-console/api/scripts/entitlement-ed25519-vector.mjs`).
/// Regenerate it with that script whenever the canonical payload changes on either side.
#[test]
fn server_signed_vector_verifies_and_canonical_payload_matches_byte_for_byte() {
    use crate::entitlements::trusted_keys::{verify_entitlement_signature, SignatureCheck};

    let vector: serde_json::Value =
        serde_json::from_str(include_str!("testdata/ed25519_vector.json")).expect("vector json");
    assert_eq!(
        vector["public_key_hex"].as_str(),
        Some(crate::entitlements::test_support::test_public_key_hex().as_str()),
        "server and desktop must derive the same TEST-ONLY key"
    );
    let envelope: EntitlementEnvelopeInput =
        serde_json::from_value(vector["envelope"].clone()).expect("vector envelope");

    let canonical = queries::canonical_payload(&envelope);
    assert_eq!(
        canonical,
        vector["canonical_payload"].as_str().expect("canonical"),
        "Rust canonical_payload must equal Node canonicalPayload byte-for-byte"
    );
    assert_eq!(
        verify_entitlement_signature(
            &envelope.issuer,
            &envelope.key_id,
            canonical.as_bytes(),
            &envelope.signature
        ),
        SignatureCheck::Verified
    );

    let mut tampered = envelope.clone();
    tampered.machine_slots += 1;
    assert_eq!(
        verify_entitlement_signature(
            &tampered.issuer,
            &tampered.key_id,
            queries::canonical_payload(&tampered).as_bytes(),
            &tampered.signature
        ),
        SignatureCheck::InvalidSignature
    );
}

// ── A module that is not in the licence never blocks the others ─────────────────────────────────

/// The rights of the engine and of the screens belong to the same modules: a screen that hid what
/// the engine allows, or the reverse, would be a refusal nobody can explain.
#[test]
fn the_engine_and_the_screens_give_a_right_the_same_module() {
    let screens = include_str!("../../../src/lib/module-capability.ts");
    let mut entries = 0;
    for line in screens.lines().filter(|l| l.trim_start().starts_with("{ prefix: \"")) {
        let quoted: Vec<&str> = line.split('"').collect();
        let (prefix, module) = (quoted[1], quoted[3]);
        assert_eq!(
            super::queries::capability_from_permission(&format!("{prefix}view")),
            Some(module),
            "{prefix}"
        );
        entries += 1;
    }
    let engine = include_str!("queries.rs");
    assert_eq!(
        entries,
        engine.matches("permission.starts_with(\"").count(),
        "a prefix is known on one side only"
    );
    for gate in [
        ModuleGate::Permit,
        ModuleGate::PlanningSlot,
        ModuleGate::PreventiveGeneration,
        ModuleGate::FmecaParts,
        ModuleGate::NonStockPurchase,
    ] {
        assert!(
            screens.contains(&format!("module: \"{}\"", gate.module())),
            "{gate:?} belongs to a module the licence sells"
        );
    }
}

/// Tables of the modules sold separately, by the start of their name.
const SOLD_SEPARATELY: &[&str] = &[
    "work_permits",
    "permit_",
    "schedule_",
    "weekly_",
    "pm_",
    "inspection_",
    "fmeca_",
    "ram_",
    "failure_events",
    "stock_",
    "purchase_",
    "warehouses",
    "personnel",
    "training_",
    "qualification_",
    "certification_",
];

/// What the work orders and the requests read in those tables, and why it stops nobody whose
/// licence leaves the module out.
const READ_BY_ORDERS: &[(&str, &str, &str)] = &[
    // Shown, never judged.
    ("di/domain.rs", "inspection_", "the origin of a request"),
    ("wo/queries.rs", "inspection_", "the origin of an order"),
    ("wo/queries.rs", "pm_", "the origin of an order"),
    ("wo/queries.rs", "ram_", "the diagram an order is created from"),
    ("wo/queries.rs", "schedule_", "the slot shown on an order"),
    (
        "wo/queries.rs",
        "stock_",
        "parts still held in a store when the order changes site",
    ),
    ("wo/analytics.rs", "pm_", "the links of the report"),
    ("wo/analytics.rs", "permit_", "the links of the report"),
    ("wo/analytics.rs", "work_permits", "the links of the report"),
    (
        "wo/depannage.rs",
        "permit_",
        "the names of the permit types, and the drafts written for them",
    ),
    ("wo/workflow/readiness/mod.rs", "stock_", "the availability of parts"),
    ("wo/workflow/readiness/mod.rs", "purchase_", "the expected delivery"),
    // Judged only on what the module itself wrote, or on a choice made in its list.
    ("wo/parts.rs", "stock_", "the lines of a part taken from the store"),
    ("wo/parts.rs", "warehouses", "the lines of a part taken from the store"),
    ("wo/types.rs", "failure_events", "a type already used is not deleted"),
    (
        "wo/self_verification.rs",
        "work_permits",
        "work done under a permit is verified by someone else",
    ),
    // Whose work it is: read when a person or a crew is on the order, empty without one.
    ("wo/delay.rs", "personnel", "the name of a person"),
    ("wo/labor.rs", "personnel", "the person whose hours are booked"),
    (
        "wo/closeout.rs",
        "personnel",
        "hours booked to the person of the verifier's account",
    ),
    ("wo/execution_actor.rs", "personnel", "the crew the order is given to"),
    ("wo/shifts.rs", "schedule_", "the hours of a shift"),
    // Judged when the licence includes the module (`module_gate`).
    ("wo/workflow/actions/assign.rs", "schedule_", "ModuleGate::PlanningSlot"),
    (
        "wo/workflow/actions/schedule.rs",
        "schedule_",
        "ModuleGate::PlanningSlot",
    ),
    ("wo/closeout.rs", "fmeca_", "ModuleGate::FmecaParts"),
];

/// A new read of another module's tables in the work orders or the requests must say here why it
/// stops nobody without that module, or ask `module_gate`.
#[test]
fn the_orders_read_another_module_only_where_it_stops_nobody() {
    let src = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut files = Vec::new();
    for dir in ["wo", "di"] {
        crate::gate_codes_tests::source_files(&src.join(dir), &mut files);
    }
    let mut found = std::collections::BTreeSet::new();
    for path in files {
        let file = path
            .strip_prefix(&src)
            .expect("under src")
            .to_string_lossy()
            .replace('\\', "/");
        let text = std::fs::read_to_string(&path).expect("read source");
        let code: String = text
            .lines()
            .filter(|l| !l.trim_start().starts_with("//"))
            .collect::<Vec<_>>()
            .join("\n");
        for keyword_and_table in code
            .split(|c: char| !c.is_ascii_alphanumeric() && c != '_')
            .filter(|w| !w.is_empty())
            .collect::<Vec<_>>()
            .windows(2)
        {
            if !["FROM", "JOIN", "INTO", "UPDATE"].contains(&keyword_and_table[0]) {
                continue;
            }
            if let Some(module) = SOLD_SEPARATELY.iter().find(|p| keyword_and_table[1].starts_with(**p)) {
                found.insert((file.clone(), *module));
            }
        }
        for (_, _, gate) in READ_BY_ORDERS
            .iter()
            .filter(|(f, _, why)| *f == file && why.starts_with("ModuleGate::"))
        {
            assert!(code.contains(gate), "{file} no longer asks the licence ({gate})");
        }
    }
    let known: std::collections::BTreeSet<(String, &str)> =
        READ_BY_ORDERS.iter().map(|(f, t, _)| ((*f).to_string(), *t)).collect();
    assert_eq!(found, known);
}
