//! The safety rules no site rule may lift (owner decision 2026-12-24): with every switch of
//! Paramètres › Règles de travail on, an isolation and its removal are still verified by a second
//! person, a forced lock removal still involves two people besides the applier, and an order that
//! requires a permit still starts only with it. The fifth one, a person's own missing qualification,
//! is in `qualification::hook_tests`.

use super::tests::{
    action, add_isolation, advance_to_issued, assigned_wo_requiring_permit, create_permit, insert_equipment,
    set_status, setup, start, take_off, user_with, APPLIER, VERIFIER,
};
use crate::errors::AppError;
use crate::permit::domain::{ContactAttempt, PermitForcedRemovalInput};
use crate::permit::queries;
use crate::rbac::permissions::PTW_CLOSE;
use crate::settings::site_rule_tests::every_rule_on;

fn refused(res: Result<impl std::fmt::Debug, AppError>, needle: &str) {
    let err = format!("{:?}", res.expect_err(needle));
    assert!(err.contains(needle), "expected {needle}, got {err}");
}

#[tokio::test]
async fn no_site_rule_lifts_the_isolation_lock_and_start_rules() {
    let db = setup().await;
    let asset = insert_equipment(&db, "EQ-LOCKED").await;
    every_rule_on(&db).await;

    // The barrier itself: no start without the permit.
    let (wo_id, rv) = assigned_wo_requiring_permit(&db, asset).await;
    refused(start(&db, wo_id, rv).await, "PERMIT_REQUIRED_TO_START");

    // The isolation, verified by a second person.
    let wp = advance_to_issued(&db, create_permit(&db, "loto", asset).await).await;
    let iso = add_isolation(&db, wp.id, "MCC-1").await;
    refused(set_status(&db, &wp, "active").await, "LOTO_NOT_VERIFIED");
    let applied = queries::apply_permit_isolation(&db, action(&iso), APPLIER)
        .await
        .expect("apply");
    refused(
        queries::verify_permit_isolation(&db, action(&applied), APPLIER).await,
        "Two-person rule",
    );
    let iso = queries::verify_permit_isolation(&db, action(&applied), VERIFIER)
        .await
        .expect("second person");
    set_status(&db, &wp, "active").await.expect("activate");

    // Someone else's lock, taken off by force: never by one person.
    let authoriser = user_with(&db, "locked-chef", &[PTW_CLOSE]).await;
    let method = crate::permit::contact_methods::list_contact_methods(&db)
        .await
        .expect("methods")[0]
        .code
        .clone();
    let forced = |remover: i64| PermitForcedRemovalInput {
        isolation_id: iso.id,
        expected_row_version: iso.row_version,
        removed_by_id: remover,
        reason: "Fin de poste, travailleur parti sans retirer son cadenas".into(),
        worker_absent_attested: true,
        contact_attempts: vec![ContactAttempt {
            at: (chrono::Utc::now() - chrono::Duration::minutes(30)).to_rfc3339(),
            method: method.clone(),
            result: "Pas de réponse, messagerie".into(),
        }],
    };
    refused(
        queries::force_permit_isolation_removal(&db, forced(authoriser), authoriser).await,
        "PERMIT_FORCED_REMOVAL_AUTHORISER_IS_REMOVER",
    );
    refused(
        queries::force_permit_isolation_removal(&db, forced(VERIFIER), APPLIER).await,
        "PERMIT_FORCED_REMOVAL_AUTHORISER_IS_APPLIER",
    );

    // The removal, verified by someone other than who took the lock off.
    let iso = take_off(&db, &iso).await;
    refused(
        queries::verify_permit_isolation_removal(&db, action(&iso), APPLIER).await,
        "Two-person rule",
    );
}
