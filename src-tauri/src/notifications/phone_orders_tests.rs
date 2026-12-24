//! The rules of the phone's new-order notification (`notifications::phone_orders`).

use std::sync::{Arc, Mutex};

use sea_orm::DatabaseConnection;

use super::{check, Notice, NoticeTexts, PhoneNotifier, PhoneOrderNotices};
use crate::auth::scope_tests::{assign, exec, role, scalar, tree, user, Tree};
use crate::auth::session_manager::{create_session_record, AuthenticatedUser};
use crate::rbac::permissions::OT_VIEW;
use crate::state::AppState;
use crate::wo::domain::WoCreateInput;
use crate::wo::queries;

const TENANT: &str = "tenant-plant-a";

struct Phone {
    allowed: bool,
    shown: Mutex<Vec<Notice>>,
}

impl Phone {
    fn new(allowed: bool) -> Arc<Self> {
        Arc::new(Self {
            allowed,
            shown: Mutex::new(Vec::new()),
        })
    }

    fn shown(&self) -> Vec<Notice> {
        self.shown.lock().expect("shown").clone()
    }
}

impl PhoneNotifier for Phone {
    fn permitted(&self) -> bool {
        self.allowed
    }

    fn show(&self, notice: &Notice) {
        self.shown.lock().expect("shown").push(notice.clone());
    }
}

struct Fixture {
    state: AppState,
    notices: PhoneOrderNotices,
    t: Tree,
    /// Technician with `ot.view` on site A only; signed in.
    technician: i32,
    other: i32,
}

fn words() -> NoticeTexts {
    NoticeTexts {
        title_one: "Nouvel ordre de travail".into(),
        title_many: "Nouveaux ordres de travail".into(),
        pair: " et ".into(),
        middle: ", ".into(),
        end: " et ".into(),
    }
}

async fn sign_in(state: &AppState, user_id: i32) {
    let mut guard = state.session.write().await;
    let session = guard.create_session(AuthenticatedUser {
        user_id,
        username: "technician".into(),
        display_name: None,
        is_admin: false,
        force_password_change: false,
        tenant_id: TENANT.into(),
        token_tenant_id: TENANT.into(),
    });
    let (id, expires) = (session.session_db_id.clone(), session.expires_at.to_rfc3339());
    drop(guard);
    create_session_record(&state.db, &id, user_id, &expires)
        .await
        .expect("session row");
}

/// A signed-in technician on a joined phone, the app in the background. `downloaded` records the
/// first complete download.
async fn fixture(downloaded: bool) -> Fixture {
    let db = crate::db::test_db::seeded().await;
    let t = tree(&db).await;
    let technician = user(&db, "technician").await;
    let other = user(&db, "other").await;
    let viewer = role(&db, "Phone notice viewer", &[OT_VIEW]).await;
    assign(&db, technician, viewer, "org_node", Some(t.site_a)).await;
    crate::commands::product_license::record_activation_claim_for_tests(&db, TENANT, "fp-a", "token-a")
        .await
        .expect("claim");
    if downloaded {
        download(&db).await;
    }
    let state = AppState::new(db);
    sign_in(&state, technician).await;
    let notices = PhoneOrderNotices::default();
    notices.set_texts(words());
    notices.set_on_screen(false);
    Fixture {
        state,
        notices,
        t,
        technician,
        other,
    }
}

async fn download(db: &DatabaseConnection) {
    crate::sync::plant_join::record_complete_pull(db, TENANT)
        .await
        .expect("complete pull");
}

/// A work order on `node`, given to `assignee`; returns its code.
async fn order(f: &Fixture, node: i64, assignee: i32) -> String {
    let db = &f.state.db;
    let n = scalar(db, "SELECT COUNT(*) FROM work_orders").await;
    exec(
        db,
        &format!(
            "INSERT INTO equipment (entity_sync_id, asset_id_code, name, lifecycle_status, installed_at_node_id,
                created_at, updated_at)
             VALUES ('phone-notice-eq-{n}', 'PHONE-{n}', 'Equipment {n}', 'active_in_service', {node},
                     datetime('now'), datetime('now'))"
        ),
    )
    .await;
    let equipment = scalar(
        db,
        &format!("SELECT id FROM equipment WHERE entity_sync_id = 'phone-notice-eq-{n}'"),
    )
    .await;
    let created = queries::create_work_order(
        db,
        WoCreateInput {
            type_code: "corrective".into(),
            equipment_id: Some(equipment),
            location_id: None,
            source_di_id: None,
            source_inspection_anomaly_id: None,
            source_ram_ishikawa_diagram_id: None,
            source_ishikawa_flow_node_id: None,
            source_rca_cause_text: None,
            entity_id: None,
            planner_id: None,
            urgency_code: Some("normal".into()),
            subtype_code: None,
            title: format!("Secret title {n}"),
            description: Some("phone notice test".into()),
            notes: None,
            planned_start: None,
            planned_end: None,
            shift: None,
            expected_duration_hours: Some(1.0),
            creator_id: i64::from(f.other),
            requires_permit: None,
        },
    )
    .await
    .expect("create WO");
    exec(
        db,
        &format!(
            "UPDATE work_orders SET primary_responsible_id = {assignee} WHERE id = {}",
            created.id
        ),
    )
    .await;
    created.code
}

