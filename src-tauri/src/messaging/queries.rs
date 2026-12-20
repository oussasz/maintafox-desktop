//! Conversations: list, read, start, answer, add people, marks, unread count, recipients.
//!
//! Every read starts from [`access::READER_CTE`]: only conversations the reader takes part in.
//! Every write is one transaction; the sync capture triggers queue each row it inserts.

use std::collections::{BTreeMap, BTreeSet};

use sea_orm::{ConnectionTrait, DbBackend, Statement, TransactionTrait};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::access::{self, READER_CTE};
use super::links::{self, LinkInput, RecordCard};
use super::{
    category_label_en_sql, category_label_sql, checked_category, checked_text, now_utc, refuse, ERR_BODY_REQUIRED,
    ERR_BODY_TOO_LONG, ERR_MARK_UNKNOWN, ERR_NO_RECIPIENT, ERR_RECIPIENT_NOT_ALLOWED, ERR_RECIPIENT_UNKNOWN,
    ERR_REPLY_NOT_IN_THREAD, ERR_SUBJECT_REQUIRED, ERR_SUBJECT_TOO_LONG, ERR_TOO_MANY_RECIPIENTS, MARK_ARCHIVE,
    MARK_KINDS, MARK_MUTE, MARK_READ, MARK_STAR, MARK_UNARCHIVE, MARK_UNMUTE, MARK_UNSTAR, MAX_BODY_CHARS,
    MAX_RECIPIENTS, MAX_SUBJECT_CHARS, PARTICIPANT_GROUP, PARTICIPANT_TEAM, PARTICIPANT_USER,
};
use crate::auth::scope::AccessMap;
use crate::errors::AppResult;

// ── DTOs ────────────────────────────────────────────────────────────────────────────────────────

/// Which conversations a list shows.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Folder {
    /// Not archived (an archived conversation comes back when someone else writes in it).
    Inbox,
    Starred,
    Archived,
    /// Conversations the reader wrote in.
    Sent,
}

