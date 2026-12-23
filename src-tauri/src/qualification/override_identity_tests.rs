//! A supervisor's override carried to another device. Local row ids differ from one device to the
//! next, so an override covers a certification or a skill by its sync id: the same one on every
//! device, and never another one that happens to have the same local number.

use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement, TransactionTrait};

use crate::errors::AppError;
use crate::qualification::gate::{
    check_person_for_permit_role, check_person_for_work_order, enforce_permit_role, enforce_user_on_work_order,
    enforce_work_order_assignment, record_account_work_order_override, QualificationOverrideInput,
};
use crate::sync::materialize::ApplyOutcome;
use crate::sync::row_codec::{self, RowLocator};

const PERSON: &str = "ovr-person";
const WORK_ORDER: &str = "ovr-wo";
const PERMIT: &str = "ovr-permit";
/// The supervisor who approves, and a login without a personnel record.
const SUPERVISOR: &str = "ovr-supervisor";
const ACCOUNT: &str = "ovr-account";
const ROLE: &str = "isolation_apply";

/// What a requirement asks for: a certification type or a skill, by its sync id.
#[derive(Clone, Copy, Debug)]
enum Kind {
    Certification,
    Skill,
}

impl Kind {
    fn table(self) -> &'static str {
        match self {
            Kind::Certification => "certification_types",
            Kind::Skill => "reference_values",
        }
    }

    /// `(the one overridden, another one)`.
    fn pair(self) -> (&'static str, &'static str) {
        match self {
            Kind::Certification => ("ovr-ct-welding", "ovr-ct-height"),
            Kind::Skill => ("ovr-skill-welding", "ovr-skill-height"),
        }
    }
}

async fn exec(db: &DatabaseConnection, sql: &str) {
    db.execute(Statement::from_string(DbBackend::Sqlite, sql.to_string()))
        .await
        .unwrap_or_else(|e| panic!("{sql}: {e}"));
}

async fn text(db: &DatabaseConnection, sql: &str) -> String {
    db.query_one(Statement::from_string(DbBackend::Sqlite, sql.to_string()))
        .await
        .expect("query")
        .expect("row")
        .try_get_by_index::<String>(0)
        .expect("text")
}

/// Local id on this device of the row with this sync id.
async fn id(db: &DatabaseConnection, table: &str, sync_id: &str) -> i64 {
    db.query_one(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        format!("SELECT id FROM {table} WHERE entity_sync_id = ?"),
        [sync_id.into()],
    ))
    .await
    .expect("query")
    .unwrap_or_else(|| panic!("{table} {sync_id} is not here"))
    .try_get("", "id")
    .expect("id")
}