fn isolated(code: &str) -> String {
    format!("\u{2068}{code}\u{2069}")
}

async fn look(f: &Fixture, phone: &Arc<Phone>) {
    check(&f.state, &f.notices, phone.clone()).await.expect("look");
}

#[tokio::test]
async fn an_order_given_to_the_signed_in_person_is_announced_once_with_its_code_only() {
    let f = fixture(true).await;
    let phone = Phone::new(true);
    look(&f, &phone).await;
    let code = order(&f, f.t.site_a, f.technician).await;

    look(&f, &phone).await;
    look(&f, &phone).await;

    assert_eq!(
        phone.shown(),
        vec![Notice {
            title: "Nouvel ordre de travail".into(),
            body: isolated(&code),
        }]
    );
}

#[tokio::test]
async fn another_persons_order_and_one_outside_the_persons_sites_are_not_announced() {
    let f = fixture(true).await;
    let phone = Phone::new(true);
    look(&f, &phone).await;
    order(&f, f.t.site_a, f.other).await;
    order(&f, f.t.site_b, f.technician).await;

    look(&f, &phone).await;

    assert_eq!(phone.shown(), Vec::new());
}

#[tokio::test]
async fn what_is_there_at_the_first_look_is_not_news() {
    let f = fixture(true).await;
    let phone = Phone::new(true);
    order(&f, f.t.site_a, f.technician).await;

    look(&f, &phone).await;

    assert_eq!(phone.shown(), Vec::new());
}

#[tokio::test]
async fn nothing_is_announced_from_the_first_download() {
    let f = fixture(false).await;
    let phone = Phone::new(true);
    look(&f, &phone).await;
    order(&f, f.t.site_a, f.technician).await;
    look(&f, &phone).await;

    download(&f.state.db).await;
    look(&f, &phone).await;
    assert_eq!(phone.shown(), Vec::new(), "what the download brought is not news");

    let code = order(&f, f.t.site_a, f.technician).await;
    look(&f, &phone).await;
    assert_eq!(phone.shown().len(), 1);
    assert_eq!(phone.shown()[0].body, isolated(&code));
}

#[tokio::test]
async fn nothing_is_announced_when_the_app_is_locked_or_signed_out() {
    let f = fixture(true).await;
    let phone = Phone::new(true);
    look(&f, &phone).await;
    order(&f, f.t.site_a, f.technician).await;

    f.state.session.write().await.lock_session();
    assert!(check(&f.state, &f.notices, phone.clone()).await.is_err());
    f.state.session.write().await.clear_session();
    assert!(check(&f.state, &f.notices, phone.clone()).await.is_err());

    assert_eq!(phone.shown(), Vec::new());
}

#[tokio::test]
async fn nothing_is_announced_on_screen_and_not_later_either() {
    let f = fixture(true).await;
    let phone = Phone::new(true);
    look(&f, &phone).await;
    f.notices.set_on_screen(true);
    order(&f, f.t.site_a, f.technician).await;

    look(&f, &phone).await;
    f.notices.set_on_screen(false);
    look(&f, &phone).await;

    assert_eq!(phone.shown(), Vec::new());
}

#[tokio::test]
async fn nothing_is_announced_when_the_person_said_no() {
    let f = fixture(true).await;
    let refused = Phone::new(false);
    look(&f, &refused).await;
    order(&f, f.t.site_a, f.technician).await;
    look(&f, &refused).await;

    let allowed_later = Phone::new(true);
    look(&f, &allowed_later).await;

    assert_eq!(refused.shown(), Vec::new());
    assert_eq!(allowed_later.shown(), Vec::new());
}

#[tokio::test]
async fn the_words_are_those_of_the_phones_language() {
    let f = fixture(true).await;
    let phone = Phone::new(true);
    look(&f, &phone).await;
    let first = order(&f, f.t.site_a, f.technician).await;
    let second = order(&f, f.t.site_a, f.technician).await;
    f.notices.set_texts(NoticeTexts {
        title_one: "أمر عمل جديد".into(),
        title_many: "أوامر عمل جديدة".into(),
        pair: " و".into(),
        middle: " و".into(),
        end: " و".into(),
    });

    look(&f, &phone).await;

    let shown = phone.shown();
    assert_eq!(shown.len(), 1);
    assert_eq!(shown[0].title, "أوامر عمل جديدة");
    let mut codes: Vec<&str> = shown[0].body.split(" و").collect();
    codes.sort_unstable();
    let mut expected = vec![isolated(&first), isolated(&second)];
    expected.sort();
    assert_eq!(codes, expected);
}