/// A person, team or group taking part (labels only on screen; the id is for the screens' keys).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Participant {
    pub kind: String,
    pub ref_id: i64,
    pub label: String,
    /// Team code, for a team.
    pub code: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ThreadSummary {
    pub thread_id: i64,
    pub subject: String,
    pub category_code: Option<String>,
    pub category_label: Option<String>,
    /// The category's English label, when the plant gave one.
    pub category_label_en: Option<String>,
    pub is_important: bool,
    pub created_by_name: String,
    pub last_message_at: Option<String>,
    pub last_author_name: Option<String>,
    pub last_author_is_me: bool,
    /// The start of the last message (one line).
    pub snippet: Option<String>,
    pub unread_count: i64,
    pub is_starred: bool,
    pub is_archived: bool,
    pub is_muted: bool,
    pub has_links: bool,
    pub has_attachments: bool,
    pub participants: Vec<Participant>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ReplyRef {
    pub message_id: i64,
    pub author_name: String,
    pub excerpt: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AttachmentView {
    pub attachment_id: i64,
    pub file_name: String,
    pub mime_type: String,
    pub byte_size: i64,
    /// Where the file is kept on each PC (never shown): the screens ask
    /// `get_media_file_states` whether it is here, still coming, or failed.
    pub relative_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MessageView {
    pub message_id: i64,
    pub author_name: String,
    pub is_mine: bool,
    pub body: String,
    pub sent_at: String,
    pub reply_to: Option<ReplyRef>,
    pub links: Vec<RecordCard>,
    pub attachments: Vec<AttachmentView>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ThreadDetail {
    pub thread_id: i64,
    pub subject: String,
    pub category_code: Option<String>,
    pub category_label: Option<String>,
    /// The category's English label, when the plant gave one.
    pub category_label_en: Option<String>,
    pub is_important: bool,
    pub created_by_name: String,
    pub created_at: String,
    pub participants: Vec<Participant>,
    pub messages: Vec<MessageView>,
    /// The first message the reader had not read when the conversation was opened.
    pub first_unread_message_id: Option<i64>,
    pub is_starred: bool,
    pub is_archived: bool,
    pub is_muted: bool,
}

/// A recipient as the screens send it: `kind` is `user`, `team` or `msg_group`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RecipientInput {
    pub kind: String,
    pub id: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RecipientOption {
    pub kind: String,
    pub id: i64,
    pub label: String,
    /// Team code, or the number of people in a team or group today.
    pub detail: Option<String>,
    pub member_count: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct NewThreadInput {
    pub subject: String,
    pub category_code: Option<String>,
    #[serde(default)]
    pub is_important: bool,
    pub recipients: Vec<RecipientInput>,
    pub body: String,
    #[serde(default)]
    pub links: Vec<LinkInput>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct NewMessageInput {
    pub thread_id: i64,
    pub body: String,
    pub reply_to_message_id: Option<i64>,
    #[serde(default)]
    pub links: Vec<LinkInput>,
}

/// Ids of what was written (the screens re-read the conversation).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Sent {
    pub thread_id: i64,
    pub message_id: i64,
}

// ── Reading ─────────────────────────────────────────────────────────────────────────────────────

/// The latest mark of one family for the thread `t.id` (alias `mk` over `msg_user_marks`).
pub(super) fn latest_mark_sql(kinds: (&str, &str), column: &str) -> String {
    format!(
        "(SELECT mk.mark_kind FROM msg_user_marks mk WHERE mk.user_id = (SELECT user_id FROM me) \
           AND mk.thread_id = t.id AND mk.mark_kind IN ('{}', '{}') \
           ORDER BY mk.marked_at DESC, mk.id DESC LIMIT 1) AS {column}",
        kinds.0, kinds.1
    )
}

/// The highest message the reader marked read in `t.id` (local ids: exact on the PC where it was
/// read, which is where a person reads).
pub(super) const READ_UP_TO_SQL: &str = "COALESCE((SELECT MAX(mk.read_up_to_message_id) FROM msg_user_marks mk \
     WHERE mk.user_id = (SELECT user_id FROM me) AND mk.thread_id = t.id AND mk.mark_kind = 'read'), 0)";

fn summary_select() -> String {
    format!(
        "SELECT t.id, t.subject, t.category_code, {label} AS category_label, {label_en} AS category_label_en, t.is_important, t.created_at, \
           COALESCE(cu.display_name, cu.username) AS created_by_name, \
           lm.sent_at AS last_at, lm.body AS last_body, lm.author_id AS last_author_id, \
           COALESCE(lu.display_name, lu.username) AS last_author, \
           {archive}, {star}, {mute}, \
           {archived} AS archived, \
           (SELECT COUNT(*) FROM msg_messages m WHERE m.thread_id = t.id \
              AND m.author_id <> (SELECT user_id FROM me) AND m.id > {read}) AS unread, \
           EXISTS (SELECT 1 FROM msg_message_links l JOIN msg_messages m ON m.id = l.message_id \
                    WHERE m.thread_id = t.id) AS has_links, \
           EXISTS (SELECT 1 FROM media_attachments a JOIN msg_messages m \
                     ON a.parent_entity_type = 'msg_messages' AND a.parent_entity_sync_id = m.entity_sync_id \
                    WHERE m.thread_id = t.id) AS has_attachments, \
           EXISTS (SELECT 1 FROM msg_messages m WHERE m.thread_id = t.id \
                    AND m.author_id = (SELECT user_id FROM me)) AS wrote \
         FROM (SELECT DISTINCT thread_id FROM my_threads) v \
         JOIN msg_threads t ON t.id = v.thread_id \
         LEFT JOIN user_accounts cu ON cu.id = t.created_by_id \
         LEFT JOIN msg_messages lm ON lm.id = (SELECT m.id FROM msg_messages m WHERE m.thread_id = t.id \
                                               ORDER BY m.sent_at DESC, m.id DESC LIMIT 1) \
         LEFT JOIN user_accounts lu ON lu.id = lm.author_id",
        label = category_label_sql("t.category_code"),
        label_en = category_label_en_sql("t.category_code"),
        archive = latest_mark_sql((MARK_ARCHIVE, MARK_UNARCHIVE), "archive_mark"),
        star = latest_mark_sql((MARK_STAR, MARK_UNSTAR), "star_mark"),
        mute = latest_mark_sql((MARK_MUTE, MARK_UNMUTE), "mute_mark"),
        read = READ_UP_TO_SQL,
        archived = ARCHIVED_FLAG_SQL,
    )
}

/// 1 when the reader's latest archive mark on `t.id` is "archive" and nobody else wrote after it:
/// no message of someone else above the last message the mark recorded (local ids, as unread; a
/// time comparison would miss an answer written in the same second or on a PC whose clock is
/// behind). 0 otherwise, never NULL.
const ARCHIVED_FLAG_SQL: &str = "COALESCE((SELECT CASE WHEN mk.mark_kind = 'archive' AND NOT EXISTS ( \
         SELECT 1 FROM msg_messages m WHERE m.thread_id = t.id AND m.author_id <> (SELECT user_id FROM me) \
            AND m.id > COALESCE(mk.read_up_to_message_id, 0)) THEN 1 ELSE 0 END \
       FROM msg_user_marks mk WHERE mk.user_id = (SELECT user_id FROM me) AND mk.thread_id = t.id \
        AND mk.mark_kind IN ('archive', 'unarchive') ORDER BY mk.marked_at DESC, mk.id DESC LIMIT 1), 0)";

/// Archived conversations in the folder query (`q` is the summary row).
const ARCHIVED_SQL: &str = "(q.archived = 1)";

fn snippet(body: &str) -> String {
    let line: String = body.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut out: String = line.chars().take(140).collect();
    if line.chars().count() > 140 {
        out.push('…');
    }
    out
}

fn flag(r: &sea_orm::QueryResult, col: &str) -> AppResult<bool> {
    Ok(r.try_get::<Option<i64>>("", col)?.unwrap_or(0) != 0)
}

/// The conversations of a folder, newest activity first; `search` matches the subject or any
/// message (case-insensitive for ASCII).
pub async fn list_threads(
    conn: &impl ConnectionTrait,
    reader_id: i64,
    folder: Folder,
    search: Option<&str>,
    limit: u64,
) -> AppResult<Vec<ThreadSummary>> {
    let mut values: Vec<sea_orm::Value> = vec![reader_id.into()];
    let mut conditions = vec![match folder {
        Folder::Inbox => format!("NOT {ARCHIVED_SQL}"),
        Folder::Archived => ARCHIVED_SQL.to_string(),
        Folder::Starred => "q.star_mark = 'star'".to_string(),
        Folder::Sent => "q.wrote = 1".to_string(),
    }];
    if let Some(text) = search.map(str::trim).filter(|s| !s.is_empty()) {
        let needle = format!(
            "%{}%",
            text.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_")
        );
        conditions.push(
            "(q.subject LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM msg_messages m WHERE m.thread_id = q.id \
               AND m.body LIKE ? ESCAPE '\\'))"
                .to_string(),
        );
        values.push(needle.clone().into());
        values.push(needle.into());
    }
    values.push(i64::try_from(limit.clamp(1, 200)).unwrap_or(50).into());
    let sql = format!(
        "{READER_CTE} SELECT * FROM ({}) q WHERE {} ORDER BY COALESCE(q.last_at, q.created_at) DESC, q.id DESC LIMIT ?",
        summary_select(),
        conditions.join(" AND ")
    );
    let rows = conn
        .query_all(Statement::from_sql_and_values(DbBackend::Sqlite, sql, values))
        .await?;
    let ids: Vec<i64> = rows
        .iter()
        .map(|r| r.try_get::<i64>("", "id"))
        .collect::<Result<_, _>>()?;
    let mut participants = participants_of(conn, &ids).await?;
    let mut out = Vec::with_capacity(rows.len());
    for r in &rows {
        let id: i64 = r.try_get("", "id")?;
        let last_body: Option<String> = r.try_get("", "last_body")?;
        let last_author_id: Option<i64> = r.try_get("", "last_author_id")?;
        let star: Option<String> = r.try_get("", "star_mark")?;
        let mute: Option<String> = r.try_get("", "mute_mark")?;
        out.push(ThreadSummary {
            thread_id: id,
            subject: r.try_get("", "subject")?,
            category_code: r.try_get("", "category_code")?,
            category_label: r.try_get("", "category_label")?,
            category_label_en: r.try_get("", "category_label_en")?,
            is_important: flag(r, "is_important")?,
            created_by_name: r.try_get::<Option<String>>("", "created_by_name")?.unwrap_or_default(),
            last_message_at: r.try_get("", "last_at")?,
            last_author_name: r.try_get("", "last_author")?,
            last_author_is_me: last_author_id == Some(reader_id),
            snippet: last_body.as_deref().map(snippet),
            unread_count: r.try_get::<Option<i64>>("", "unread")?.unwrap_or(0),
            is_starred: star.as_deref() == Some(MARK_STAR),
            is_archived: flag(r, "archived")?,
            is_muted: mute.as_deref() == Some(MARK_MUTE),
            has_links: flag(r, "has_links")?,
            has_attachments: flag(r, "has_attachments")?,
            participants: participants.remove(&id).unwrap_or_default(),
        });
    }
    Ok(out)
}

/// Participants of these threads with their labels, each person, team or group once.
async fn participants_of(
    conn: &impl ConnectionTrait,
    thread_ids: &[i64],
) -> AppResult<BTreeMap<i64, Vec<Participant>>> {
    let mut out: BTreeMap<i64, Vec<Participant>> = BTreeMap::new();
    if thread_ids.is_empty() {
        return Ok(out);
    }
    let marks = vec!["?"; thread_ids.len()].join(",");
    let rows = conn
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT tp.thread_id, tp.participant_kind, tp.user_id, tp.team_id, tp.msg_group_id, \
                        COALESCE(u.display_name, u.username) AS user_name, tm.code AS team_code, \
                        tm.name AS team_name, g.name AS group_name \
                   FROM msg_thread_participants tp \
                   LEFT JOIN user_accounts u ON u.id = tp.user_id \
                   LEFT JOIN teams tm ON tm.id = tp.team_id \
                   LEFT JOIN msg_groups g ON g.id = tp.msg_group_id \
                  WHERE tp.thread_id IN ({marks}) ORDER BY tp.id"
            ),
            thread_ids.iter().map(|i| sea_orm::Value::from(*i)).collect::<Vec<_>>(),
        ))
        .await?;
    let mut seen = BTreeSet::new();
    for r in &rows {
        let thread: i64 = r.try_get("", "thread_id")?;
        let kind: String = r.try_get("", "participant_kind")?;
        let (ref_id, label, code) = match kind.as_str() {
            PARTICIPANT_USER => (
                r.try_get::<Option<i64>>("", "user_id")?,
                r.try_get::<Option<String>>("", "user_name")?,
                None,
            ),
            PARTICIPANT_TEAM => (
                r.try_get::<Option<i64>>("", "team_id")?,
                r.try_get::<Option<String>>("", "team_name")?,
                r.try_get::<Option<String>>("", "team_code")?,
            ),
            PARTICIPANT_GROUP => (
                r.try_get::<Option<i64>>("", "msg_group_id")?,
                r.try_get::<Option<String>>("", "group_name")?,
                None,
            ),
            // A kind added by a later version: not shown by this one.
            _ => continue,
        };
        let (Some(ref_id), Some(label)) = (ref_id, label) else {
            continue;
        };
        if seen.insert((thread, kind.clone(), ref_id)) {
            out.entry(thread).or_default().push(Participant {
                kind,
                ref_id,
                label,
                code,
            });
        }
    }
    Ok(out)
}

/// A conversation with all its messages, for a reader who takes part in it.
pub async fn get_thread(
    conn: &impl ConnectionTrait,
    map: &AccessMap,
    reader_id: i64,
    thread_id: i64,
) -> AppResult<ThreadDetail> {
    access::ensure_takes_part(conn, reader_id, thread_id).await?;
    let sql = format!("{READER_CTE} SELECT * FROM ({}) q WHERE q.id = ?", summary_select());
    let head = conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            sql,
            [reader_id.into(), thread_id.into()],
        ))
        .await?
        .ok_or_else(|| refuse(super::ERR_THREAD_NOT_FOUND, "conversation not found"))?;
    let read_up_to: i64 = conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT COALESCE(MAX(read_up_to_message_id), 0) AS r FROM msg_user_marks \
              WHERE user_id = ? AND thread_id = ? AND mark_kind = 'read'",
            [reader_id.into(), thread_id.into()],
        ))
        .await?
        .map(|r| r.try_get::<i64>("", "r"))
        .transpose()?
        .unwrap_or(0);
    let rows = conn
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT m.id, m.entity_sync_id, m.author_id, m.body, m.sent_at, m.reply_to_message_id, \
                    COALESCE(u.display_name, u.username) AS author_name \
               FROM msg_messages m LEFT JOIN user_accounts u ON u.id = m.author_id \
              WHERE m.thread_id = ? ORDER BY m.sent_at, m.id",
            [thread_id.into()],
        ))
        .await?;
    let message_ids: Vec<i64> = rows
        .iter()
        .map(|r| r.try_get::<i64>("", "id"))
        .collect::<Result<_, _>>()?;
    let mut cards = cards_of(conn, map, &message_ids).await?;
    let mut files = super::attachments::of_messages(conn, &message_ids).await?;
    let mut by_id: BTreeMap<i64, (String, String)> = BTreeMap::new();
    for r in &rows {
        let id: i64 = r.try_get("", "id")?;
        let name: String = r.try_get::<Option<String>>("", "author_name")?.unwrap_or_default();
        let body: String = r.try_get("", "body")?;
        by_id.insert(id, (name, body));
    }
    let mut messages = Vec::with_capacity(rows.len());
    let mut first_unread = None;
    for r in &rows {
        let id: i64 = r.try_get("", "id")?;
        let author_id: i64 = r.try_get("", "author_id")?;
        let reply_to: Option<i64> = r.try_get("", "reply_to_message_id")?;
        if first_unread.is_none() && author_id != reader_id && id > read_up_to {
            first_unread = Some(id);
        }
        let (author_name, body) = by_id.get(&id).cloned().unwrap_or_default();
        messages.push(MessageView {
            message_id: id,
            author_name,
            is_mine: author_id == reader_id,
            body,
            sent_at: r.try_get("", "sent_at")?,
            reply_to: reply_to.and_then(|rid| {
                by_id.get(&rid).map(|(name, body)| ReplyRef {
                    message_id: rid,
                    author_name: name.clone(),
                    excerpt: snippet(body),
                })
            }),
            links: cards.remove(&id).unwrap_or_default(),
            attachments: files.remove(&id).unwrap_or_default(),
        });
    }
    let star: Option<String> = head.try_get("", "star_mark")?;
    let mute: Option<String> = head.try_get("", "mute_mark")?;
    Ok(ThreadDetail {
        thread_id,
        subject: head.try_get("", "subject")?,
        category_code: head.try_get("", "category_code")?,
        category_label: head.try_get("", "category_label")?,
        category_label_en: head.try_get("", "category_label_en")?,
        is_important: flag(&head, "is_important")?,
        created_by_name: head
            .try_get::<Option<String>>("", "created_by_name")?
            .unwrap_or_default(),
        created_at: head.try_get("", "created_at")?,
        participants: participants_of(conn, &[thread_id])
            .await?
            .remove(&thread_id)
            .unwrap_or_default(),
        messages,
        first_unread_message_id: first_unread,
        is_starred: star.as_deref() == Some(MARK_STAR),
        is_archived: flag(&head, "archived")?,
        is_muted: mute.as_deref() == Some(MARK_MUTE),
    })
}

