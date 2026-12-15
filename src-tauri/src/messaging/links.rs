//! Records a message points to: work orders, requests, equipment, permits, PM plans and library documents.
//!
//! A record is linked only by someone who may view it where it is (its site, `auth::scope`), and
//! shown as a card only to a reader who may view it there; to any other reader the link shows
//! that a record of that kind is attached, without its code or title. A link whose record no longer
//! exists here (`record_id` NULL after sync, or the row gone) shows as unavailable.

use std::collections::BTreeSet;

use sea_orm::{ConnectionTrait, DbBackend, Statement};
use serde::{Deserialize, Serialize};

use super::{refuse, ERR_LINK_KIND_UNKNOWN, ERR_LINK_NOT_ALLOWED, ERR_LINK_NOT_FOUND, ERR_TOO_MANY_LINKS};
use crate::auth::scope::{self, AccessMap, Anchor};
use crate::errors::AppResult;
use crate::rbac::permissions::{DI_VIEW, DOC_VIEW, EQ_VIEW, OT_VIEW, PM_VIEW, PTW_VIEW};

/// One kind of record a message may point to.
pub struct LinkKind {
    /// `msg_message_links.record_kind`: the entity type of the record.
    pub kind: &'static str,
    /// The right needed to link it and to see its card.
    pub view_permission: &'static str,
    /// Row of the record (alias `x`) with `code`, `title`, `status_code`, `status_label`, `anchor`,
    /// `category_code` (NULL except for library documents): `{}` is replaced by the WHERE condition.
    select: &'static str,
    /// Searchable columns (alias `x`).
    search: &'static str,
    /// The anchor expression on alias `x`, or `None` when the anchor is computed (PM plans).
    anchor_sql: Option<&'static str>,
    /// The record belongs to no site (library documents): the view right held anywhere is enough.
    tenant_wide: bool,
}

pub const WORK_ORDERS: &str = "work_orders";
pub const REQUESTS: &str = "intervention_requests";
pub const EQUIPMENT: &str = "equipment";
pub const PERMITS: &str = "work_permits";
pub const PM_PLANS: &str = "pm_plans";
pub const LIBRARY_DOCUMENTS: &str = "library_documents";

pub const LINK_KINDS: &[LinkKind] = &[
    LinkKind {
        kind: WORK_ORDERS,
        view_permission: OT_VIEW,
        select: "SELECT x.id, x.code, x.title, s.code AS status_code, s.label AS status_label, \
                 x.entity_id AS anchor, NULL AS category_code FROM work_orders x LEFT JOIN work_order_statuses s ON s.id = x.status_id \
                 WHERE {}",
        search: "x.code LIKE ? OR x.title LIKE ?",
        anchor_sql: Some("x.entity_id"),
        tenant_wide: false,
    },
    LinkKind {
        kind: REQUESTS,
        view_permission: DI_VIEW,
        select: "SELECT x.id, x.code, x.title, x.status AS status_code, NULL AS status_label, \
                 x.org_node_id AS anchor, NULL AS category_code FROM intervention_requests x WHERE {}",
        search: "x.code LIKE ? OR x.title LIKE ?",
        anchor_sql: Some("x.org_node_id"),
        tenant_wide: false,
    },
    LinkKind {
        kind: EQUIPMENT,
        view_permission: EQ_VIEW,
        select: "SELECT x.id, x.asset_id_code AS code, x.name AS title, x.lifecycle_status AS status_code, \
                 NULL AS status_label, x.installed_at_node_id AS anchor, NULL AS category_code FROM equipment x \
                 WHERE x.deleted_at IS NULL AND ({})",
        search: "x.asset_id_code LIKE ? OR x.name LIKE ?",
        anchor_sql: Some("x.installed_at_node_id"),
        tenant_wide: false,
    },
    LinkKind {
        kind: PERMITS,
        view_permission: PTW_VIEW,
        select: "SELECT x.id, x.code, pt.name AS title, x.status AS status_code, NULL AS status_label, \
                 x.entity_id AS anchor, NULL AS category_code FROM work_permits x LEFT JOIN permit_types pt ON pt.id = x.permit_type_id \
                 WHERE {}",
        search: "x.code LIKE ? OR pt.name LIKE ?",
        anchor_sql: Some("x.entity_id"),
        tenant_wide: false,
    },
    LinkKind {
        kind: PM_PLANS,
        view_permission: PM_VIEW,
        select: "SELECT x.id, x.code, x.title, x.lifecycle_status AS status_code, NULL AS status_label, \
                 NULL AS anchor, NULL AS category_code FROM pm_plans x WHERE {}",
        search: "x.code LIKE ? OR x.title LIKE ?",
        anchor_sql: None,
        tenant_wide: false,
    },
    // A library document: the card shows its reference (or file name) and title and opens the library
    // at its category; only a current version is offered for linking (an older one stays readable).
    LinkKind {
        kind: LIBRARY_DOCUMENTS,
        view_permission: DOC_VIEW,
        select: "SELECT x.id, COALESCE(NULLIF(TRIM(x.document_number), ''), x.file_name) AS code, \
                 COALESCE(NULLIF(TRIM(x.title), ''), x.file_name) AS title, NULL AS status_code, \
                 NULL AS status_label, NULL AS anchor, x.category AS category_code \
                 FROM library_documents x WHERE {}",
        search: "(x.title LIKE ? OR x.document_number LIKE ? OR x.file_name LIKE ?) AND x.superseded_at IS NULL \
                 AND NOT EXISTS (SELECT 1 FROM library_documents nv WHERE nv.previous_version_id = x.id)",
        anchor_sql: None,
        tenant_wide: true,
    },
];

