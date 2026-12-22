//! DI reference catalog membership checks (equipment-parity).
//!
//! Origin is the Category B domain `DI.ORIGIN`. The symptom is a value of the failure-symptom
//! list shared with the OT close-out and RAMS (`WORK.SYMPTOMS`, ISO 14224; migration 199 merged
//! the former `DI.SYMPTOM` into it). Create/update writes must resolve against the latest
//! published active set — free-text codes / unknown ids are rejected.

use sea_orm::{ConnectionTrait, DbBackend, Statement};

use crate::errors::{AppError, AppResult};

const DOMAIN_ORIGIN: &str = "DI.ORIGIN";
const DOMAIN_SYMPTOM: &str = crate::wo::closeout_reference_catalog::DOMAIN_SYMPTOMS;
const DOMAIN_REQUEST_TYPE: &str = "DI.REQUEST_TYPE";
const DOMAIN_DISPOSITION: &str = "DI.DISPOSITION";
/// Reasons for sending a request back to its requester for information (COMPANY list).
pub const DOMAIN_RETURN_REASON: &str = "DI.RETURN_REASON";
/// Reasons for deferring a request (COMPANY list).
pub const DOMAIN_DEFERRAL_REASON: &str = "DI.DEFERRAL_REASON";

/// Default request type when callers omit one (seeded Category A code).
pub const DEFAULT_DI_REQUEST_TYPE: &str = "repair";

/// Normalize and validate `origin_type` against published active `DI.ORIGIN` by code.
///
/// Returns the trimmed code as stored on the DI row. Tenant-extended Category B
/// codes are accepted once published; the closed [`crate::di::domain::DiOriginType`]
/// enum is **not** the create-time authority.
pub async fn validate_di_origin_code(db: &impl ConnectionTrait, origin_type: &str) -> AppResult<String> {
    let code = origin_type.trim().to_string();
    if code.is_empty() {
        return Err(AppError::ValidationFailed(vec![
            "GATE_DI_ORIGIN_REQUIRED: Le type d'origine est obligatoire.".into(),
        ]));
    }

    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT rv.id FROM reference_values rv \
             INNER JOIN reference_sets rs ON rs.id = rv.set_id \
             INNER JOIN reference_domains d ON d.id = rs.domain_id \
             WHERE d.code = ? AND rs.status = 'published' \
               AND UPPER(TRIM(rv.code)) = UPPER(TRIM(?)) AND rv.is_active = 1",
            [DOMAIN_ORIGIN.into(), code.clone().into()],
        ))
        .await?;

    if row.is_none() {
        return Err(AppError::ValidationFailed(vec![format!(
            "GATE_DI_ORIGIN_NOT_PUBLISHED: Origine '{code}' introuvable dans le référentiel {DOMAIN_ORIGIN} (valeur publiée active requise)."
        )]));
    }

    Ok(code)
}

/// Normalize and validate `request_type` against published active `DI.REQUEST_TYPE` by code.
pub async fn validate_di_request_type(db: &impl ConnectionTrait, request_type: &str) -> AppResult<String> {
    let code = request_type.trim().to_string();
    if code.is_empty() {
        return Err(AppError::ValidationFailed(vec![
            "GATE_DI_REQUEST_TYPE_REQUIRED: Le type de demande est obligatoire.".into(),
        ]));
    }

    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT rv.id FROM reference_values rv \
             INNER JOIN reference_sets rs ON rs.id = rv.set_id \
             INNER JOIN reference_domains d ON d.id = rs.domain_id \
             WHERE d.code = ? AND rs.status = 'published' \
               AND UPPER(TRIM(rv.code)) = UPPER(TRIM(?)) AND rv.is_active = 1",
            [DOMAIN_REQUEST_TYPE.into(), code.clone().into()],
        ))
        .await?;

    if row.is_none() {
        return Err(AppError::ValidationFailed(vec![format!(
            "GATE_DI_REQUEST_TYPE_NOT_PUBLISHED: Type de demande '{code}' introuvable dans le référentiel {DOMAIN_REQUEST_TYPE} (valeur publiée active requise)."
        )]));
    }

    Ok(code)
}