async fn cards_of(
    conn: &impl ConnectionTrait,
    map: &AccessMap,
    message_ids: &[i64],
) -> AppResult<BTreeMap<i64, Vec<RecordCard>>> {
    let mut out: BTreeMap<i64, Vec<RecordCard>> = BTreeMap::new();
    if message_ids.is_empty() {
        return Ok(out);
    }
    let marks = vec!["?"; message_ids.len()].join(",");
    let rows = conn
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT message_id, record_kind, record_id FROM msg_message_links \
                  WHERE message_id IN ({marks}) ORDER BY id"
            ),
            message_ids.iter().map(|i| sea_orm::Value::from(*i)).collect::<Vec<_>>(),
        ))
        .await?;
    for r in &rows {
        let message: i64 = r.try_get("", "message_id")?;
        let kind: String = r.try_get("", "record_kind")?;
        let record: Option<i64> = r.try_get("", "record_id")?;
        let card = links::card(conn, map, &kind, record).await?;
        out.entry(message).or_default().push(card);
    }
    Ok(out)
}

/// Unread messages of the reader in conversations they have not muted (the top-bar badge).
pub async fn unread_count(conn: &impl ConnectionTrait, reader_id: i64) -> AppResult<i64> {
    let sql = format!(
        "{READER_CTE} SELECT COALESCE(SUM(q.unread), 0) AS n FROM ({}) q \
          WHERE q.mute_mark IS NULL OR q.mute_mark <> 'mute'",
        summary_select()
    );
    Ok(conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            sql,
            [reader_id.into()],
        ))
        .await?
        .map(|r| r.try_get::<i64>("", "n"))
        .transpose()?
        .unwrap_or(0))
}

