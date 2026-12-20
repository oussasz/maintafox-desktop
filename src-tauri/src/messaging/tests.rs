//! Internal messaging: who sees what, unread counts, folders, groups and teams, recipients,
//! categories, retention and the arrival re-check.

use chrono::{Duration, Utc};
use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement};

use super::groups::{self, GroupMemberInput, SaveGroupInput};
use super::queries::{self, Folder, NewMessageInput, NewThreadInput, RecipientInput};
use super::*;
use crate::auth::scope::{access_map_now, AccessMap};
use crate::errors::AppError;
use crate::settings::site::InboundVerdict;

async fn exec(db: &DatabaseConnection, sql: &str, values: Vec<sea_orm::Value>) {
    db.execute(Statement::from_sql_and_values(DbBackend::Sqlite, sql, values))
        .await
        .unwrap_or_else(|e| panic!("{sql}: {e}"));
}

async fn scalar(db: &DatabaseConnection, sql: &str, values: Vec<sea_orm::Value>) -> i64 {
    db.query_one(Statement::from_sql_and_values(DbBackend::Sqlite, sql, values))
        .await
        .expect("query")
        .expect("row")
        .try_get_by_index::<i64>(0)
        .expect("i64")
}

async fn scalar_text(db: &DatabaseConnection, sql: &str, id: i64) -> String {
    db.query_one(Statement::from_sql_and_values(DbBackend::Sqlite, sql, [id.into()]))
        .await
        .expect("query")
        .expect("row")
        .try_get_by_index::<String>(0)
        .expect("text")
}

/// A login; `role` is a seeded role held plant-wide (none: no right at all).
async fn user(db: &DatabaseConnection, username: &str, role: Option<&str>) -> i64 {
    exec(
        db,
        "INSERT INTO user_accounts (entity_sync_id, username, display_name, identity_mode, is_active, is_admin, \
             force_password_change, created_at, updated_at) \
         VALUES (?, ?, ?, 'local', 1, 0, 0, strftime('%Y-%m-%dT%H:%M:%SZ','now'), strftime('%Y-%m-%dT%H:%M:%SZ','now'))",
        vec![format!("msg-user-{username}").into(), username.into(), username.into()],
    )
    .await;
    let id = scalar(
        db,
        "SELECT id FROM user_accounts WHERE username = ?",
        vec![username.into()],
    )
    .await;
    if let Some(role) = role {
        exec(
            db,
            "INSERT INTO user_scope_assignments (entity_sync_id, user_id, role_id, scope_type, scope_reference, \
                 valid_from, valid_to, assigned_by_id, notes, created_at, updated_at) \
             SELECT ?, ?, id, 'tenant', NULL, NULL, NULL, NULL, NULL, strftime('%Y-%m-%dT%H:%M:%SZ','now'), \
                    strftime('%Y-%m-%dT%H:%M:%SZ','now') FROM roles WHERE name = ?",
            vec![format!("msg-usa-{username}").into(), id.into(), role.into()],
        )
        .await;
    }
    id
}

async fn map(db: &DatabaseConnection, user_id: i64) -> AccessMap {
    access_map_now(db, i32::try_from(user_id).expect("id"))
        .await
        .expect("map")
}

fn to_user(id: i64) -> RecipientInput {
    RecipientInput {
        kind: PARTICIPANT_USER.into(),
        id,
    }
}

fn new_thread(subject: &str, recipients: Vec<RecipientInput>) -> NewThreadInput {
    NewThreadInput {
        subject: subject.into(),
        category_code: None,
        is_important: false,
        recipients,
        body: "Le roulement de la pompe P-101 chauffe, à vérifier avant la relève.".into(),
        links: vec![],
    }
}

fn code_of(err: AppError) -> String {
    match err {
        AppError::ValidationFailed(lines) => lines.join(" | "),
        other => format!("{other:?}"),
    }
}

/// Three operators (Amina writes, Karim receives, Sara is outside) and Nadia, who holds no right.
struct People {
    amina: i64,
    karim: i64,
    sara: i64,
    nadia: i64,
}

async fn setup() -> (DatabaseConnection, People) {
    let db = crate::db::test_db::seeded().await;
    let people = People {
        amina: user(&db, "amina", Some("Operator")).await,
        karim: user(&db, "karim", Some("Operator")).await,
        sara: user(&db, "sara", Some("Operator")).await,
        nadia: user(&db, "nadia", None).await,
    };
    (db, people)
}

#[tokio::test]
async fn operators_hold_msg_use_and_starter_categories_are_seeded() {
    let (db, p) = setup().await;
    assert!(access::may_use(&db, p.amina).await.unwrap());
    assert!(!access::may_use(&db, p.nadia).await.unwrap());
    for (code, _, _) in STARTER_CATEGORIES {
        assert_eq!(checked_category(&db, Some(code)).await.unwrap().as_deref(), Some(*code));
    }
    let err = checked_category(&db, Some("nope")).await.unwrap_err();
    assert!(code_of(err).contains(ERR_CATEGORY_NOT_IN_LIST));
    assert_eq!(
        retention::retention_years(&db).await.unwrap(),
        DEFAULT_RETENTION_YEARS,
        "migration 303 seeds the 3-year period"
    );
}

#[tokio::test]
async fn only_participants_see_a_conversation() {
    let (db, p) = setup().await;
    let m = map(&db, p.amina).await;
    let sent = queries::create_thread(&db, &m, p.amina, &new_thread("Pompe P-101", vec![to_user(p.karim)]))
        .await
        .expect("sent");

    let karim_inbox = queries::list_threads(&db, p.karim, Folder::Inbox, None, 50)
        .await
        .unwrap();
    assert_eq!(karim_inbox.len(), 1);
    assert_eq!(karim_inbox[0].unread_count, 1);
    assert_eq!(queries::unread_count(&db, p.karim).await.unwrap(), 1);

    let amina_sent = queries::list_threads(&db, p.amina, Folder::Sent, None, 50)
        .await
        .unwrap();
    assert_eq!(amina_sent.len(), 1);
    assert_eq!(amina_sent[0].unread_count, 0, "the author has read their own message");

    assert!(queries::list_threads(&db, p.sara, Folder::Inbox, None, 50)
        .await
        .unwrap()
        .is_empty());
    let err = queries::get_thread(&db, &map(&db, p.sara).await, p.sara, sent.thread_id)
        .await
        .unwrap_err();
    assert!(code_of(err).contains(ERR_THREAD_NOT_FOUND));
    let err = queries::send_message(
        &db,
        &map(&db, p.sara).await,
        p.sara,
        &NewMessageInput {
            thread_id: sent.thread_id,
            body: "intrusion".into(),
            reply_to_message_id: None,
            links: vec![],
        },
    )
    .await
    .unwrap_err();
    assert!(code_of(err).contains(ERR_THREAD_NOT_FOUND));
}

