//! Every source module the application writes on a notification event (built from a
//! `NotificationEventInput`, a watcher `Candidate` or an SQL insert) is either mapped in the
//! `notification_events` polymorphic source map (`row_spec`, `source_record_id`) or kept on the PC
//! on purpose. An unmapped module makes the event impossible to stage, retried on every capture
//! round: found twice before launch (`system`, the phone-enrolment notice; `inventory_count_lines`,
//! the recount notice). The application's (non-test) source is scanned, as for the audit target
//! types (`audit_targets_tests`).

use std::collections::BTreeSet;
use std::path::Path;

use super::audit_targets_tests::{construction_body, source_files};
use crate::sync::row_spec::{row_spec, RefTarget};

/// Files that build a notification event with a source module chosen at run time. Every
/// `source_module: "…"` literal in such a file is counted as written (the candidates and routes it
/// picks from), plus the modules listed here that the file cannot show as such a literal.
const DYNAMIC_SITES: &[(&str, &[&str], &str)] = &[
    (
        "notifications/watchers.rs",
        &[],
        "builds the event from a watcher `Candidate` (its constructions, here and elsewhere, are scanned)",
    ),
    (
        "settings/received_notice.rs",
        &[],
        "the module of the received rule's notice (routes name it as a literal)",
    ),
    (
        "inventory/count_four_eyes.rs",
        &["inventory_count_lines"],
        "device_notice: the module of its source, or `inventory`",
    ),
    (
        "wo/retired_equipment_review.rs",
        &[],
        "a watcher `Candidate` for `work_orders` or `di`, both literals in the expression",
    ),
];

/// SQL inserts whose source module is a bound parameter (fed by the scanned constructions).
const SQL_BIND_SITES: &[&str] = &["notifications/emitter.rs"];

/// Modules written but deliberately not sent, with the reason.
const KEPT_ON_PC: &[(&str, &str)] = &[(
    "pm_plan",
    "settings::received_notice: the pm_concurrent_versions safety notice, kept on the PC by the notification_events row filter",
)];

struct Scan {
    written: BTreeSet<String>,
    dynamic_files: BTreeSet<String>,
    sql_bind_files: BTreeSet<String>,
}