// ── Recipients ──────────────────────────────────────────────────────────────────────────────────

/// Members of a team today with an account (the count shown beside a team).
const TEAM_MEMBERS_TODAY_SQL: &str = "(SELECT COUNT(DISTINCT ua.id) FROM personnel_team_assignments pta \
     JOIN user_accounts ua ON ua.personnel_id = pta.personnel_id AND ua.is_active = 1 AND ua.deleted_at IS NULL \
    WHERE pta.team_id = tm.id \
      AND (pta.valid_from IS NULL OR date(pta.valid_from) <= date('now')) \
      AND (pta.valid_to IS NULL OR date(pta.valid_to) >= date('now')))";

/// People who may use messaging (except the searcher), teams and active groups whose name
/// contains `query`; up to `limit` of each.
pub async fn search_recipients(
    conn: &impl ConnectionTrait,
    searcher_id: i64,
    query: &str,
    limit: usize,
) -> AppResult<Vec<RecipientOption>> {
    let q = query.trim().to_lowercase();
    let matches = |s: &str| q.is_empty() || s.to_lowercase().contains(&q);
    let mut out = Vec::new();
    let people = crate::settings::site::tenant_right_holders(conn, crate::rbac::permissions::MSG_USE).await?;
    out.extend(
        people
            .into_iter()
            .filter(|(id, name)| *id != searcher_id && matches(name))
            .take(limit)
            .map(|(id, name)| RecipientOption {
                kind: PARTICIPANT_USER.into(),
                id,
                label: name,
                detail: None,
                member_count: None,
            }),
    );
    let teams = conn
        .query_all(Statement::from_string(
            DbBackend::Sqlite,
            format!(
                "SELECT tm.id, tm.code, tm.name, {TEAM_MEMBERS_TODAY_SQL} AS members FROM teams tm \
                  WHERE tm.deleted_at IS NULL ORDER BY tm.name COLLATE NOCASE"
            ),
        ))
        .await?;
    let mut n = 0;
    for r in &teams {
        let code: Option<String> = r.try_get("", "code")?;
        let name: String = r.try_get("", "name")?;
        if n >= limit || !(matches(&name) || code.as_deref().is_some_and(matches)) {
            continue;
        }
        n += 1;
        out.push(RecipientOption {
            kind: PARTICIPANT_TEAM.into(),
            id: r.try_get("", "id")?,
            label: name,
            detail: code,
            member_count: r.try_get("", "members")?,
        });
    }
    for group in super::groups::active_groups(conn).await? {
        if out.iter().filter(|o| o.kind == PARTICIPANT_GROUP).count() >= limit || !matches(&group.name) {
            continue;
        }
        out.push(RecipientOption {
            kind: PARTICIPANT_GROUP.into(),
            id: group.id,
            label: group.name,
            detail: None,
            member_count: Some(group.people_count),
        });
    }
    Ok(out)
}

