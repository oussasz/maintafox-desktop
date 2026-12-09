//! Role dashboards IPC ("Tableaux de bord", F4): the figures of the role tabs that the executive
//! dashboard does not give (`analytics::role_dashboard`).

use tauri::State;

use crate::analytics::role_dashboard::{
    build_role_dashboard, keep_licensed, resolve_scopes, RoleDashboardFilter, RoleDashboardKpis,
};
use crate::auth::scope::{access_map_cached, check_anchor, Anchor};
use crate::errors::AppResult;
use crate::rbac::permissions::REP_VIEW;
use crate::require_session;
use crate::state::AppState;

/// Read-only. Gate: `rep.view` somewhere; a chosen site must be inside the reader's `rep.view`
/// scope (refused `SCOPE_OUTSIDE_SITE` otherwise). Each figure is then read on the sites where the
/// reader holds its own permission (`resolve_scopes`), and left out (`null`) where they do not or
/// the licence does not allow it.
#[tauri::command]
pub async fn get_role_dashboard_kpis(
    filter: RoleDashboardFilter,
    state: State<'_, AppState>,
) -> AppResult<RoleDashboardKpis> {
    let user = require_session!(state);
    let db = &state.db;
    let reports = crate::wo::access::require_anywhere(db, &state.permission_cache, user.user_id, REP_VIEW).await?;
    if let Some(node) = filter.org_node_id {
        check_anchor(db, &reports, REP_VIEW, Anchor::Node(node)).await?;
    }
    let map = access_map_cached(db, &state.permission_cache, user.user_id).await?;
    let scopes = resolve_scopes(db, &map, filter.org_node_id).await?;
    let scopes = keep_licensed(db, user.user_id, scopes).await?;
    build_role_dashboard(db, &filter, &scopes, crate::clock::now()).await
}