/// The link kind named `kind`; refused when unknown.
pub fn link_kind(kind: &str) -> AppResult<&'static LinkKind> {
    LINK_KINDS.iter().find(|k| k.kind == kind).ok_or_else(|| {
        refuse(
            ERR_LINK_KIND_UNKNOWN,
            format!("records of kind '{kind}' cannot be linked"),
        )
    })
}

/// A record to link, as the screens send it.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct LinkInput {
    pub record_kind: String,
    pub record_id: i64,
}

/// A record as a card: its business code, title and status, never its row id on screen.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RecordCard {
    pub record_kind: String,
    /// Row id, for opening the record (never shown).
    pub record_id: Option<i64>,
    /// `false` when the reader may not view the record, or it is no longer here: no code, title nor
    /// status is sent then.
    pub available: bool,
    pub code: Option<String>,
    pub title: Option<String>,
    pub status_code: Option<String>,
    pub status_label: Option<String>,
    /// Library category of a library document (to open it); `None` for every other kind.
    pub category_code: Option<String>,
}

struct RecordRow {
    id: i64,
    code: Option<String>,
    title: Option<String>,
    status_code: Option<String>,
    status_label: Option<String>,
    anchor: Option<i64>,
    category_code: Option<String>,
}

fn record_row(r: &sea_orm::QueryResult) -> AppResult<RecordRow> {
    Ok(RecordRow {
        id: r.try_get("", "id")?,
        code: r.try_get("", "code")?,
        title: r.try_get("", "title")?,
        status_code: r.try_get("", "status_code")?,
        status_label: r.try_get("", "status_label")?,
        anchor: r.try_get("", "anchor")?,
        category_code: r.try_get("", "category_code")?,
    })
}

async fn anchor_of(conn: &impl ConnectionTrait, kind: &LinkKind, row: &RecordRow) -> AppResult<Anchor> {
    if kind.anchor_sql.is_some() {
        return Ok(Anchor::of(row.anchor));
    }
    crate::pm::access::plan_anchor(conn, row.id).await
}

/// The reader holds the kind's view right where the record is.
async fn may_view(conn: &impl ConnectionTrait, map: &AccessMap, kind: &LinkKind, row: &RecordRow) -> AppResult<bool> {
    let scope = map.scope_of(kind.view_permission);
    if scope.is_everywhere() {
        return Ok(true);
    }
    if !scope.is_anywhere() {
        return Ok(false);
    }
    if kind.tenant_wide {
        return Ok(true);
    }
    match anchor_of(conn, kind, row).await? {
        Anchor::Node(node) => scope::covers(conn, &scope, node).await,
        Anchor::Unknown | Anchor::Plant => Ok(false),
    }
}

async fn load_row(conn: &impl ConnectionTrait, kind: &LinkKind, id: i64) -> AppResult<Option<RecordRow>> {
    conn.query_one(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        kind.select.replace("{}", "x.id = ?"),
        [id.into()],
    ))
    .await?
    .as_ref()
    .map(record_row)
    .transpose()
}