#[tokio::test]
async fn reading_clears_unread_and_an_answer_brings_an_archived_thread_back() {
    let (db, p) = setup().await;
    let sent = queries::create_thread(
        &db,
        &map(&db, p.amina).await,
        p.amina,
        &new_thread("Relève", vec![to_user(p.karim)]),
    )
    .await
    .unwrap();
    let detail = queries::get_thread(&db, &map(&db, p.karim).await, p.karim, sent.thread_id)
        .await
        .unwrap();
    assert_eq!(detail.first_unread_message_id, Some(sent.message_id));
    queries::mark_thread(&db, p.karim, sent.thread_id, MARK_READ)
        .await
        .unwrap();
    assert_eq!(queries::unread_count(&db, p.karim).await.unwrap(), 0);

    queries::mark_thread(&db, p.karim, sent.thread_id, MARK_ARCHIVE)
        .await
        .unwrap();
    assert!(queries::list_threads(&db, p.karim, Folder::Inbox, None, 50)
        .await
        .unwrap()
        .is_empty());
    assert_eq!(
        queries::list_threads(&db, p.karim, Folder::Archived, None, 50)
            .await
            .unwrap()
            .len(),
        1
    );

    // Amina answers: the conversation returns to Karim's inbox, unread.
    queries::send_message(
        &db,
        &map(&db, p.amina).await,
        p.amina,
        &NewMessageInput {
            thread_id: sent.thread_id,
            body: "Roulement changé.".into(),
            reply_to_message_id: Some(sent.message_id),
            links: vec![],
        },
    )
    .await
    .unwrap();
    let inbox = queries::list_threads(&db, p.karim, Folder::Inbox, None, 50)
        .await
        .unwrap();
    assert_eq!(inbox.len(), 1);
    assert_eq!(inbox[0].unread_count, 1);

    // A muted conversation is not counted in the badge.
    queries::mark_thread(&db, p.karim, sent.thread_id, MARK_MUTE)
        .await
        .unwrap();
    assert_eq!(queries::unread_count(&db, p.karim).await.unwrap(), 0);

    let err = queries::mark_thread(&db, p.karim, sent.thread_id, "explode")
        .await
        .unwrap_err();
    assert!(code_of(err).contains(ERR_MARK_UNKNOWN));
}

#[tokio::test]
async fn recipients_must_hold_msg_use_and_texts_are_checked() {
    let (db, p) = setup().await;
    let m = map(&db, p.amina).await;
    let err = queries::create_thread(&db, &m, p.amina, &new_thread("x", vec![to_user(p.nadia)]))
        .await
        .unwrap_err();
    assert!(code_of(err).contains(ERR_RECIPIENT_NOT_ALLOWED));
    let err = queries::create_thread(&db, &m, p.amina, &new_thread("x", vec![]))
        .await
        .unwrap_err();
    assert!(code_of(err).contains(ERR_NO_RECIPIENT));
    let err = queries::create_thread(&db, &m, p.amina, &new_thread("  ", vec![to_user(p.karim)]))
        .await
        .unwrap_err();
    assert!(code_of(err).contains(ERR_SUBJECT_REQUIRED));
    let mut long = new_thread("x", vec![to_user(p.karim)]);
    long.body = "a".repeat(MAX_BODY_CHARS + 1);
    let err = queries::create_thread(&db, &m, p.amina, &long).await.unwrap_err();
    assert!(code_of(err).contains(ERR_BODY_TOO_LONG));
    let mut linked = new_thread("x", vec![to_user(p.karim)]);
    linked.links = vec![links::LinkInput {
        record_kind: "invoices".into(),
        record_id: 1,
    }];
    let err = queries::create_thread(&db, &m, p.amina, &linked).await.unwrap_err();
    assert!(code_of(err).contains(ERR_LINK_KIND_UNKNOWN));

    let found = queries::search_recipients(&db, p.amina, "", 50).await.unwrap();
    assert!(found.iter().any(|r| r.kind == PARTICIPANT_USER && r.id == p.karim));
    assert!(
        !found.iter().any(|r| r.kind == PARTICIPANT_USER && r.id == p.nadia),
        "no right, not offered"
    );
    assert!(
        !found.iter().any(|r| r.kind == PARTICIPANT_USER && r.id == p.amina),
        "not oneself"
    );
}