/// The recipients, checked: known kinds, people who may use messaging, teams not deleted, active
/// groups; the sender and repeats left out. Refused when nobody remains.
async fn checked_recipients(
    conn: &impl ConnectionTrait,
    sender_id: i64,
    recipients: &[RecipientInput],
    allow_empty: bool,
) -> AppResult<Vec<RecipientInput>> {
    if recipients.len() > MAX_RECIPIENTS {
        return Err(refuse(
            ERR_TOO_MANY_RECIPIENTS,
            format!("at most {MAX_RECIPIENTS} recipients"),
        ));
    }
    let mut seen = BTreeSet::new();
    let mut out = Vec::new();
    for r in recipients {
        if (r.kind == PARTICIPANT_USER && r.id == sender_id) || !seen.insert((r.kind.clone(), r.id)) {
            continue;
        }
        let ok = match r.kind.as_str() {
            PARTICIPANT_USER => {
                let exists = exists(
                    conn,
                    "SELECT 1 AS ok FROM user_accounts WHERE id = ? AND is_active = 1 AND deleted_at IS NULL",
                    r.id,
                )
                .await?;
                if exists && !access::may_use(conn, r.id).await? {
                    return Err(refuse(ERR_RECIPIENT_NOT_ALLOWED, "this person does not use messaging"));
                }
                exists
            }
            PARTICIPANT_TEAM => {
                exists(
                    conn,
                    "SELECT 1 AS ok FROM teams WHERE id = ? AND deleted_at IS NULL",
                    r.id,
                )
                .await?
            }
            PARTICIPANT_GROUP => {
                exists(
                    conn,
                    "SELECT 1 AS ok FROM msg_groups WHERE id = ? AND is_active = 1",
                    r.id,
                )
                .await?
            }
            _ => false,
        };
        if !ok {
            return Err(refuse(ERR_RECIPIENT_UNKNOWN, "recipient not found"));
        }
        out.push(r.clone());
    }
    if out.is_empty() && !allow_empty {
        return Err(refuse(ERR_NO_RECIPIENT, "at least one recipient"));
    }
    Ok(out)
}