/// A device holding the same work order, permit, person and logins as the other one, and the same
/// two certifications and two skills, numbered in the opposite order when `swapped`.
async fn device(swapped: bool) -> DatabaseConnection {
    let db = crate::db::test_db::seeded().await;
    exec(
        &db,
        &format!(
            "INSERT INTO personnel (entity_sync_id, employee_code, full_name, availability_status) \
             VALUES ('{PERSON}', 'OVR-1', 'Samir Soudeur', 'available')"
        ),
    )
    .await;
    for login in [SUPERVISOR, ACCOUNT] {
        exec(
            &db,
            &format!(
                "INSERT INTO user_accounts (entity_sync_id, username, display_name, identity_mode, is_active, is_admin, \
                 force_password_change, created_at, updated_at) \
                 VALUES ('{login}', '{login}', '{login}', 'local', 1, 0, 0, datetime('now'), datetime('now'))"
            ),
        )
        .await;
    }
    // The supervisor holds the certification right everywhere, as the administrator does.
    exec(
        &db,
        &format!(
            "INSERT INTO user_scope_assignments (entity_sync_id, user_id, role_id, scope_type, created_at, updated_at) \
             SELECT 'ovr-assignment', (SELECT id FROM user_accounts WHERE entity_sync_id = '{SUPERVISOR}'), r.id, \
                    'tenant', datetime('now'), datetime('now') FROM roles r WHERE r.name = 'Administrator'"
        ),
    )
    .await;
    let mut rows = vec![("welding", "Soudage ISO 9606"), ("height", "Travail en hauteur")];
    if swapped {
        rows.reverse();
    }
    for (code, label) in rows {
        exec(
            &db,
            &format!(
                "INSERT INTO certification_types (entity_sync_id, code, name, category, row_version) \
                 VALUES ('ovr-ct-{code}', 'OVR-{code}', '{label}', 'other', 1)"
            ),
        )
        .await;
        exec(
            &db,
            &format!(
                "INSERT INTO reference_values (entity_sync_id, set_id, code, label, sort_order, is_active) \
                 SELECT 'ovr-skill-{code}', rs.id, 'OVR-{code}', '{label}', 990, 1 FROM reference_sets rs \
                 JOIN reference_domains d ON d.id = rs.domain_id \
                 WHERE d.code = 'PERSONNEL.SKILLS' AND rs.status = 'published' ORDER BY rs.version_no DESC LIMIT 1"
            ),
        )
        .await;
    }
    exec(
        &db,
        &format!(
            "INSERT INTO work_orders (entity_sync_id, code, type_id, status_id, title, row_version, created_at, updated_at) \
             SELECT '{WORK_ORDER}', 'OT-OVR-1', v.id, (SELECT id FROM work_order_statuses WHERE code = 'draft'), \
                    'Soudure', 1, datetime('now'), datetime('now') FROM reference_values v \
               JOIN reference_sets rs ON rs.id = v.set_id JOIN reference_domains d ON d.id = rs.domain_id \
              WHERE d.code = 'WORK.ORDER_TYPES' AND v.code = 'corrective'"
        ),
    )
    .await;
    for sql in [
        "INSERT OR IGNORE INTO org_structure_models (id, entity_sync_id, version_number, status, created_at, updated_at) \
         VALUES (1, 'ovr-model', 1, 'active', datetime('now'), datetime('now'))",
        "INSERT OR IGNORE INTO org_node_types (id, entity_sync_id, structure_model_id, code, label, is_active, \
         created_at, updated_at) VALUES (1, 'ovr-type', 1, 'SITE', 'Site', 1, datetime('now'), datetime('now'))",
        "INSERT OR IGNORE INTO org_nodes (id, entity_sync_id, code, name, node_type_id, status, created_at, updated_at, \
         structure_model_id) VALUES (1, 'ovr-site', 'SITE-O', 'Usine', 1, 'active', datetime('now'), datetime('now'), 1)",
        "INSERT INTO equipment (entity_sync_id, asset_id_code, name, lifecycle_status, installed_at_node_id, created_at, \
         updated_at) VALUES ('ovr-eq', 'CH-01', 'Chaudière', 'active_in_service', 1, datetime('now'), datetime('now'))",
    ] {
        exec(&db, sql).await;
    }
    exec(
        &db,
        &format!(
            "INSERT INTO work_permits (entity_sync_id, code, permit_type_id, asset_id, entity_id, status, row_version) \
             SELECT '{PERMIT}', 'PTW-OVR-1', (SELECT id FROM permit_types WHERE code = 'loto'), eq.id, 1, 'draft', 1 \
               FROM equipment eq WHERE eq.entity_sync_id = 'ovr-eq'"
        ),
    )
    .await;
    db
}

/// The one requirement of the work order, and of the LOTO role, on this device.
async fn require_only(db: &DatabaseConnection, kind: Kind, sync_id: &str) {
    exec(db, "DELETE FROM qualification_requirements").await;
    let required = id(db, kind.table(), sync_id).await;
    let (certification, skill) = match kind {
        Kind::Certification => (required.to_string(), "NULL".to_string()),
        Kind::Skill => ("NULL".to_string(), required.to_string()),
    };
    let wo = id(db, "work_orders", WORK_ORDER).await;
    for (name, target, wo_id, role) in [
        ("wo", "work_order", wo.to_string(), "NULL".to_string()),
        ("role", "loto_role", "NULL".to_string(), format!("'{ROLE}'")),
    ] {
        exec(
            db,
            &format!(
                "INSERT INTO qualification_requirements (entity_sync_id, target_kind, work_order_id, target_code, \
                 certification_type_id, skill_reference_value_id, coverage, is_active, row_version, created_at, updated_at) \
                 VALUES ('ovr-req-{name}', '{target}', {wo_id}, {role}, {certification}, {skill}, 'each', 1, 1, \
                 datetime('now'), datetime('now'))"
            ),
        )
        .await;
    }
}

async fn approval(db: &DatabaseConnection) -> QualificationOverrideInput {
    QualificationOverrideInput {
        reason: "Travail encadré par un titulaire présent sur place".into(),
        approved_by_id: id(db, "user_accounts", SUPERVISOR).await,
    }
}