/// String literals in a source module expression (`"work_orders"`, `if wo { "work_orders" } else { "di" }`).
fn literals(text: &str) -> Vec<String> {
    let lit = regex::Regex::new(r#""([A-Za-z0-9_]+)""#).expect("regex");
    lit.captures_iter(text).map(|c| c[1].to_string()).collect()
}

fn scan_notification_sources() -> Scan {
    let construct = regex::Regex::new(r"\b(?:NotificationEventInput|Candidate)\s*\{").expect("regex");
    // A field of the literal starts after whitespace, `{` or `,`; its value runs to the end of the line.
    let field = regex::Regex::new(r"(?m)(?:^|[\s{,])source_module\s*(?::\s*(?P<val>[^\n]*?)\s*,?\s*$|(?P<short>[,}]))")
        .expect("regex");
    let plain = regex::Regex::new(
        r#"^(?:"[A-Za-z0-9_]+"(?:\.into\(\)|\.to_string\(\)|\.to_owned\(\))?|String::from\("[A-Za-z0-9_]+"\))$"#,
    )
    .expect("regex");
    let anywhere = regex::Regex::new(r#"\bsource_module\s*:\s*"([A-Za-z0-9_]+)""#).expect("regex");
    let insert =
        regex::Regex::new(r"(?s)INTO\s+notification_events\s*\((?P<cols>[^)]*)\)[\s\\]*VALUES\s*\((?P<vals>[^)]*)\)")
            .expect("regex");
    let test_module = regex::Regex::new(r"#\[cfg\(test\)\]\s*mod\s+\w+\s*\{").expect("regex");

    let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut files = Vec::new();
    source_files(&src, &mut files);
    let mut scan = Scan {
        written: BTreeSet::new(),
        dynamic_files: BTreeSet::new(),
        sql_bind_files: BTreeSet::new(),
    };
    for file in files {
        let text = std::fs::read_to_string(&file).expect("read source");
        let text = test_module.split(&text).next().unwrap_or_default();
        let relative = file
            .strip_prefix(&src)
            .unwrap_or(&file)
            .to_string_lossy()
            .replace('\\', "/");
        for m in construct.find_iter(text) {
            if text[..m.start()].ends_with("struct ") {
                continue;
            }
            for c in field.captures_iter(construction_body(&text[m.end()..])) {
                let value = c.name("val").map(|v| v.as_str().trim()).unwrap_or_default();
                scan.written.extend(literals(value));
                if c.name("short").is_some() || !plain.is_match(value) {
                    scan.dynamic_files.insert(relative.clone());
                }
            }
        }
        if scan.dynamic_files.contains(&relative) {
            scan.written
                .extend(anywhere.captures_iter(text).map(|c| c[1].to_string()));
        }
        for c in insert.captures_iter(text) {
            let clean = |s: &str| s.replace("\\\n", " ");
            let cols: Vec<String> = clean(&c["cols"]).split(',').map(|s| s.trim().to_string()).collect();
            let vals: Vec<String> = clean(&c["vals"]).split(',').map(|s| s.trim().to_string()).collect();
            let Some(i) = cols.iter().position(|col| col == "source_module") else {
                continue;
            };
            match vals.get(i).map(String::as_str) {
                Some(v) if v.len() > 2 && v.starts_with('\'') && v.ends_with('\'') => {
                    scan.written.insert(v.trim_matches('\'').to_string());
                }
                _ => {
                    scan.sql_bind_files.insert(relative.clone());
                }
            }
        }
    }
    for (_, extra, _) in DYNAMIC_SITES {
        scan.written.extend(extra.iter().map(|t| (*t).to_string()));
    }
    scan
}

fn mapped_modules() -> BTreeSet<String> {
    let spec = row_spec("notification_events").expect("notification_events is synchronised");
    spec.refs
        .iter()
        .filter(|r| r.column == "source_record_id")
        .flat_map(|r| match r.target {
            RefTarget::Poly { targets, .. } => targets.iter().map(|(t, _)| (*t).to_string()).collect::<Vec<_>>(),
            _ => Vec::new(),
        })
        .collect()
}

#[test]
fn every_written_notification_source_module_is_sent_or_kept_on_purpose() {
    let scan = scan_notification_sources();
    for expected in [
        "system",
        "inventory_count_lines",
        "finance_budget",
        "notifications",
        "work_orders",
    ] {
        assert!(
            scan.written.contains(expected),
            "the source scan finds the notification sources ({expected}): {:?}",
            scan.written
        );
    }
    let unknown: Vec<&String> = scan
        .dynamic_files
        .iter()
        .filter(|f| !DYNAMIC_SITES.iter().any(|(k, _, _)| k == &f.as_str()))
        .collect();
    assert!(
        unknown.is_empty(),
        "notification events built with a source module set at run time in files not listed in \
         DYNAMIC_SITES: {unknown:?}. List the file with every module it can write (each must be mapped \
         for sync or kept on purpose)"
    );
    for (file, _, what) in DYNAMIC_SITES {
        assert!(
            scan.dynamic_files.contains(*file),
            "{file} ({what}) no longer sets a source module at run time: remove it from DYNAMIC_SITES"
        );
    }
    let unknown_sql: Vec<&String> = scan
        .sql_bind_files
        .iter()
        .filter(|f| !SQL_BIND_SITES.contains(&f.as_str()))
        .collect();
    assert!(
        unknown_sql.is_empty(),
        "notification_events inserted with a bound source module outside SQL_BIND_SITES: {unknown_sql:?}"
    );

    let mapped = mapped_modules();
    let unhandled: Vec<&String> = scan
        .written
        .iter()
        .filter(|m| !mapped.contains(*m) && !KEPT_ON_PC.iter().any(|(k, _)| k == m))
        .collect();
    assert!(
        unhandled.is_empty(),
        "notification source modules written but neither mapped for sync (row_spec, notification_events \
         source_record_id) nor kept on purpose: {unhandled:?}"
    );
    for (kept, why) in KEPT_ON_PC {
        assert!(
            !mapped.contains(*kept),
            "{kept} ({why}) is mapped now: remove it from KEPT_ON_PC"
        );
        assert!(
            scan.written.contains(*kept),
            "{kept} ({why}) is no longer written: remove it from KEPT_ON_PC"
        );
    }
}