#[tokio::test]
async fn group_and_team_members_see_their_conversations_while_they_belong() {
    let (db, p) = setup().await;
    let admin = scalar(&db, "SELECT id FROM user_accounts WHERE username = 'admin'", vec![]).await;
    let group_id = groups::save_group(
        &db,
        admin,
        &SaveGroupInput {
            id: None,
            expected_row_version: None,
            name: "Équipe de quart A".into(),
            description: "Relève de nuit".into(),
            members: vec![GroupMemberInput {
                kind: MEMBER_USER.into(),
                id: p.sara,
            }],
        },
    )
    .await
    .unwrap();
    let err = groups::save_group(
        &db,
        admin,
        &SaveGroupInput {
            id: None,
            expected_row_version: None,
            name: "équipe de quart a".into(),
            description: String::new(),
            members: vec![],
        },
    )
    .await
    .unwrap_err();
    assert!(code_of(err).contains(ERR_GROUP_NAME_TAKEN));

    // Karim's team.
    exec(
        &db,
        "INSERT INTO teams (entity_sync_id, code, name, team_type, status, created_at, updated_at) \
         VALUES ('msg-team-1', 'MEC', 'Mécanique', 'maintenance', 'active', datetime('now'), datetime('now'))",
        vec![],
    )
    .await;
    let team = scalar(&db, "SELECT id FROM teams WHERE code = 'MEC'", vec![]).await;
    exec(
        &db,
        "INSERT INTO personnel (employee_code, full_name, availability_status) VALUES ('K-1', 'Karim', 'available')",
        vec![],
    )
    .await;
    let personnel = scalar(&db, "SELECT id FROM personnel WHERE employee_code = 'K-1'", vec![]).await;
    exec(
        &db,
        "UPDATE user_accounts SET personnel_id = ? WHERE id = ?",
        vec![personnel.into(), p.karim.into()],
    )
    .await;
    exec(
        &db,
        "INSERT INTO personnel_team_assignments (personnel_id, team_id, role_code, allocation_percent, is_lead, \
             valid_from, valid_to, created_at, updated_at) VALUES (?, ?, 'member', 100, 0, NULL, NULL, datetime('now'), datetime('now'))",
        vec![personnel.into(), team.into()],
    )
    .await;

    let sent = queries::create_thread(
        &db,
        &map(&db, p.amina).await,
        p.amina,
        &new_thread(
            "Arrêt ligne 2",
            vec![
                RecipientInput {
                    kind: PARTICIPANT_GROUP.into(),
                    id: group_id,
                },
                RecipientInput {
                    kind: PARTICIPANT_TEAM.into(),
                    id: team,
                },
            ],
        ),
    )
    .await
    .unwrap();
    assert!(
        access::takes_part(&db, p.sara, sent.thread_id).await.unwrap(),
        "group member"
    );
    assert!(
        access::takes_part(&db, p.karim, sent.thread_id).await.unwrap(),
        "team member"
    );
    assert!(!access::takes_part(&db, p.nadia, sent.thread_id).await.unwrap());

    // Sara leaves the group: the conversation is no longer hers.
    let rv = groups::list_groups(&db).await.unwrap()[0].row_version;
    groups::save_group(
        &db,
        admin,
        &SaveGroupInput {
            id: Some(group_id),
            expected_row_version: Some(rv),
            name: "Équipe de quart A".into(),
            description: "Relève de nuit".into(),
            members: vec![],
        },
    )
    .await
    .unwrap();
    assert!(!access::takes_part(&db, p.sara, sent.thread_id).await.unwrap());
    // A stale version is refused.
    let err = groups::set_group_active(&db, admin, group_id, rv, false)
        .await
        .unwrap_err();
    assert!(code_of(err).contains(ERR_GROUP_STALE));
}

async fn age_thread(db: &DatabaseConnection, thread_id: i64, days: i64) {
    let at = (Utc::now() - Duration::days(days))
        .format("%Y-%m-%dT%H:%M:%SZ")
        .to_string();
    exec(
        db,
        "UPDATE msg_messages SET sent_at = ? WHERE thread_id = ?",
        vec![at.clone().into(), thread_id.into()],
    )
    .await;
    exec(
        db,
        "UPDATE msg_threads SET created_at = ? WHERE id = ?",
        vec![at.into(), thread_id.into()],
    )
    .await;
}

#[tokio::test]
async fn retention_removes_whole_old_conversations_once_a_day() {
    let (db, p) = setup().await;
    let m = map(&db, p.amina).await;
    let old = queries::create_thread(&db, &m, p.amina, &new_thread("Ancien", vec![to_user(p.karim)]))
        .await
        .unwrap();
    let recent = queries::create_thread(&db, &m, p.amina, &new_thread("Récent", vec![to_user(p.karim)]))
        .await
        .unwrap();
    queries::mark_thread(&db, p.karim, old.thread_id, MARK_STAR)
        .await
        .unwrap();
    age_thread(&db, old.thread_id, 4 * 366).await;

    let preview = retention::preview(&db, 3, Utc::now()).await.unwrap();
    assert_eq!(preview.conversations_removed, 1);
    assert_eq!(preview.messages_removed, 1);
    assert!(code_of(retention::preview(&db, 0, Utc::now()).await.unwrap_err()).contains(ERR_RETENTION_OUT_OF_RANGE));
    assert!(code_of(retention::set_years(&db, p.amina, 11).await.unwrap_err()).contains(ERR_RETENTION_OUT_OF_RANGE));

    // An answer in the recent conversation to a message of the old one (a stray reference) does
    // not stop the purge.
    let old_message = scalar(
        &db,
        "SELECT id FROM msg_messages WHERE thread_id = ?",
        vec![old.thread_id.into()],
    )
    .await;
    exec(
        &db,
        "UPDATE msg_messages SET reply_to_message_id = ? WHERE thread_id = ?",
        vec![old_message.into(), recent.thread_id.into()],
    )
    .await;
    // Only the purge's own audit event travels; no removed row is captured.
    let journal_before = scalar(
        &db,
        "SELECT COUNT(*) FROM sync_capture_journal WHERE entity_type <> 'audit_events'",
        vec![],
    )
    .await;
    let outbox_before = scalar(&db, "SELECT COUNT(*) FROM sync_outbox", vec![]).await;
    let report = retention::purge_if_due(&db, None, Utc::now())
        .await
        .unwrap()
        .expect("due");
    assert_eq!(report.conversations_removed, 1);
    assert_eq!(report.messages_removed, 1);
    for table in [
        "msg_threads",
        "msg_messages",
        "msg_thread_participants",
        "msg_user_marks",
    ] {
        let left = scalar(
            &db,
            &format!(
                "SELECT COUNT(*) FROM {table} WHERE {} = ?",
                if table == "msg_threads" { "id" } else { "thread_id" }
            ),
            vec![old.thread_id.into()],
        )
        .await;
        assert_eq!(left, 0, "{table} of the old conversation removed");
    }
    assert!(
        access::takes_part(&db, p.karim, recent.thread_id).await.unwrap(),
        "recent kept"
    );
    assert_eq!(
        scalar(&db, "SELECT COUNT(*) FROM sync_outbox", vec![]).await,
        outbox_before,
        "the purge is local: nothing sent"
    );
    assert_eq!(
        scalar(
            &db,
            "SELECT COUNT(*) FROM sync_capture_journal WHERE entity_type <> 'audit_events'",
            vec![],
        )
        .await,
        journal_before,
        "the purge is local: nothing captured"
    );
    assert_eq!(
        scalar(
            &db,
            "SELECT COUNT(*) FROM msg_messages WHERE thread_id = ? AND reply_to_message_id IS NULL",
            vec![recent.thread_id.into()]
        )
        .await,
        1,
        "the stray reference is cut"
    );
    assert_eq!(
        scalar(
            &db,
            "SELECT COUNT(*) FROM audit_events WHERE action_code = 'msg.retention.purged'",
            vec![]
        )
        .await,
        1
    );
    // Not again within the day.
    assert!(retention::purge_if_due(&db, None, Utc::now() + Duration::hours(2))
        .await
        .unwrap()
        .is_none());

    // A longer period keeps more; the change is audited.
    let setting = retention::set_years(&db, p.amina, 10).await.unwrap();
    assert_eq!(setting.retention_years, 10);
    assert_eq!(
        scalar(&db, "SELECT updated_by_id FROM msg_settings WHERE id = 1", vec![]).await,
        p.amina,
        "the period names who set it (the signer)"
    );
    assert_eq!(
        scalar(
            &db,
            "SELECT COUNT(*) FROM audit_events WHERE action_code = 'msg.retention.changed'",
            vec![]
        )
        .await,
        1
    );
}