/// Validate disposition code against published active `DI.DISPOSITION`.
/// If the domain has no published values yet, accepts the code (migration edge).
pub async fn validate_di_disposition(db: &impl ConnectionTrait, disposition_code: &str) -> AppResult<String> {
    let code = disposition_code.trim().to_string();
    if code.is_empty() {
        return Err(AppError::ValidationFailed(vec![
            "GATE_DI_DISPOSITION_REQUIRED: Le code de disposition est obligatoire.".into(),
        ]));
    }

    let any = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT rv.id FROM reference_values rv \
             INNER JOIN reference_sets rs ON rs.id = rv.set_id \
             INNER JOIN reference_domains d ON d.id = rs.domain_id \
             WHERE d.code = ? AND rs.status = 'published' AND rv.is_active = 1 \
             LIMIT 1",
            [DOMAIN_DISPOSITION.into()],
        ))
        .await?;
    if any.is_none() {
        return Ok(code);
    }

    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT rv.id FROM reference_values rv \
             INNER JOIN reference_sets rs ON rs.id = rv.set_id \
             INNER JOIN reference_domains d ON d.id = rs.domain_id \
             WHERE d.code = ? AND rs.status = 'published' \
               AND UPPER(TRIM(rv.code)) = UPPER(TRIM(?)) AND rv.is_active = 1",
            [DOMAIN_DISPOSITION.into(), code.clone().into()],
        ))
        .await?;

    if row.is_none() {
        return Err(AppError::ValidationFailed(vec![format!(
            "GATE_DI_DISPOSITION_NOT_PUBLISHED: Disposition '{code}' introuvable dans le référentiel {DOMAIN_DISPOSITION}."
        )]));
    }

    Ok(code)
}

/// Normalize and validate a review-decision reason (`DI.RETURN_REASON`, `DI.DEFERRAL_REASON`)
/// against the published active values of its list. Returns the trimmed code.
pub async fn validate_di_decision_reason(
    db: &impl ConnectionTrait,
    domain_code: &str,
    reason_code: &str,
) -> AppResult<String> {
    let code = reason_code.trim().to_string();
    if code.is_empty() {
        return Err(AppError::ValidationFailed(vec![
            "GATE_DI_REASON_REQUIRED: Le motif est obligatoire.".into(),
        ]));
    }
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT rv.code FROM reference_values rv \
             INNER JOIN reference_sets rs ON rs.id = rv.set_id \
             INNER JOIN reference_domains d ON d.id = rs.domain_id \
             WHERE d.code = ? AND rs.status = 'published' \
               AND UPPER(TRIM(rv.code)) = UPPER(TRIM(?)) AND rv.is_active = 1 \
             ORDER BY rs.version_no DESC LIMIT 1",
            [domain_code.into(), code.clone().into()],
        ))
        .await?;
    let Some(row) = row else {
        return Err(AppError::ValidationFailed(vec![format!(
            "GATE_DI_REASON_NOT_PUBLISHED: Motif '{code}' introuvable dans le référentiel {domain_code} (valeur publiée active requise)."
        )]));
    };
    // The code as the list stores it (a reason typed in another case is stored canonically).
    let canonical: String = row
        .try_get("", "code")
        .map_err(|e| AppError::Internal(anyhow::anyhow!("decision reason code decode: {e}")))?;
    Ok(canonical.trim().to_string())
}

/// Validate `symptom_code_id` against the published active shared symptom list by id.
pub async fn validate_di_symptom_id(db: &impl ConnectionTrait, symptom_id: i64) -> AppResult<()> {
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT rv.id FROM reference_values rv \
             INNER JOIN reference_sets rs ON rs.id = rv.set_id \
             INNER JOIN reference_domains d ON d.id = rs.domain_id \
             WHERE d.code = ? AND rs.status = 'published' \
               AND rv.id = ? AND rv.is_active = 1",
            [DOMAIN_SYMPTOM.into(), symptom_id.into()],
        ))
        .await?;

    if row.is_none() {
        return Err(AppError::ValidationFailed(vec![format!(
            "GATE_DI_SYMPTOM_NOT_PUBLISHED:id={symptom_id}: Symptôme (id={symptom_id}) introuvable dans le référentiel {DOMAIN_SYMPTOM} (valeur publiée active requise)."
        )]));
    }

    Ok(())
}

