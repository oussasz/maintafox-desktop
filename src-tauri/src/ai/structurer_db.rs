//! The structurer's catalogue: the plant's published, active failure-coding values.

use sea_orm::{ConnectionTrait, DbBackend, Statement};

use super::structurer::{CatalogueValue, CodingCatalogue, CodingField};
use crate::errors::{AppError, AppResult};

/// Loads, for each coding field, the active values of the published set of its reference domain,
/// in the order the plant set (then by code).
pub async fn load_catalogue(db: &impl ConnectionTrait) -> AppResult<CodingCatalogue> {
    let mut catalogue = CodingCatalogue::default();
    for field in CodingField::ALL {
        let rows = db
            .query_all(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT rv.id AS id, rv.code AS code, rv.label AS label
                 FROM reference_values rv
                 INNER JOIN reference_sets rs ON rs.id = rv.set_id
                 INNER JOIN reference_domains rd ON rd.id = rs.domain_id
                 WHERE UPPER(TRIM(rd.code)) = UPPER(TRIM(?))
                   AND rs.status = 'published'
                   AND rv.is_active = 1
                 ORDER BY COALESCE(rv.sort_order, 2147483647), rv.code, rv.id",
                [field.domain().into()],
            ))
            .await?;
        let mut values = Vec::with_capacity(rows.len());
        for row in rows {
            let decode = |column: &str, e: sea_orm::DbErr| {
                AppError::Internal(anyhow::anyhow!("structurer catalogue: column '{column}': {e}"))
            };
            values.push(CatalogueValue {
                id: row.try_get("", "id").map_err(|e| decode("id", e))?,
                code: row.try_get("", "code").map_err(|e| decode("code", e))?,
                label: row.try_get("", "label").map_err(|e| decode("label", e))?,
            });
        }
        if !values.is_empty() {
            catalogue.values.insert(field, values);
        }
    }
    Ok(catalogue)
}