/// Every override of `from`, received by `to` through the sync codec and its checks.
async fn send_overrides(from: &DatabaseConnection, to: &DatabaseConnection) {
    let entity = "qualification_overrides";
    let layout = crate::sync::row_layout::layout(from, entity).await.expect("layout");
    let ids = from
        .query_all(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT entity_sync_id FROM qualification_overrides ORDER BY id".to_string(),
        ))
        .await
        .expect("overrides");
    assert!(!ids.is_empty(), "nothing to send");
    for row in ids {
        let sync_id: String = row.try_get("", "entity_sync_id").expect("sync id");
        row_codec::clear_ref_cache();
        let sent = row_codec::load_row_payload(from, &layout, &RowLocator::Identity(sync_id.clone()))
            .await
            .expect("payload")
            .expect("override row");
        row_codec::clear_ref_cache();
        let tx = to.begin().await.expect("begin");
        let outcome = row_codec::apply_row(
            &tx,
            &layout,
            &sync_id,
            "upsert",
            &sent.payload_json().expect("payload json"),
        )
        .await
        .expect("apply");
        assert!(matches!(outcome, ApplyOutcome::Applied), "{outcome:?}");
        tx.commit().await.expect("commit");
        row_codec::clear_ref_cache();
    }
}

fn codes(err: AppError) -> Vec<String> {
    match err {
        AppError::OrgValidationFailed(issues) => issues.into_iter().map(|i| i.code).collect(),
        other => panic!("expected coded issues, got {other:?}"),
    }
}

/// The person on the work order, the person in the LOTO role and the login without a personnel
/// record: `(work order, role, login)`, true when let through without a new override.
async fn let_through(db: &DatabaseConnection) -> (bool, bool, bool) {
    let person = id(db, "personnel", PERSON).await;
    let wo = id(db, "work_orders", WORK_ORDER).await;
    let permit = id(db, "work_permits", PERMIT).await;
    let account = id(db, "user_accounts", ACCOUNT).await;
    let on_wo = check_person_for_work_order(db, person, wo).await.expect("check");
    let in_role = check_person_for_permit_role(db, person, permit, ROLE)
        .await
        .expect("role check");
    // The screens and the refusals agree.
    assert_eq!(
        enforce_work_order_assignment(db, person, wo, None).await.is_ok(),
        on_wo.qualified
    );
    assert_eq!(
        enforce_permit_role(db, person, permit, ROLE, None).await.is_ok(),
        in_role.qualified
    );
    assert_eq!(on_wo.override_info.is_some(), on_wo.qualified);
    assert_eq!(in_role.override_info.is_some(), in_role.qualified);
    let login = match enforce_user_on_work_order(db, account, wo).await {
        Ok(()) => true,
        Err(e) => {
            assert_eq!(codes(e), vec!["QUALIFICATION_PERSON_UNKNOWN".to_string()]);
            false
        }
    };
    (on_wo.qualified, in_role.qualified, login)
}

/// The three overrides of the supervisor, recorded on this device.
async fn override_all(db: &DatabaseConnection) {
    let person = id(db, "personnel", PERSON).await;
    let wo = id(db, "work_orders", WORK_ORDER).await;
    let permit = id(db, "work_permits", PERMIT).await;
    let account = id(db, "user_accounts", ACCOUNT).await;
    let approval = approval(db).await;
    enforce_work_order_assignment(db, person, wo, Some(&approval))
        .await
        .expect("override on the work order")
        .expect("recorded");
    enforce_permit_role(db, person, permit, ROLE, Some(&approval))
        .await
        .expect("override in the role")
        .expect("recorded");
    record_account_work_order_override(db, account, wo, &approval)
        .await
        .expect("override of the login");
}

/// Both directions, for certifications and skills: what was approved on one device is approved on
/// the other, whatever its local number there; the one that has the approved one's number is not.
#[tokio::test]
async fn an_override_covers_the_same_qualification_on_another_device_and_never_another_one() {
    for kind in [Kind::Certification, Kind::Skill] {
        let (approved, other) = kind.pair();
        let a = device(false).await;
        let b = device(true).await;
        assert_eq!(
            id(&a, kind.table(), approved).await,
            id(&b, kind.table(), other).await,
            "{kind:?}: the number of the approved one names the other one on the second device"
        );
        assert_ne!(
            id(&a, kind.table(), approved).await,
            id(&b, kind.table(), approved).await
        );

        require_only(&a, kind, approved).await;
        assert_eq!(
            let_through(&a).await,
            (false, false, false),
            "{kind:?}: nothing approved yet"
        );
        override_all(&a).await;
        assert_eq!(let_through(&a).await, (true, true, true), "{kind:?}: approved here");
        send_overrides(&a, &b).await;

        require_only(&b, kind, approved).await;
        assert_eq!(
            let_through(&b).await,
            (true, true, true),
            "{kind:?}: approved there too"
        );
        require_only(&b, kind, other).await;
        assert_eq!(
            let_through(&b).await,
            (false, false, false),
            "{kind:?}: nobody approved this one"
        );
    }
}