/// Require a non-null symptom and validate catalog membership (create path).
pub async fn require_di_symptom_id(db: &impl ConnectionTrait, symptom_code_id: Option<i64>) -> AppResult<i64> {
    let id = symptom_code_id.ok_or_else(|| {
        AppError::ValidationFailed(vec!["GATE_DI_SYMPTOM_REQUIRED: Le symptôme est obligatoire.".into()])
    })?;
    validate_di_symptom_id(db, id).await?;
    Ok(id)
}

/// SQL of the symptom of a request: the one the supervisor kept at triage (its classification),
/// else the one its reporter gave. `request` is the table name or alias of the request row.
///
/// The classification column has no list of its own (older requests may hold a value of another
/// list): it counts only when it belongs to the shared symptom list. A value retired from that
/// list since the triage is still what was validated.
pub(crate) fn request_symptom_sql(request: &str) -> String {
    format!(
        "CASE WHEN {request}.classification_code_id IN (\
              SELECT rv.id FROM reference_values rv \
              INNER JOIN reference_sets rs ON rs.id = rv.set_id \
              INNER JOIN reference_domains d ON d.id = rs.domain_id \
              WHERE d.code = '{DOMAIN_SYMPTOM}') \
         THEN {request}.classification_code_id ELSE {request}.symptom_code_id END"
    )
}

/// Symptom of the request `di_id` (see [`request_symptom_sql`]), if any.
pub async fn request_symptom_id(db: &impl ConnectionTrait, di_id: i64) -> AppResult<Option<i64>> {
    let sql = format!(
        "SELECT {} AS symptom_id FROM intervention_requests ir WHERE ir.id = ?",
        request_symptom_sql("ir")
    );
    let row = db
        .query_one(Statement::from_sql_and_values(DbBackend::Sqlite, sql, [di_id.into()]))
        .await?;
    match row {
        Some(r) => r
            .try_get::<Option<i64>>("", "symptom_id")
            .map_err(|e| AppError::Internal(anyhow::anyhow!("di symptom decode: {e}"))),
        None => Ok(None),
    }
}

/// Resolve a published active symptom id by code (for system-generated DIs).
pub async fn resolve_di_symptom_id_by_code(db: &impl ConnectionTrait, code: &str) -> AppResult<Option<i64>> {
    let code = code.trim();
    if code.is_empty() {
        return Ok(None);
    }
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT rv.id FROM reference_values rv \
             INNER JOIN reference_sets rs ON rs.id = rv.set_id \
             INNER JOIN reference_domains d ON d.id = rs.domain_id \
             WHERE d.code = ? AND rs.status = 'published' \
               AND UPPER(TRIM(rv.code)) = UPPER(TRIM(?)) AND rv.is_active = 1",
            [DOMAIN_SYMPTOM.into(), code.into()],
        ))
        .await?;

    match row {
        Some(r) => {
            Ok(Some(r.try_get::<i64>("", "id").map_err(|e| {
                AppError::Internal(anyhow::anyhow!("di symptom id decode: {e}"))
            })?))
        }
        None => Ok(None),
    }
}

/// Resolve a fallback published symptom for system intake (inspection / PM).
///
/// Prefers an exact code match, then seeded `performance_drop`.
pub async fn resolve_system_di_symptom_id(db: &impl ConnectionTrait, preferred_code: &str) -> AppResult<i64> {
    if let Some(id) = resolve_di_symptom_id_by_code(db, preferred_code).await? {
        return Ok(id);
    }
    if let Some(id) = resolve_di_symptom_id_by_code(db, "performance_drop").await? {
        return Ok(id);
    }
    Err(AppError::ValidationFailed(vec![format!(
        "GATE_DI_SYSTEM_SYMPTOM_MISSING: Aucun symptôme publié actif dans {DOMAIN_SYMPTOM} pour l'intake système."
    )]))
}

#[cfg(test)]
mod tests {
    use sea_orm::{ConnectionTrait, DbBackend, Statement};

    use super::*;

    async fn setup() -> sea_orm::DatabaseConnection {
        crate::db::test_db::seeded().await
    }