fn payload(pairs: &[(&str, &str)]) -> serde_json::Map<String, serde_json::Value> {
    pairs
        .iter()
        .map(|(k, v)| ((*k).to_string(), serde_json::Value::String((*v).to_string())))
        .collect()
}

#[tokio::test]
async fn a_received_row_needs_an_author_who_holds_the_right_here() {
    let (db, p) = setup().await;
    let now = Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();
    let thread = |author: &str| payload(&[("created_by_sync_id", author), ("created_at", &now), ("subject", "x")]);

    // An operator: accepted.
    let verdict = sync_check::inbound_check(&db, "msg_threads", "t-1", &thread("msg-user-amina"))
        .await
        .unwrap();
    assert!(verdict.is_none(), "{verdict:?}");
    // Someone who never held msg.use: refused.
    match sync_check::inbound_check(&db, "msg_threads", "t-2", &thread("msg-user-nadia"))
        .await
        .unwrap()
    {
        Some(InboundVerdict::Conflict { code, .. }) => assert_eq!(code, sync_check::MSG_AUTHOR_NOT_ALLOWED),
        other => panic!("expected a conflict, got {other:?}"),
    }
    // An author not applied here yet: waits.
    assert!(matches!(
        sync_check::inbound_check(&db, "msg_threads", "t-3", &thread("unknown-user"))
            .await
            .unwrap(),
        Some(InboundVerdict::Defer(_))
    ));
    // A group made by an operator (no msg.manage): refused.
    let group = payload(&[
        ("created_by_sync_id", "msg-user-amina"),
        ("created_at", &now),
        ("name", "G"),
    ]);
    assert!(matches!(
        sync_check::inbound_check(&db, "msg_groups", "g-1", &group)
            .await
            .unwrap(),
        Some(InboundVerdict::Conflict { .. })
    ));
    // A message must come from someone in the conversation: Karim is, Sara is not (she waits for
    // the next complete pull, her team or group rows may still be on their way).
    let sent = queries::create_thread(
        &db,
        &map(&db, p.amina).await,
        p.amina,
        &new_thread("x", vec![to_user(p.karim)]),
    )
    .await
    .unwrap();
    let thread_sync = scalar_text(
        &db,
        "SELECT entity_sync_id FROM msg_threads WHERE id = ?",
        sent.thread_id,
    )
    .await;
    let message = |author: &str| {
        payload(&[
            ("author_sync_id", author),
            ("thread_sync_id", thread_sync.as_str()),
            ("sent_at", now.as_str()),
            ("body", "ok"),
        ])
    };
    assert!(
        sync_check::inbound_check(&db, "msg_messages", "m-k", &message("msg-user-karim"))
            .await
            .unwrap()
            .is_none()
    );
    assert!(matches!(
        sync_check::inbound_check(&db, "msg_messages", "m-s", &message("msg-user-sara"))
            .await
            .unwrap(),
        Some(InboundVerdict::Defer(_))
    ));
    // The creator adds participants before their own row is here.
    let added = payload(&[
        ("added_by_sync_id", "msg-user-amina"),
        ("thread_sync_id", thread_sync.as_str()),
        ("created_at", now.as_str()),
    ]);
    assert!(
        sync_check::inbound_check(&db, "msg_thread_participants", "tp-x", &added)
            .await
            .unwrap()
            .is_none()
    );

    // Marks are not judged.
    assert!(sync_check::inbound_check(&db, "msg_user_marks", "m-1", &payload(&[]))
        .await
        .unwrap()
        .is_none());
}

fn conflict_code(verdict: Option<InboundVerdict>) -> &'static str {
    match verdict {
        Some(InboundVerdict::Conflict { code, .. }) => code,
        other => panic!("expected a conflict, got {other:?}"),
    }
}