async fn exists(conn: &impl ConnectionTrait, sql: &str, id: i64) -> AppResult<bool> {
    Ok(conn
        .query_one(Statement::from_sql_and_values(DbBackend::Sqlite, sql, [id.into()]))
        .await?
        .is_some())
}

// ── Writing ─────────────────────────────────────────────────────────────────────────────────────

async fn insert_participant(
    conn: &impl ConnectionTrait,
    thread_id: i64,
    r: &RecipientInput,
    added_by: i64,
    now: &str,
) -> AppResult<()> {
    let (user, team, group) = match r.kind.as_str() {
        PARTICIPANT_USER => (Some(r.id), None, None),
        PARTICIPANT_TEAM => (None, Some(r.id), None),
        _ => (None, None, Some(r.id)),
    };
    conn.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "INSERT INTO msg_thread_participants (entity_sync_id, thread_id, participant_kind, user_id, team_id, \
            msg_group_id, added_by_id, created_at, updated_at, row_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)",
        [
            Uuid::new_v4().to_string().into(),
            thread_id.into(),
            r.kind.clone().into(),
            user.into(),
            team.into(),
            group.into(),
            added_by.into(),
            now.into(),
            now.into(),
        ],
    ))
    .await?;
    Ok(())
}

async fn insert_message(
    conn: &impl ConnectionTrait,
    thread_id: i64,
    author_id: i64,
    body: &str,
    reply_to: Option<i64>,
    links: &[LinkInput],
    now: &str,
) -> AppResult<i64> {
    let res = conn
        .execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT INTO msg_messages (entity_sync_id, thread_id, author_id, body, reply_to_message_id, sent_at, \
                created_at, updated_at, row_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)",
            [
                Uuid::new_v4().to_string().into(),
                thread_id.into(),
                author_id.into(),
                body.into(),
                reply_to.into(),
                now.into(),
                now.into(),
                now.into(),
            ],
        ))
        .await?;
    let message_id = i64::try_from(res.last_insert_id()).unwrap_or_default();
    for link in links {
        conn.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT INTO msg_message_links (entity_sync_id, message_id, author_id, record_kind, record_id, created_at, \
                updated_at, row_version) VALUES (?, ?, ?, ?, ?, ?, ?, 1)",
            [
                Uuid::new_v4().to_string().into(),
                message_id.into(),
                author_id.into(),
                link.record_kind.clone().into(),
                link.record_id.into(),
                now.into(),
                now.into(),
            ],
        ))
        .await?;
    }
    // The author has read their own conversation up to their message.
    insert_mark(conn, author_id, thread_id, MARK_READ, Some(message_id), now).await?;
    Ok(message_id)
}

