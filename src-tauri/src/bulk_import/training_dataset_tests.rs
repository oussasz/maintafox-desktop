//! The training dataset (`docs/training/dataset`): every file loads through the app's own import
//! pipeline, in the order of `docs/training/CHARGER-LE-JEU-DE-DONNEES.md`, with no blocking problem.
//!
//! The files are the ones a trainer hands out, read with `include_str!`: if an importer changes a
//! column or a rule, this test fails and the dataset gets fixed with it.

#[cfg(test)]
mod tests {
    use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement};

    use crate::bulk_import::{self, CreateInput};

    const ORG: &str = include_str!("../../../docs/training/dataset/01-organisation.csv");
    const PERSONNEL: &str = include_str!("../../../docs/training/dataset/02-personnel.csv");
    const TEAMS: &str = include_str!("../../../docs/training/dataset/03-equipes.csv");
    const MEMBERS: &str = include_str!("../../../docs/training/dataset/04-membres-equipes.csv");
    const SUPPLIERS: &str = include_str!("../../../docs/training/dataset/05-fournisseurs.csv");
    const ARTICLES: &str = include_str!("../../../docs/training/dataset/06-articles.csv");
    const STOCK: &str = include_str!("../../../docs/training/dataset/07-stock-initial.csv");
    const EQUIPMENT: &str = include_str!("../../../docs/training/dataset/08-equipements.csv");
    const METERS: &str = include_str!("../../../docs/training/dataset/09-compteurs.csv");
    const SPARES: &str = include_str!("../../../docs/training/dataset/10-pieces-par-equipement.csv");
    const PLANS: &str = include_str!("../../../docs/training/dataset/11-plans-preventifs.csv");
    const TASKS: &str = include_str!("../../../docs/training/dataset/12-taches-des-plans.csv");
    const HISTORY: &str = include_str!("../../../docs/training/dataset/13-historique-ot.csv");

    /// Data lines of a file (the header line is not counted).
    fn rows(csv: &str) -> i64 {
        csv.lines().skip(1).filter(|l| !l.trim().is_empty()).count() as i64
    }

    async fn count(db: &DatabaseConnection, sql: &str) -> i64 {
        db.query_one(Statement::from_string(DbBackend::Sqlite, sql.to_string()))
            .await
            .expect("query")
            .expect("row")
            .try_get("", "n")
            .expect("n")
    }

    async fn trust_this_device(db: &DatabaseConnection, user_id: i32) {
        let fingerprint = crate::auth::device::derive_device_fingerprint().unwrap_or_else(|_| "unknown".to_string());
        crate::auth::device::register_device_trust(db, user_id, &fingerprint, None)
            .await
            .expect("trust register");
    }

    /// Stages, checks and applies one file; fails with the problems named when a row is refused.
    async fn load(db: &DatabaseConnection, entity: &str, csv: &str) -> bulk_import::ApplyResult {
        let batch = bulk_import::create_batch(
            db,
            CreateInput {
                entity: entity.to_string(),
                filename: format!("{entity}.csv"),
                source_sha256: "0".repeat(64),
                source_kind: "csv".to_string(),
                file_content: csv.as_bytes().to_vec(),
            },
            Some(1),
        )
        .await
        .unwrap_or_else(|e| panic!("{entity}: batch refused: {e:?}"));
        let preview = bulk_import::get_preview(db, batch.id).await.expect("preview");
        let problems: Vec<String> = preview
            .rows
            .iter()
            .filter(|r| r.status == "error")
            .map(|r| format!("ligne {}: {:?}", r.row_no, r.messages))
            .collect();
        assert!(problems.is_empty(), "{entity}: lignes refusées: {problems:#?}");
        assert!(
            batch.ignored_columns.is_empty(),
            "{entity}: colonnes ignorées: {:?}",
            batch.ignored_columns
        );
        let res = bulk_import::apply_batch(db, batch.id, 1)
            .await
            .unwrap_or_else(|e| panic!("{entity}: apply refused: {e:?}"));
        assert_eq!(res.failed, 0, "{entity}: lignes en échec à l'application");
        res
    }

    async fn load_checked(db: &DatabaseConnection, entity: &str, csv: &str) {
        let res = load(db, entity, csv).await;
        assert_eq!(
            res.created + res.updated + res.skipped,
            rows(csv),
            "{entity}: toutes les lignes sont traitées"
        );
    }

    #[tokio::test]
    async fn the_training_dataset_loads_in_order_without_a_blocking_problem() {
        // The organisation model the trainer sets up first: Site (root) > Zone, published.
        let db = crate::bulk_import::org_tree_tests::tests::setup().await;
        trust_this_device(&db, 1).await;
        // The failure modes, causes and other close-out lists every PC fills at start-up.
        crate::reference::system_catalog_integrity::ensure_system_reference_catalog_integrity(&db)
            .await
            .expect("catalogues de référence");

        load_checked(&db, "org_tree", ORG).await;

        // Personnel has its own importer (comma-separated file).
        let batch = crate::personnel::import::create_import_batch(
            &db,
            crate::personnel::import::PersonnelImportCreateInput {
                filename: "02-personnel.csv".into(),
                source_sha256: "personnel-training".into(),
                source_kind: "csv".into(),
                mode: "CreateAndUpdate".into(),
                file_content: PERSONNEL.as_bytes().to_vec(),
            },
            Some(1),
        )
        .await
        .expect("personnel batch");
        assert_eq!(batch.error_rows, 0, "personnel: lignes refusées");
        let applied = crate::personnel::import::apply_import_batch(&db, batch.id, Some(1))
            .await
            .expect("personnel apply");
        assert_eq!(applied.created, rows(PERSONNEL));

        load_checked(&db, "team", TEAMS).await;
        load_checked(&db, "team_member", MEMBERS).await;
        load_checked(&db, "stock_supplier", SUPPLIERS).await;
        load_checked(&db, "stock_article", ARTICLES).await;
        load_checked(&db, "stock_opening", STOCK).await;

        // Equipment has its own importer (comma-separated file, classes from the reference list).
        crate::assets::taxonomy_reference::sync_equipment_classes_from_published_reference(&db)
            .await
            .expect("classes");
        let eq_batch = crate::assets::import::create_import_batch(&db, "08-equipements.csv", &"e".repeat(64), Some(1))
            .await
            .expect("equipment batch");
        crate::assets::import::parse_and_stage_csv(&db, eq_batch.id, EQUIPMENT.as_bytes())
            .await
            .expect("equipment stage");
        let validated = crate::assets::import::validate_import_batch(&db, eq_batch.id, Some(1))
            .await
            .expect("equipment validate");
        assert_eq!(validated.error_rows, 0, "équipements: lignes refusées");
        let policy = crate::assets::import::ApplyPolicy {
            include_warnings: true,
            external_system_code: None,
        };
        let eq = crate::assets::import::apply_import_batch(&db, eq_batch.id, &policy, Some(1))
            .await
            .expect("equipment apply");
        assert_eq!(eq.created, rows(EQUIPMENT), "équipements créés");

        load_checked(&db, "equipment_meter", METERS).await;
        load_checked(&db, "equipment_spare_part", SPARES).await;
        load_checked(&db, "pm_plan", PLANS).await;
        load_checked(&db, "pm_task", TASKS).await;
        load_checked(&db, "wo_history", HISTORY).await;

        // What a trainee sees afterwards.
        assert_eq!(count(&db, "SELECT COUNT(*) AS n FROM equipment").await, rows(EQUIPMENT));
        assert_eq!(count(&db, "SELECT COUNT(*) AS n FROM articles").await, rows(ARTICLES));
        assert_eq!(
            count(&db, "SELECT COUNT(*) AS n FROM wo_history_records").await,
            rows(HISTORY)
        );
        // Only the lines declared "défaillance: oui" feed the failure records (MTBF, availability).
        let failures = HISTORY
            .lines()
            .skip(1)
            .filter(|l| l.split(';').nth(3) == Some("oui"))
            .count() as i64;
        assert!(failures >= 15, "enough real failures for MTBF: {failures}");
        assert_eq!(
            count(
                &db,
                "SELECT COUNT(*) AS n FROM failure_events WHERE source_type = 'history_record'"
            )
            .await,
            failures
        );
    }

    #[test]
    fn the_dataset_files_have_one_header_and_a_consistent_column_count() {
        for (name, csv, delimiter) in [
            ("org", ORG, ';'),
            ("personnel", PERSONNEL, ','),
            ("teams", TEAMS, ';'),
            ("members", MEMBERS, ';'),
            ("suppliers", SUPPLIERS, ';'),
            ("articles", ARTICLES, ';'),
            ("stock", STOCK, ';'),
            ("equipment", EQUIPMENT, ','),
            ("meters", METERS, ';'),
            ("spares", SPARES, ';'),
            ("plans", PLANS, ';'),
            ("tasks", TASKS, ';'),
            ("history", HISTORY, ';'),
        ] {
            let mut lines = csv.lines().filter(|l| !l.trim().is_empty());
            let width = lines.next().expect("header").split(delimiter).count();
            for (i, line) in lines.enumerate() {
                assert_eq!(line.split(delimiter).count(), width, "{name}: ligne {}", i + 2);
            }
        }
    }
}