#[tokio::test]
async fn received_links_settings_answers_and_times_are_checked() {
    let (db, p) = setup().await;
    let now = Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();
    let sent = queries::create_thread(
        &db,
        &map(&db, p.amina).await,
        p.amina,
        &new_thread("x", vec![to_user(p.karim)]),
    )
    .await
    .unwrap();
    let thread_sync = scalar_text(
        &db,
        "SELECT entity_sync_id FROM msg_threads WHERE id = ?",
        sent.thread_id,
    )
    .await;
    let message_sync = scalar_text(
        &db,
        "SELECT entity_sync_id FROM msg_messages WHERE id = ?",
        sent.message_id,
    )
    .await;

    // A link is written by its message's author: Amina wrote it, Karim did not.
    let link = |author: &str| {
        payload(&[
            ("author_sync_id", author),
            ("message_sync_id", message_sync.as_str()),
            ("created_at", now.as_str()),
            ("record_kind", "work_orders"),
        ])
    };
    assert!(
        sync_check::inbound_check(&db, "msg_message_links", "l-a", &link("msg-user-amina"))
            .await
            .unwrap()
            .is_none()
    );
    assert_eq!(
        conflict_code(
            sync_check::inbound_check(&db, "msg_message_links", "l-k", &link("msg-user-karim"))
                .await
                .unwrap()
        ),
        sync_check::MSG_LINK_NOT_AUTHOR
    );

    // The retention period is set by a holder of msg.manage only.
    let admin = scalar(&db, "SELECT id FROM user_accounts WHERE username = 'admin'", vec![]).await;
    let admin_sync = scalar_text(&db, "SELECT entity_sync_id FROM user_accounts WHERE id = ?", admin).await;
    let settings = |author: &str| {
        payload(&[
            ("updated_by_sync_id", author),
            ("updated_at", now.as_str()),
            ("retention_years", "1"),
        ])
    };
    let settings_sync = crate::sync::identity::seeded_entity_sync_id("msg_settings", retention::SETTINGS_KEY);
    assert_eq!(
        conflict_code(
            sync_check::inbound_check(&db, "msg_settings", &settings_sync, &settings("msg-user-amina"))
                .await
                .unwrap()
        ),
        sync_check::MSG_AUTHOR_NOT_ALLOWED
    );
    assert!(
        sync_check::inbound_check(&db, "msg_settings", &settings_sync, &settings(&admin_sync))
            .await
            .unwrap()
            .is_none()
    );

    // An answer stays in its conversation.
    let other = queries::create_thread(
        &db,
        &map(&db, p.amina).await,
        p.amina,
        &new_thread("y", vec![to_user(p.karim)]),
    )
    .await
    .unwrap();
    let other_message = scalar_text(
        &db,
        "SELECT entity_sync_id FROM msg_messages WHERE id = ?",
        other.message_id,
    )
    .await;
    let answer = |reply_to: &str, at: &str| {
        payload(&[
            ("author_sync_id", "msg-user-karim"),
            ("thread_sync_id", thread_sync.as_str()),
            ("reply_to_message_sync_id", reply_to),
            ("sent_at", at),
            ("body", "ok"),
        ])
    };
    assert!(
        sync_check::inbound_check(&db, "msg_messages", "m-1", &answer(&message_sync, &now))
            .await
            .unwrap()
            .is_none()
    );
    assert_eq!(
        conflict_code(
            sync_check::inbound_check(&db, "msg_messages", "m-2", &answer(&other_message, &now))
                .await
                .unwrap()
        ),
        sync_check::MSG_REPLY_OUTSIDE
    );
    // A message dated in the future would never expire: refused.
    let later = (Utc::now() + Duration::days(400))
        .format("%Y-%m-%dT%H:%M:%SZ")
        .to_string();
    assert_eq!(
        conflict_code(
            sync_check::inbound_check(&db, "msg_messages", "m-3", &answer(&message_sync, &later))
                .await
                .unwrap()
        ),
        sync_check::MSG_TIME_IN_FUTURE
    );
}

#[tokio::test]
async fn message_files_stay_in_their_folder_and_nothing_is_deleted_by_sync() {
    let (db, p) = setup().await;
    let sent = queries::create_thread(
        &db,
        &map(&db, p.amina).await,
        p.amina,
        &new_thread("x", vec![to_user(p.karim)]),
    )
    .await
    .unwrap();
    let message_sync = scalar_text(
        &db,
        "SELECT entity_sync_id FROM msg_messages WHERE id = ?",
        sent.message_id,
    )
    .await;
    let file = |path: &str| {
        payload(&[
            ("parent_entity_type", attachments::PARENT_TYPE),
            ("parent_entity_sync_id", message_sync.as_str()),
            ("relative_path", path),
            ("content_sha256", "abc"),
        ])
    };
    let own = format!("msg_attachments/{message_sync}/f-plan.pdf");
    assert!(sync_check::inbound_media_check(&db, "f-1", &file(&own))
        .await
        .unwrap()
        .is_none());
    for bad in [
        "msg_attachments/another-message/f-plan.pdf".to_string(),
        format!("msg_attachments/{message_sync}/../x/f.pdf"),
        format!("wo_attachments/{message_sync}/f.pdf"),
    ] {
        assert_eq!(
            conflict_code(sync_check::inbound_media_check(&db, "f-2", &file(&bad)).await.unwrap()),
            sync_check::MSG_CHANGE_REFUSED,
            "{bad}"
        );
    }
    assert!(attachments::path_belongs_to(&own, &message_sync));
    assert!(!attachments::path_belongs_to(&own, "another-message"));
    // Another record's file never lands in the message folder; its own folder is fine.
    let other = |path: &str| {
        payload(&[
            ("parent_entity_type", "work_orders"),
            ("parent_entity_sync_id", "wo-1"),
            ("relative_path", path),
            ("content_sha256", "abc"),
        ])
    };
    assert_eq!(
        conflict_code(sync_check::inbound_media_check(&db, "f-3", &other(&own)).await.unwrap()),
        sync_check::MSG_CHANGE_REFUSED
    );
    assert!(
        sync_check::inbound_media_check(&db, "f-4", &other("wo_attachments/wo-1/f.pdf"))
            .await
            .unwrap()
            .is_none()
    );

    for entity_type in ["msg_groups", "msg_group_members", "msg_messages", "msg_settings"] {
        assert_eq!(
            conflict_code(sync_check::inbound_delete_check(&db, entity_type, "x").await.unwrap()),
            sync_check::MSG_CHANGE_REFUSED,
            "{entity_type}"
        );
    }
    // Other types are not judged here.
    assert!(sync_check::inbound_delete_check(&db, "work_orders", "x")
        .await
        .unwrap()
        .is_none());
}