async fn insert_mark(
    conn: &impl ConnectionTrait,
    user_id: i64,
    thread_id: i64,
    kind: &str,
    read_up_to: Option<i64>,
    now: &str,
) -> AppResult<()> {
    conn.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "INSERT INTO msg_user_marks (entity_sync_id, user_id, thread_id, mark_kind, read_up_to_message_id, \
            marked_at, created_at, updated_at, row_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)",
        [
            Uuid::new_v4().to_string().into(),
            user_id.into(),
            thread_id.into(),
            kind.into(),
            read_up_to.into(),
            now.into(),
            now.into(),
            now.into(),
        ],
    ))
    .await?;
    Ok(())
}

/// Starts a conversation: the thread, its participants (the author named too), the first message
/// and its links, in one transaction.
pub async fn create_thread<C: ConnectionTrait + TransactionTrait>(
    db: &C,
    map: &AccessMap,
    author_id: i64,
    input: &NewThreadInput,
) -> AppResult<Sent> {
    let subject = checked_text(
        &input.subject,
        MAX_SUBJECT_CHARS,
        ERR_SUBJECT_REQUIRED,
        ERR_SUBJECT_TOO_LONG,
    )?;
    let body = checked_text(&input.body, MAX_BODY_CHARS, ERR_BODY_REQUIRED, ERR_BODY_TOO_LONG)?;
    let category = checked_category(db, input.category_code.as_deref()).await?;
    let recipients = checked_recipients(db, author_id, &input.recipients, false).await?;
    let links = links::checked_links(db, map, &input.links).await?;
    let now = now_utc();
    let txn = db.begin().await?;
    let res = txn
        .execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT INTO msg_threads (entity_sync_id, subject, category_code, is_important, created_by_id, \
                created_at, updated_at, row_version) VALUES (?, ?, ?, ?, ?, ?, ?, 1)",
            [
                Uuid::new_v4().to_string().into(),
                subject.into(),
                category.into(),
                i64::from(input.is_important).into(),
                author_id.into(),
                now.clone().into(),
                now.clone().into(),
            ],
        ))
        .await?;
    let thread_id = i64::try_from(res.last_insert_id()).unwrap_or_default();
    let me = RecipientInput {
        kind: PARTICIPANT_USER.into(),
        id: author_id,
    };
    insert_participant(&txn, thread_id, &me, author_id, &now).await?;
    for r in &recipients {
        insert_participant(&txn, thread_id, r, author_id, &now).await?;
    }
    let message_id = insert_message(&txn, thread_id, author_id, &body, None, &links, &now).await?;
    txn.commit().await?;
    Ok(Sent { thread_id, message_id })
}

/// Answers in a conversation the author takes part in.
pub async fn send_message<C: ConnectionTrait + TransactionTrait>(
    db: &C,
    map: &AccessMap,
    author_id: i64,
    input: &NewMessageInput,
) -> AppResult<Sent> {
    access::ensure_takes_part(db, author_id, input.thread_id).await?;
    let body = checked_text(&input.body, MAX_BODY_CHARS, ERR_BODY_REQUIRED, ERR_BODY_TOO_LONG)?;
    if let Some(reply) = input.reply_to_message_id {
        let same = db
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT 1 AS ok FROM msg_messages WHERE id = ? AND thread_id = ?",
                [reply.into(), input.thread_id.into()],
            ))
            .await?
            .is_some();
        if !same {
            return Err(refuse(
                ERR_REPLY_NOT_IN_THREAD,
                "the answered message is not in this conversation",
            ));
        }
    }
    let links = links::checked_links(db, map, &input.links).await?;
    let now = now_utc();
    let txn = db.begin().await?;
    let message_id = insert_message(
        &txn,
        input.thread_id,
        author_id,
        &body,
        input.reply_to_message_id,
        &links,
        &now,
    )
    .await?;
    txn.commit().await?;
    Ok(Sent {
        thread_id: input.thread_id,
        message_id,
    })
}