/// The links of a new message, checked: known kinds, existing records the author may view, at
/// most [`super::MAX_LINKS_PER_MESSAGE`], each record once.
pub async fn checked_links(
    conn: &impl ConnectionTrait,
    map: &AccessMap,
    links: &[LinkInput],
) -> AppResult<Vec<LinkInput>> {
    let mut seen = BTreeSet::new();
    let mut out = Vec::new();
    for link in links {
        if !seen.insert((link.record_kind.clone(), link.record_id)) {
            continue;
        }
        let kind = link_kind(&link.record_kind)?;
        let Some(row) = load_row(conn, kind, link.record_id).await? else {
            return Err(refuse(ERR_LINK_NOT_FOUND, format!("{} record not found", kind.kind)));
        };
        if !may_view(conn, map, kind, &row).await? {
            return Err(refuse(
                ERR_LINK_NOT_ALLOWED,
                format!("you may not view this {} record", kind.kind),
            ));
        }
        out.push(link.clone());
    }
    if out.len() > super::MAX_LINKS_PER_MESSAGE {
        return Err(refuse(
            ERR_TOO_MANY_LINKS,
            format!("at most {} records per message", super::MAX_LINKS_PER_MESSAGE),
        ));
    }
    Ok(out)
}

/// The card of a stored link for this reader.
pub async fn card(
    conn: &impl ConnectionTrait,
    map: &AccessMap,
    record_kind: &str,
    record_id: Option<i64>,
) -> AppResult<RecordCard> {
    let hidden = RecordCard {
        record_kind: record_kind.to_string(),
        record_id: None,
        available: false,
        code: None,
        title: None,
        status_code: None,
        status_label: None,
        category_code: None,
    };
    let (Ok(kind), Some(id)) = (link_kind(record_kind), record_id) else {
        return Ok(hidden);
    };
    let Some(row) = load_row(conn, kind, id).await? else {
        return Ok(hidden);
    };
    if !may_view(conn, map, kind, &row).await? {
        return Ok(hidden);
    }
    Ok(RecordCard {
        record_kind: record_kind.to_string(),
        record_id: Some(row.id),
        available: true,
        code: row.code,
        title: row.title,
        status_code: row.status_code,
        status_label: row.status_label,
        category_code: row.category_code,
    })
}

/// Records the reader may link whose code or title contains `query`: up to `per_kind` of each
/// kind the reader may view somewhere, newest first.
pub async fn search_targets(
    conn: &impl ConnectionTrait,
    map: &AccessMap,
    query: &str,
    kinds: Option<&[String]>,
    per_kind: u64,
) -> AppResult<Vec<RecordCard>> {
    let needle = format!(
        "%{}%",
        query
            .trim()
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_")
    );
    let mut out = Vec::new();
    for kind in LINK_KINDS {
        if kinds.is_some_and(|wanted| !wanted.iter().any(|w| w == kind.kind)) {
            continue;
        }
        let scope = map.scope_of(kind.view_permission);
        if !scope.is_anywhere() {
            continue;
        }
        let search = kind.search.replace("LIKE ?", "LIKE ? ESCAPE '\\'");
        // A computed anchor (PM plans) is checked row by row: read a few more rows than shown.
        // A record of no site (library documents) needs the view right held anywhere, nothing more.
        let (scope_sql, scope_binds, fetch) = match (kind.anchor_sql, &scope) {
            _ if kind.tenant_wide || scope.is_everywhere() => ("1=1".to_string(), Vec::new(), per_kind),
            (Some(anchor), scope) => {
                let (sql, binds) = scope::scope_filter_sql(scope, anchor);
                (sql, binds, per_kind)
            }
            (None, _) => ("1=1".to_string(), Vec::new(), per_kind * 4),
        };
        // One needle for each `LIKE ?` of the kind's search condition.
        let mut values: Vec<sea_orm::Value> = (0..kind.search.matches("LIKE ?").count())
            .map(|_| needle.clone().into())
            .collect();
        values.extend(scope_binds);
        values.push(i64::try_from(fetch).unwrap_or(i64::MAX).into());
        let sql = format!(
            "{} ORDER BY x.id DESC LIMIT ?",
            kind.select.replace("{}", &format!("({search}) AND ({scope_sql})"))
        );
        let rows = conn
            .query_all(Statement::from_sql_and_values(DbBackend::Sqlite, sql, values))
            .await?;
        let mut taken = 0_u64;
        for r in &rows {
            if taken >= per_kind {
                break;
            }
            let row = record_row(r)?;
            if kind.anchor_sql.is_none() && !may_view(conn, map, kind, &row).await? {
                continue;
            }
            taken += 1;
            out.push(RecordCard {
                record_kind: kind.kind.to_string(),
                record_id: Some(row.id),
                available: true,
                code: row.code,
                title: row.title,
                status_code: row.status_code,
                status_label: row.status_label,
                category_code: row.category_code,
            });
        }
    }
    Ok(out)
}