// ── After a complete pull (`sync::grant_check::release_after_complete_pull`) ─────────────────────

/// A received row waiting in the inbox, as the transport stores it.
async fn inbox(
    db: &DatabaseConnection,
    entity_type: &str,
    sync_id: &str,
    row: &serde_json::Map<String, serde_json::Value>,
) {
    exec(
        db,
        "INSERT INTO sync_inbox (server_batch_id, checkpoint_token, entity_type, entity_sync_id, operation, \
         row_version, payload_json, payload_hash, apply_status) VALUES (?, 'c1', ?, ?, 'upsert', 1, ?, ?, 'pending')",
        vec![
            format!("b-{sync_id}").into(),
            entity_type.into(),
            sync_id.into(),
            serde_json::Value::Object(row.clone()).to_string().into(),
            format!("h-{sync_id}").into(),
        ],
    )
    .await;
}

async fn inbox_status(db: &DatabaseConnection, sync_id: &str) -> String {
    db.query_one(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "SELECT apply_status FROM sync_inbox WHERE entity_sync_id = ?",
        [sync_id.into()],
    ))
    .await
    .expect("query")
    .expect("inbox row")
    .try_get::<String>("", "apply_status")
    .expect("status")
}

async fn wire(db: &DatabaseConnection, entity_type: &str, sync_id: &str) -> serde_json::Map<String, serde_json::Value> {
    crate::sync::test_support::current_payload(db, entity_type, sync_id, &serde_json::Map::default())
        .await
        .expect("payload")
        .expect("row")
}

/// A role of this test with `permissions`; returns its id.
async fn role(db: &DatabaseConnection, name: &str, permissions: &[&str]) -> i64 {
    exec(
        db,
        "INSERT INTO roles (entity_sync_id, name, role_type, status, is_system, created_at, updated_at, row_version) \
         VALUES (?, ?, 'custom', 'active', 0, strftime('%Y-%m-%dT%H:%M:%SZ','now'), \
                 strftime('%Y-%m-%dT%H:%M:%SZ','now'), 1)",
        vec![format!("{name}-sync").into(), name.into()],
    )
    .await;
    let id = scalar(db, "SELECT id FROM roles WHERE name = ?", vec![name.into()]).await;
    for permission in permissions {
        exec(
            db,
            "INSERT INTO role_permissions (role_id, permission_id, granted_at) \
             SELECT ?, id, strftime('%Y-%m-%dT%H:%M:%SZ','now') FROM permissions WHERE name = ?",
            vec![id.into(), (*permission).into()],
        )
        .await;
    }
    id
}

/// A plant-wide assignment of `role` to `user` by `by`, written here.
async fn assign(db: &DatabaseConnection, sync_id: &str, user: i64, role: i64, by: i64) {
    exec(
        db,
        "INSERT INTO user_scope_assignments (entity_sync_id, user_id, role_id, scope_type, scope_reference, \
             valid_from, valid_to, assigned_by_id, notes, created_at, updated_at) \
         VALUES (?, ?, ?, 'tenant', NULL, NULL, NULL, ?, NULL, strftime('%Y-%m-%dT%H:%M:%SZ','now'), \
                 strftime('%Y-%m-%dT%H:%M:%SZ','now'))",
        vec![sync_id.into(), user.into(), role.into(), by.into()],
    )
    .await;
}

/// A row as another PC sends it: read on the wire, removed here, put in the inbox.
async fn arrives(db: &DatabaseConnection, table: &str, sync_id: &str) -> serde_json::Map<String, serde_json::Value> {
    let row = wire(db, table, sync_id).await;
    exec(
        db,
        &format!("DELETE FROM {table} WHERE entity_sync_id = ?"),
        vec![sync_id.into()],
    )
    .await;
    inbox(db, table, sync_id, &row).await;
    row
}

