//! Machines kept stopped by a breakdown order (0.9.5, B3): what the equipment list, record and
//! picker show as "Arrêté (panne)". The state is the one the first page uses
//! (`taxonomy_reference::BREAKDOWN_STOPPED_SQL`): nothing is stored, and it goes by itself when the
//! return to service is confirmed.

use sea_orm::{ConnectionTrait, DbBackend, Statement};
use serde::Serialize;

use super::taxonomy_reference::{BREAKDOWN_STOPPED_SQL, BREAKDOWN_STOP_ORDERS_SQL};
use crate::errors::AppResult;

/// One machine stopped by a breakdown, with the order that stops it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct BreakdownStop {
    pub asset_id: i64,
    /// The oldest breakdown order still holding the machine, as on the first page; `None` for a
    /// person who may not view work orders.
    pub wo_id: Option<i64>,
    pub wo_code: Option<String>,
}

/// Every machine a breakdown order keeps stopped now. `may_view_orders`: the order is then named.
pub async fn list_breakdown_stops(db: &impl ConnectionTrait, may_view_orders: bool) -> AppResult<Vec<BreakdownStop>> {
    let order = |column: &str| {
        format!(
            "(SELECT {column} {BREAKDOWN_STOP_ORDERS_SQL} \
              ORDER BY datetime(COALESCE(bw.breakdown_at, bw.created_at)) ASC, bw.id ASC LIMIT 1)"
        )
    };
    let (wo_id, wo_code) = (order("bw.id"), order("bw.code"));
    // The first condition only spares reading every equipment: a machine with no such order is
    // never stopped by one.
    let rows = db
        .query_all(Statement::from_string(
            DbBackend::Sqlite,
            format!(
                "SELECT e.id AS asset_id, {wo_id} AS wo_id, {wo_code} AS wo_code FROM equipment e \
                  WHERE e.id IN (SELECT equipment_id FROM work_orders \
                                  WHERE is_depannage = 1 AND machine_stopped = 1) \
                    AND e.deleted_at IS NULL AND {BREAKDOWN_STOPPED_SQL} \
                  ORDER BY e.id ASC"
            ),
        ))
        .await?;
    rows.iter()
        .map(|row| {
            Ok(BreakdownStop {
                asset_id: row.try_get("", "asset_id")?,
                wo_id: if may_view_orders {
                    row.try_get("", "wo_id")?
                } else {
                    None
                },
                wo_code: if may_view_orders {
                    row.try_get("", "wo_code")?
                } else {
                    None
                },
            })
        })
        .collect()
}