    async fn symptom_id(db: &sea_orm::DatabaseConnection, code: &str) -> i64 {
        resolve_di_symptom_id_by_code(db, code)
            .await
            .expect("lookup")
            .expect("seeded symptom")
    }

    #[tokio::test]
    async fn valid_origin_and_symptom_succeed() {
        let db = setup().await;
        let origin = validate_di_origin_code(&db, "operator").await.expect("origin");
        assert_eq!(origin, "operator");
        let sid = symptom_id(&db, "vibration").await;
        require_di_symptom_id(&db, Some(sid)).await.expect("symptom");
    }

    #[tokio::test]
    async fn unknown_origin_fails() {
        let db = setup().await;
        let err = validate_di_origin_code(&db, "not-a-real-origin")
            .await
            .expect_err("must fail");
        assert!(matches!(err, AppError::ValidationFailed(_)));
    }

    #[tokio::test]
    async fn unknown_symptom_id_fails() {
        let db = setup().await;
        let err = validate_di_symptom_id(&db, 9_999_999).await.expect_err("must fail");
        assert!(matches!(err, AppError::ValidationFailed(_)));
    }

    #[tokio::test]
    async fn null_symptom_fails_on_require() {
        let db = setup().await;
        let err = require_di_symptom_id(&db, None).await.expect_err("must fail");
        assert!(matches!(err, AppError::ValidationFailed(_)));
    }

    #[tokio::test]
    async fn decision_reasons_are_seeded_and_validated() {
        let db = setup().await;
        for (domain, code) in [
            (DOMAIN_RETURN_REASON, "unclear_description"),
            (DOMAIN_DEFERRAL_REASON, "awaiting_parts"),
        ] {
            let ok = validate_di_decision_reason(&db, domain, &format!(" {code} "))
                .await
                .expect("seeded reason accepted");
            assert_eq!(ok, code);
            // Another case is accepted and stored as the list writes it.
            let upper = validate_di_decision_reason(&db, domain, &code.to_uppercase())
                .await
                .expect("case-insensitive match");
            assert_eq!(upper, code);
            let err = validate_di_decision_reason(&db, domain, "not-a-reason")
                .await
                .expect_err("unknown reason refused");
            assert!(matches!(err, AppError::ValidationFailed(_)));
            let err = validate_di_decision_reason(&db, domain, "  ")
                .await
                .expect_err("empty reason refused");
            assert!(matches!(err, AppError::ValidationFailed(_)));
        }
        // Both lists are the company's: listed and editable in Données de référence.
        let rows = db
            .query_all(Statement::from_string(
                DbBackend::Sqlite,
                "SELECT code, audience FROM reference_domains \
                  WHERE code IN ('DI.RETURN_REASON', 'DI.DEFERRAL_REASON') ORDER BY code"
                    .to_string(),
            ))
            .await
            .expect("domains");
        let audiences: Vec<(String, String)> = rows
            .iter()
            .map(|r| (r.try_get("", "code").unwrap(), r.try_get("", "audience").unwrap()))
            .collect();
        assert_eq!(
            audiences,
            vec![
                ("DI.DEFERRAL_REASON".to_string(), "company".to_string()),
                ("DI.RETURN_REASON".to_string(), "company".to_string()),
            ]
        );
    }

    #[tokio::test]
    async fn tenant_style_origin_accepted_when_published() {
        let db = setup().await;
        // Insert an extra published origin (Category B open catalog).
        db.execute(Statement::from_string(
            DbBackend::Sqlite,
            "INSERT INTO reference_values (entity_sync_id, set_id, parent_id, code, label, description, sort_order, color_hex, icon_name, \
              semantic_tag, external_code, is_active, metadata_json) \
             SELECT 'test-rv-di-origin-contractor', rs.id, NULL, 'contractor', 'Sous-traitant', NULL, 99, NULL, NULL, \
                    'di_origin', NULL, 1, '{}' \
               FROM reference_domains d \
               JOIN reference_sets rs ON rs.domain_id = d.id AND rs.status = 'published' \
              WHERE d.code = 'DI.ORIGIN'"
                .to_string(),
        ))
        .await
        .expect("insert tenant origin");

        let code = validate_di_origin_code(&db, "contractor")
            .await
            .expect("Category B code must be accepted");
        assert_eq!(code, "contractor");
    }
}