/// After a complete pull, a participant row can apply only in the second pass (its author's
/// rights are final there); the message of the person it adds, judged before it in that pass,
/// waits for it and is applied, it is not refused. A message whose conversation never arrives does
/// not wait for ever: the last pass refuses it.
#[tokio::test]
async fn after_a_complete_pull_a_message_waits_for_a_participant_row_of_the_second_pass() {
    let (db, p) = setup().await;
    let sent = queries::create_thread(
        &db,
        &map(&db, p.amina).await,
        p.amina,
        &new_thread("x", vec![to_user(p.karim)]),
    )
    .await
    .unwrap();
    // Karim adds Sara, who answers.
    queries::add_participants(&db, p.karim, sent.thread_id, &[to_user(p.sara)])
        .await
        .unwrap();
    let answer = queries::send_message(
        &db,
        &map(&db, p.sara).await,
        p.sara,
        &NewMessageInput {
            thread_id: sent.thread_id,
            body: "Vu, je passe à 14 h.".into(),
            reply_to_message_id: None,
            links: vec![],
        },
    )
    .await
    .unwrap();
    let joined_sync = scalar_text(
        &db,
        "SELECT entity_sync_id FROM msg_thread_participants WHERE thread_id = ? AND user_id = \
           (SELECT id FROM user_accounts WHERE username = 'sara')",
        sent.thread_id,
    )
    .await;
    let answer_sync = scalar_text(
        &db,
        "SELECT entity_sync_id FROM msg_messages WHERE id = ?",
        answer.message_id,
    )
    .await;

    // Since, Karim holds a role without msg.use (when he lost it is not known here), and an
    // assignment giving it back is in the inbox, made by X, whose own right to grant waits for Y,
    // and Y's for X: the rights of Karim may still arrive until the second pass, which refuses
    // that assignment and applies his participant row for review.
    let readers = role(&db, "msg-readers", &[]).await;
    let managers = role(&db, "msg-user-managers", &[crate::rbac::permissions::ADM_USERS]).await;
    exec(
        &db,
        "DELETE FROM user_scope_assignments WHERE entity_sync_id = 'msg-usa-karim'",
        vec![],
    )
    .await;
    assign(&db, "msg-usa-karim-readers", p.karim, readers, p.amina).await;
    let x = user(&db, "msg-x", None).await;
    let y = user(&db, "msg-y", None).await;
    let operator = scalar(&db, "SELECT id FROM roles WHERE name = 'Operator'", vec![]).await;
    assign(&db, "karim-operator-by-x", p.karim, operator, x).await;
    assign(&db, "x-manager-by-y", x, managers, y).await;
    assign(&db, "y-manager-by-x", y, managers, x).await;
    for sync_id in ["karim-operator-by-x", "x-manager-by-y", "y-manager-by-x"] {
        arrives(&db, "user_scope_assignments", sync_id).await;
    }
    exec(
        &db,
        "UPDATE msg_user_marks SET read_up_to_message_id = NULL WHERE read_up_to_message_id = ?",
        vec![answer.message_id.into()],
    )
    .await;
    arrives(&db, "msg_messages", &answer_sync).await;
    arrives(&db, "msg_thread_participants", &joined_sync).await;
    // A message of a conversation that never arrives.
    let mut lost = wire(&db, "msg_messages", &sent_message_sync(&db, sent.message_id).await).await;
    lost.insert("thread_sync_id".into(), "conversation-never-sent".into());
    inbox(&db, "msg_messages", "lost-message", &lost).await;

    // Before the pull is complete, everything waits.
    crate::sync::materialize::materialize_inbox(&db, 200, true)
        .await
        .expect("materialize");
    for sync_id in [
        answer_sync.as_str(),
        joined_sync.as_str(),
        "lost-message",
        "karim-operator-by-x",
    ] {
        assert_eq!(inbox_status(&db, sync_id).await, "deferred", "{sync_id} waits");
    }

    crate::sync::grant_check::release_after_complete_pull(&db)
        .await
        .expect("release");

    assert_eq!(inbox_status(&db, "karim-operator-by-x").await, "conflict");
    assert_eq!(inbox_status(&db, &joined_sync).await, "applied", "applied for review");
    assert_eq!(
        inbox_status(&db, &answer_sync).await,
        "applied",
        "not refused in the second pass"
    );
    assert_eq!(
        scalar(
            &db,
            "SELECT COUNT(*) FROM msg_messages WHERE entity_sync_id = ?",
            vec![answer_sync.as_str().into()]
        )
        .await,
        1
    );
    assert_eq!(inbox_status(&db, "lost-message").await, "conflict");
}

async fn sent_message_sync(db: &DatabaseConnection, message_id: i64) -> String {
    scalar_text(db, "SELECT entity_sync_id FROM msg_messages WHERE id = ?", message_id).await
}

/// A library document row (first version unless `previous` names the version it replaces).
async fn library_document(
    db: &DatabaseConnection,
    sync_id: &str,
    title: &str,
    number: Option<&str>,
    file_name: &str,
    previous: Option<i64>,
) -> i64 {
    exec(
        db,
        "INSERT INTO library_documents (entity_sync_id, category, title, file_name, relative_path, \
             document_number, previous_version_id) VALUES (?, 'sops', ?, ?, ?, ?, ?)",
        vec![
            sync_id.into(),
            title.into(),
            file_name.into(),
            format!("library/{sync_id}/{file_name}").into(),
            number.map(str::to_string).into(),
            previous.into(),
        ],
    )
    .await;
    scalar(
        db,
        "SELECT id FROM library_documents WHERE entity_sync_id = ?",
        vec![sync_id.into()],
    )
    .await
}

#[tokio::test]
async fn a_library_document_is_linked_as_a_card_for_readers_of_the_library_only() {
    use crate::rbac::permissions::{DOC_VIEW, MSG_USE};
    let (db, p) = setup().await;
    let reader = user(&db, "lea", None).await;
    let role_id = role(&db, "Library reader", &[MSG_USE, DOC_VIEW]).await;
    assign(&db, "msg-usa-lea-library", reader, role_id, p.amina).await;

    let first = library_document(
        &db,
        "doc-v1",
        "Consignation du tableau",
        Some("PR-ELEC-012"),
        "pr-v1.pdf",
        None,
    )
    .await;
    let current = library_document(
        &db,
        "doc-v2",
        "Consignation du tableau",
        Some("PR-ELEC-012"),
        "pr-v2.pdf",
        Some(first),
    )
    .await;
    exec(
        &db,
        "UPDATE library_documents SET superseded_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?",
        vec![first.into()],
    )
    .await;
    let unnumbered = library_document(&db, "doc-v3", "Plan de graissage", None, "graissage.pdf", None).await;

    let reader_map = map(&db, reader).await;
    let link = |id: i64| links::LinkInput {
        record_kind: links::LIBRARY_DOCUMENTS.into(),
        record_id: id,
    };

    // Linking: a reader of the library may; someone without the right may not.
    let kept = links::checked_links(&db, &reader_map, &[link(current), link(current)])
        .await
        .unwrap();
    assert_eq!(kept.len(), 1, "a document is linked once");
    let err = links::checked_links(&db, &map(&db, p.nadia).await, &[link(current)])
        .await
        .unwrap_err();
    assert!(code_of(err).contains(ERR_LINK_NOT_ALLOWED));
    let err = links::checked_links(&db, &reader_map, &[link(unnumbered + 1000)])
        .await
        .unwrap_err();
    assert!(code_of(err).contains(ERR_LINK_NOT_FOUND));

    // The card: reference (or file name), title and the category that opens it.
    let card = links::card(&db, &reader_map, links::LIBRARY_DOCUMENTS, Some(current))
        .await
        .unwrap();
    assert!(card.available);
    assert_eq!(card.code.as_deref(), Some("PR-ELEC-012"));
    assert_eq!(card.title.as_deref(), Some("Consignation du tableau"));
    assert_eq!(card.category_code.as_deref(), Some("sops"));
    let plain = links::card(&db, &reader_map, links::LIBRARY_DOCUMENTS, Some(unnumbered))
        .await
        .unwrap();
    assert_eq!(
        plain.code.as_deref(),
        Some("graissage.pdf"),
        "no reference: the file name"
    );
    // An older version a message already pointed to still shows.
    assert!(
        links::card(&db, &reader_map, links::LIBRARY_DOCUMENTS, Some(first))
            .await
            .unwrap()
            .available
    );
    // Someone without the right sees only that a record is attached.
    let hidden = links::card(&db, &map(&db, p.nadia).await, links::LIBRARY_DOCUMENTS, Some(current))
        .await
        .unwrap();
    assert!(!hidden.available);
    assert!(hidden.code.is_none() && hidden.title.is_none() && hidden.category_code.is_none());

    // Search offers current versions only.
    let found = links::search_targets(
        &db,
        &reader_map,
        "consignation",
        Some(&[links::LIBRARY_DOCUMENTS.to_string()]),
        6,
    )
    .await
    .unwrap();
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].record_id, Some(current));
    let by_file = links::search_targets(&db, &reader_map, "graissage.pdf", None, 6)
        .await
        .unwrap();
    assert!(
        by_file.iter().any(|c| c.record_id == Some(unnumbered)),
        "a document is found by its file name too"
    );
    let by_number = links::search_targets(&db, &reader_map, "PR-ELEC", None, 6)
        .await
        .unwrap();
    assert!(by_number
        .iter()
        .any(|c| c.record_kind == links::LIBRARY_DOCUMENTS && c.record_id == Some(current)));
    assert!(
        links::search_targets(&db, &map(&db, p.nadia).await, "consignation", None, 6)
            .await
            .unwrap()
            .is_empty()
    );
}