/// Adds people, teams or groups to a conversation the actor takes part in; those already in it are
/// left out. Returns how many were added.
pub async fn add_participants<C: ConnectionTrait + TransactionTrait>(
    db: &C,
    actor_id: i64,
    thread_id: i64,
    recipients: &[RecipientInput],
) -> AppResult<usize> {
    access::ensure_takes_part(db, actor_id, thread_id).await?;
    let wanted = checked_recipients(db, actor_id, recipients, true).await?;
    let present: BTreeSet<(String, i64)> = participants_of(db, &[thread_id])
        .await?
        .remove(&thread_id)
        .unwrap_or_default()
        .into_iter()
        .map(|p| (p.kind, p.ref_id))
        .collect();
    let fresh: Vec<&RecipientInput> = wanted
        .iter()
        .filter(|r| !present.contains(&(r.kind.clone(), r.id)))
        .collect();
    if fresh.is_empty() {
        return Ok(0);
    }
    let now = now_utc();
    let txn = db.begin().await?;
    for r in &fresh {
        insert_participant(&txn, thread_id, r, actor_id, &now).await?;
    }
    txn.commit().await?;
    Ok(fresh.len())
}

/// Records what the reader did with a conversation. A mark that changes nothing (already read up
/// to the last message, already starred…) is not written, so marks do not pile up.
pub async fn mark_thread(conn: &impl ConnectionTrait, user_id: i64, thread_id: i64, kind: &str) -> AppResult<()> {
    if !MARK_KINDS.contains(&kind) {
        return Err(refuse(ERR_MARK_UNKNOWN, format!("unknown mark '{kind}'")));
    }
    access::ensure_takes_part(conn, user_id, thread_id).await?;
    let now = now_utc();
    if kind == MARK_READ {
        let row = conn
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT (SELECT MAX(id) FROM msg_messages WHERE thread_id = ?1) AS last_id, \
                        (SELECT MAX(read_up_to_message_id) FROM msg_user_marks \
                          WHERE user_id = ?2 AND thread_id = ?1 AND mark_kind = 'read') AS read_id",
                [thread_id.into(), user_id.into()],
            ))
            .await?;
        let (last, read) = match row {
            Some(r) => (
                r.try_get::<Option<i64>>("", "last_id")?,
                r.try_get::<Option<i64>>("", "read_id")?,
            ),
            None => (None, None),
        };
        let Some(last) = last else { return Ok(()) };
        if read.is_some_and(|r| r >= last) {
            return Ok(());
        }
        return insert_mark(conn, user_id, thread_id, MARK_READ, Some(last), &now).await;
    }
    let family: (&str, &str) = match kind {
        MARK_ARCHIVE | MARK_UNARCHIVE => (MARK_ARCHIVE, MARK_UNARCHIVE),
        MARK_STAR | MARK_UNSTAR => (MARK_STAR, MARK_UNSTAR),
        _ => (MARK_MUTE, MARK_UNMUTE),
    };
    let latest: Option<String> = conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT mark_kind FROM msg_user_marks WHERE user_id = ? AND thread_id = ? AND mark_kind IN (?, ?) \
              ORDER BY marked_at DESC, id DESC LIMIT 1",
            [user_id.into(), thread_id.into(), family.0.into(), family.1.into()],
        ))
        .await?
        .map(|r| r.try_get::<String>("", "mark_kind"))
        .transpose()?;
    let unchanged = match latest.as_deref() {
        Some(k) => k == kind,
        // Nothing marked yet: "un-" marks change nothing.
        None => kind == family.1,
    };
    // Archiving again after someone wrote must be recorded (the conversation came back).
    if unchanged && kind != MARK_ARCHIVE {
        return Ok(());
    }
    // An archive mark records the last message it covers: a later message of someone else brings
    // the conversation back (`ARCHIVED_FLAG_SQL`).
    let up_to = if kind == MARK_ARCHIVE {
        conn.query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT MAX(id) AS last_id FROM msg_messages WHERE thread_id = ?",
            [thread_id.into()],
        ))
        .await?
        .map(|r| r.try_get::<Option<i64>>("", "last_id"))
        .transpose()?
        .flatten()
    } else {
        None
    };
    insert_mark(conn, user_id, thread_id, kind, up_to, &now).await
}