/// An override recorded before this version names its gaps by local numbers, and nothing says
/// which device numbered them: it covers nothing, here or elsewhere, and a new one is recorded.
#[tokio::test]
async fn an_override_in_the_old_form_covers_nothing_and_is_recorded_again() {
    for kind in [Kind::Certification, Kind::Skill] {
        let (approved, _) = kind.pair();
        let db = device(false).await;
        require_only(&db, kind, approved).await;
        override_all(&db).await;
        let number = id(&db, kind.table(), approved).await;
        let old_key = match kind {
            Kind::Certification => format!("cert:{number}"),
            Kind::Skill => format!("skill:{number}"),
        };
        exec(
            &db,
            &format!(
                "UPDATE qualification_overrides SET gaps_json = json_set(gaps_json, '$[0].requirement_key', '{old_key}')"
            ),
        )
        .await;
        assert_eq!(
            text(
                &db,
                "SELECT group_concat(DISTINCT json_extract(gaps_json, '$[0].requirement_key')) FROM qualification_overrides"
            )
            .await,
            old_key
        );
        assert_eq!(let_through(&db).await, (false, false, false), "{kind:?}: old form");

        override_all(&db).await;
        assert_eq!(let_through(&db).await, (true, true, true), "{kind:?}: recorded again");

        // A device not upgraded sends one more in the old form: the one that counts is still shown.
        exec(
            &db,
            &format!(
                "UPDATE qualification_overrides SET approved_at = '2099-01-01T00:00:00Z' \
                 WHERE json_extract(gaps_json, '$[0].requirement_key') = '{old_key}'"
            ),
        )
        .await;
        let person = id(&db, "personnel", PERSON).await;
        let wo = id(&db, "work_orders", WORK_ORDER).await;
        let shown = check_person_for_work_order(&db, person, wo)
            .await
            .expect("check")
            .override_info
            .expect("override shown");
        assert!(shown.approved_at.as_str() < "2099", "{kind:?}: {shown:?}");
    }
}

/// The level the job asks of the skill now, on the work order and in the LOTO role.
async fn require_level(db: &DatabaseConnection, level: Option<i64>) {
    let level = level.map_or("NULL".to_string(), |l| l.to_string());
    exec(
        db,
        &format!("UPDATE qualification_requirements SET min_proficiency_level = {level}"),
    )
    .await;
}

/// The supervisor accepted a known gap, not a larger one (CMMS Advisor decision of 2026-12-23): an
/// override counts up to the level that was asked when it was given.
#[tokio::test]
async fn an_override_covers_a_skill_up_to_the_level_it_was_given_for() {
    let all = |yes: bool| (yes, yes, yes);
    let (skill, _) = Kind::Skill.pair();
    let db = device(false).await;
    require_only(&db, Kind::Skill, skill).await;
    require_level(&db, Some(3)).await;
    assert_eq!(let_through(&db).await, all(false), "nothing approved yet");
    override_all(&db).await;
    for (level, counts) in [
        (Some(3), true),
        (Some(2), true),
        (None, true),
        (Some(4), false),
        (Some(5), false),
    ] {
        require_level(&db, level).await;
        assert_eq!(let_through(&db).await, all(counts), "given for 3, now {level:?}");
    }

    // Recorded again for level 5: the highest level given counts.
    override_all(&db).await;
    for level in [Some(5), Some(4), Some(3)] {
        require_level(&db, level).await;
        assert_eq!(let_through(&db).await, all(true), "given for 3 and 5, now {level:?}");
    }

    // The supervisor shown is one whose override counts at this level, not the latest one.
    exec(
        &db,
        "UPDATE qualification_overrides SET approved_at = '2099-01-01T00:00:00Z' \
         WHERE json_extract(gaps_json, '$[0].required_level') = 3",
    )
    .await;
    let person = id(&db, "personnel", PERSON).await;
    let wo = id(&db, "work_orders", WORK_ORDER).await;
    for (level, latest_counts) in [(3, true), (5, false)] {
        require_level(&db, Some(level)).await;
        let shown = check_person_for_work_order(&db, person, wo)
            .await
            .expect("check")
            .override_info
            .expect("override shown");
        assert_eq!(
            shown.approved_at.starts_with("2099"),
            latest_counts,
            "level {level}: {shown:?}"
        );
    }
}

/// Given when the job asked for the skill at no particular level: a level asked since is not covered.
#[tokio::test]
async fn an_override_given_without_a_level_does_not_cover_a_level_asked_since() {
    let (skill, _) = Kind::Skill.pair();
    let db = device(false).await;
    require_only(&db, Kind::Skill, skill).await;
    override_all(&db).await;
    assert_eq!(let_through(&db).await, (true, true, true), "no level asked");
    require_level(&db, Some(1)).await;
    assert_eq!(let_through(&db).await, (false, false, false), "level 1 asked since");
    override_all(&db).await;
    assert_eq!(let_through(&db).await, (true, true, true), "recorded again");
}