async fn answer(db: &DatabaseConnection, from: i64, thread_id: i64, body: &str) -> i64 {
    queries::send_message(
        db,
        &map(db, from).await,
        from,
        &NewMessageInput {
            thread_id,
            body: body.into(),
            reply_to_message_id: None,
            links: vec![],
        },
    )
    .await
    .unwrap()
    .message_id
}

#[tokio::test]
async fn a_toast_is_offered_once_for_a_message_of_someone_else_in_a_conversation_not_muted_nor_read() {
    use super::toast::{pending_toasts, MAX_TOASTS_PER_CALL};
    let (db, p) = setup().await;

    // Start of the session: a watermark, nothing to show.
    let start = pending_toasts(&db, p.karim, None).await.unwrap();
    assert!(start.items.is_empty());

    let sent = queries::create_thread(
        &db,
        &map(&db, p.amina).await,
        p.amina,
        &new_thread("Relève", vec![to_user(p.karim)]),
    )
    .await
    .unwrap();
    let batch = pending_toasts(&db, p.karim, Some(start.watermark)).await.unwrap();
    assert_eq!(batch.items.len(), 1);
    assert_eq!(batch.items[0].subject, "Relève");
    assert_eq!(batch.items[0].author_name, "amina");
    assert_eq!(batch.items[0].thread_id, sent.thread_id);
    assert_eq!(batch.watermark, sent.message_id);
    assert!(
        !serde_json::to_string(&batch.items).unwrap().contains("roulement"),
        "the text of the message is never in a toast"
    );

    // Once only; never for the author, nor for someone outside the conversation.
    assert!(pending_toasts(&db, p.karim, Some(batch.watermark))
        .await
        .unwrap()
        .items
        .is_empty());
    for other in [p.amina, p.sara] {
        assert!(pending_toasts(&db, other, Some(start.watermark))
            .await
            .unwrap()
            .items
            .is_empty());
    }

    // A conversation read here, or muted, does not toast.
    let second = answer(&db, p.amina, sent.thread_id, "Roulement changé.").await;
    queries::mark_thread(&db, p.karim, sent.thread_id, MARK_READ)
        .await
        .unwrap();
    assert!(pending_toasts(&db, p.karim, Some(batch.watermark))
        .await
        .unwrap()
        .items
        .is_empty());
    let third = answer(&db, p.amina, sent.thread_id, "Et le joint aussi.").await;
    assert!(third > second);
    assert_eq!(
        pending_toasts(&db, p.karim, Some(batch.watermark))
            .await
            .unwrap()
            .items
            .len(),
        1,
        "only the message written after the reading"
    );
    queries::mark_thread(&db, p.karim, sent.thread_id, MARK_MUTE)
        .await
        .unwrap();
    let muted = pending_toasts(&db, p.karim, Some(batch.watermark)).await.unwrap();
    assert!(muted.items.is_empty());
    assert_eq!(muted.watermark, third, "a muted message still moves the watermark on");

    // A long-delayed history is not toasted.
    queries::mark_thread(&db, p.karim, sent.thread_id, MARK_UNMUTE)
        .await
        .unwrap();
    age_thread(&db, sent.thread_id, 30).await;
    answer(&db, p.amina, sent.thread_id, "Rappel").await;
    age_thread(&db, sent.thread_id, 30).await;
    assert!(pending_toasts(&db, p.karim, Some(batch.watermark))
        .await
        .unwrap()
        .items
        .is_empty());

    // More than one call shows: the watermark stops at the last one shown.
    let flood = queries::create_thread(
        &db,
        &map(&db, p.amina).await,
        p.amina,
        &new_thread("Alarmes", vec![to_user(p.karim)]),
    )
    .await
    .unwrap();
    let before = pending_toasts(&db, p.karim, None).await.unwrap().watermark;
    for i in 0..=MAX_TOASTS_PER_CALL {
        answer(&db, p.amina, flood.thread_id, &format!("Alarme {i}")).await;
    }
    let first = pending_toasts(&db, p.karim, Some(before)).await.unwrap();
    assert_eq!(first.items.len(), MAX_TOASTS_PER_CALL);
    let rest = pending_toasts(&db, p.karim, Some(first.watermark)).await.unwrap();
    assert_eq!(
        rest.items.len(),
        1,
        "the message that did not fit comes with the next call"
    );
    assert!(pending_toasts(&db, p.karim, Some(rest.watermark))
        .await
        .unwrap()
        .items
        .is_empty());
}
