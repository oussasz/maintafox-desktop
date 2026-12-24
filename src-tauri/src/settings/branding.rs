//! Tenant document branding assets (logo) under `app_data_dir/tenant_branding/`.
//!
//! Preview bytes are served via IPC as base64 — same pattern as personnel/asset photos
//! (avoid `convertFileSrc` / asset-protocol WebView edge cases).

use std::path::{Path, PathBuf};

use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use sea_orm::DatabaseConnection;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::errors::{AppError, AppResult};

use super::{get_setting, set_setting};

pub const DOCUMENT_HEADER_SETTING_KEY: &str = "documents.default_header";
pub const DOCUMENT_HEADER_SCOPE: &str = "tenant";
pub(crate) const BRANDING_DIR: &str = "tenant_branding";
const MAX_FILE_BYTES: u64 = 5 * 1024 * 1024; // 5 MB

/// Inline logo preview for the webview (`data:` URL).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DocumentBrandingLogoPreview {
    pub mime_type: String,
    pub data_base64: String,
    pub relative_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DocumentBrandingLogoUploadResult {
    pub relative_path: String,
    pub mime_type: String,
    pub data_base64: String,
}

fn extension_mime(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_string_lossy().to_ascii_lowercase();
    match ext.as_str() {
        "jpg" | "jpeg" => Some("image/jpeg"),
        "png" => Some("image/png"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        _ => None,
    }
}

fn ensure_path_under_app_data(file: &Path, app_data_dir: &Path) -> AppResult<()> {
    let root = app_data_dir
        .canonicalize()
        .map_err(|e| AppError::Internal(anyhow::anyhow!("canonicalize app_data_dir: {e}")))?;
    let abs = file.canonicalize().map_err(|e| {
        AppError::ValidationFailed(vec![format!(
            "GATE_SET_LOGO_UNREADABLE: Impossible de résoudre le chemin logo : {e}"
        )])
    })?;
    if !abs.starts_with(&root) {
        return Err(AppError::ValidationFailed(vec![
            "GATE_SET_LOGO_PATH_OUTSIDE: Chemin logo hors du répertoire de données de l'application.".into(),
        ]));
    }
    Ok(())
}

fn empty_header_value() -> Value {
    json!({
        "version": 1,
        "content_json": { "type": "doc", "content": [{ "type": "paragraph" }] },
        "html": "",
        "logo_relative_path": Value::Null
    })
}

fn parse_header_value(raw: &str) -> Value {
    match serde_json::from_str::<Value>(raw) {
        Ok(Value::Object(map)) => Value::Object(map),
        _ => empty_header_value(),
    }
}

async fn load_header_json(db: &DatabaseConnection) -> AppResult<Value> {
    let row = get_setting(db, DOCUMENT_HEADER_SETTING_KEY, DOCUMENT_HEADER_SCOPE).await?;
    Ok(match row {
        Some(s) => parse_header_value(&s.setting_value_json),
        None => empty_header_value(),
    })
}

/// The logo of the header is set only by the upload / clear commands (which manage the file):
/// a header saved from the editor keeps the stored `logo_relative_path`, whatever it carries.
pub async fn keep_stored_logo(db: &DatabaseConnection, value_json: &str) -> AppResult<String> {
    let mut incoming = parse_header_value(value_json);
    let stored = load_header_json(db).await?;
    let logo = stored.get("logo_relative_path").cloned().unwrap_or(Value::Null);
    if let Some(obj) = incoming.as_object_mut() {
        obj.insert("logo_relative_path".into(), logo);
    }
    Ok(serde_json::to_string(&incoming)?)
}

async fn persist_header_json(
    db: &DatabaseConnection,
    value: &Value,
    changed_by_id: i32,
    summary: &str,
) -> AppResult<()> {
    let value_json = serde_json::to_string(value)
        .map_err(|e| AppError::ValidationFailed(vec![format!("Invalid header JSON: {e}")]))?;
    set_setting(
        db,
        DOCUMENT_HEADER_SETTING_KEY,
        DOCUMENT_HEADER_SCOPE,
        &value_json,
        Some(changed_by_id),
        summary,
    )
    .await
}

fn branding_dir(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join(BRANDING_DIR)
}

fn resolve_logo_path(app_data_dir: &Path, relative: &str) -> AppResult<PathBuf> {
    let rel = relative.replace('\\', "/");
    if rel.is_empty() || rel.contains("..") || Path::new(&rel).is_absolute() {
        return Err(AppError::ValidationFailed(vec![
            "GATE_SET_LOGO_PATH_INVALID: Chemin relatif de logo invalide.".into(),
        ]));
    }
    let abs = app_data_dir.join(&rel);
    // Parent must exist for canonicalize; create check uses starts_with after write.
    if abs.exists() {
        ensure_path_under_app_data(&abs, app_data_dir)?;
    } else {
        let parent = abs.parent().unwrap_or(app_data_dir);
        let parent_canon = parent.canonicalize().map_err(|e| {
            AppError::ValidationFailed(vec![format!(
                "GATE_SET_LOGO_UNREADABLE: Impossible de résoudre le dossier logo : {e}"
            )])
        })?;
        let root = app_data_dir
            .canonicalize()
            .map_err(|e| AppError::Internal(anyhow::anyhow!("canonicalize app_data_dir: {e}")))?;
        if !parent_canon.starts_with(&root) {
            return Err(AppError::ValidationFailed(vec![
                "GATE_SET_LOGO_PATH_OUTSIDE: Chemin logo hors du répertoire de données de l'application.".into(),
            ]));
        }
    }
    Ok(abs)
}

fn read_preview_bytes(abs: &Path) -> AppResult<(String, String)> {
    let mime = extension_mime(abs).ok_or_else(|| {
        AppError::ValidationFailed(vec![
            "GATE_SET_LOGO_TYPE_INVALID: Type d'image non autorisé. Utilisez png, jpg, jpeg, webp ou gif.".into(),
        ])
    })?;
    let bytes = std::fs::read(abs).map_err(|e| {
        AppError::ValidationFailed(vec![format!(
            "GATE_SET_LOGO_UNREADABLE: Impossible de lire le fichier logo : {e}"
        )])
    })?;
    if bytes.len() as u64 > MAX_FILE_BYTES {
        return Err(AppError::ValidationFailed(vec![format!(
            "GATE_SET_LOGO_TOO_LARGE:max_mb={}: Le logo dépasse la limite de taille.",
            MAX_FILE_BYTES / (1024 * 1024)
        )]));
    }
    Ok((mime.to_string(), B64.encode(bytes)))
}

fn remove_logo_files(app_data_dir: &Path) {
    let dir = branding_dir(app_data_dir);
    if !dir.exists() {
        return;
    }
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_file() {
                let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
                if name.starts_with("logo.") {
                    let _ = std::fs::remove_file(&path);
                }
            }
        }
    }
}

/// Upload / replace the tenant document branding logo and persist `logo_relative_path`.
pub async fn upload_document_branding_logo(
    db: &DatabaseConnection,
    app_data_dir: &Path,
    source_path: &str,
    changed_by_id: i32,
) -> AppResult<DocumentBrandingLogoUploadResult> {
    let src = Path::new(source_path);
    let Some(mime) = extension_mime(src) else {
        return Err(AppError::ValidationFailed(vec![
            "GATE_SET_LOGO_TYPE_INVALID: Type d'image non autorisé. Utilisez png, jpg, jpeg, webp ou gif.".into(),
        ]));
    };

    let meta = std::fs::metadata(src).map_err(|e| {
        AppError::ValidationFailed(vec![format!(
            "GATE_SET_LOGO_UNREADABLE: Impossible de lire le fichier source : {e}"
        )])
    })?;
    if !meta.is_file() {
        return Err(AppError::ValidationFailed(vec![
            "GATE_SET_LOGO_NOT_A_FILE: Le chemin source n'est pas un fichier.".into(),
        ]));
    }
    if meta.len() > MAX_FILE_BYTES {
        return Err(AppError::ValidationFailed(vec![format!(
            "GATE_SET_LOGO_TOO_LARGE:max_mb={}: Le fichier dépasse la limite de {} Mo.",
            MAX_FILE_BYTES / (1024 * 1024),
            MAX_FILE_BYTES / (1024 * 1024)
        )]));
    }

    let ext = src
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("png")
        .to_ascii_lowercase();
    let safe_ext = if matches!(ext.as_str(), "jpg" | "jpeg" | "png" | "webp" | "gif") {
        ext
    } else {
        "png".into()
    };

    let dir = branding_dir(app_data_dir);
    std::fs::create_dir_all(&dir)
        .map_err(|e| AppError::Internal(anyhow::anyhow!("create tenant_branding dir: {e}")))?;

    remove_logo_files(app_data_dir);

    let relative = format!("{BRANDING_DIR}/logo.{safe_ext}");
    let absolute = app_data_dir.join(&relative);
    let bytes = std::fs::read(src).map_err(|e| {
        AppError::ValidationFailed(vec![format!(
            "GATE_SET_LOGO_UNREADABLE: Impossible de lire le fichier : {e}"
        )])
    })?;
    std::fs::write(&absolute, &bytes).map_err(|e| AppError::Internal(anyhow::anyhow!("write logo file: {e}")))?;

    let mut header = load_header_json(db).await?;
    if let Some(obj) = header.as_object_mut() {
        obj.insert("logo_relative_path".into(), Value::String(relative.clone()));
        obj.entry("version").or_insert(json!(1));
    }
    persist_header_json(db, &header, changed_by_id, "Document branding logo uploaded").await?;

    Ok(DocumentBrandingLogoUploadResult {
        relative_path: relative,
        mime_type: mime.to_string(),
        data_base64: B64.encode(bytes),
    })
}

/// Clear the tenant document branding logo file and null `logo_relative_path`.
pub async fn clear_document_branding_logo(
    db: &DatabaseConnection,
    app_data_dir: &Path,
    changed_by_id: i32,
) -> AppResult<()> {
    let mut header = load_header_json(db).await?;
    let previous = header
        .get("logo_relative_path")
        .and_then(|v| v.as_str())
        .map(str::to_string);

    if let Some(rel) = previous {
        if let Ok(abs) = resolve_logo_path(app_data_dir, &rel) {
            if abs.exists() {
                let _ = std::fs::remove_file(&abs);
            }
        }
    }

    remove_logo_files(app_data_dir);

    if let Some(obj) = header.as_object_mut() {
        obj.insert("logo_relative_path".into(), Value::Null);
    }
    persist_header_json(db, &header, changed_by_id, "Document branding logo cleared").await
}

/// Read the current document branding logo for inline preview.
pub async fn read_document_branding_logo_preview(
    db: &DatabaseConnection,
    app_data_dir: &Path,
) -> AppResult<Option<DocumentBrandingLogoPreview>> {
    let header = load_header_json(db).await?;
    let Some(rel) = header
        .get("logo_relative_path")
        .and_then(|v| v.as_str())
        .map(str::to_string)
    else {
        return Ok(None);
    };
    if rel.trim().is_empty() {
        return Ok(None);
    }

    let abs = match resolve_logo_path(app_data_dir, &rel) {
        Ok(p) => p,
        Err(_) => return Ok(None),
    };
    if !abs.exists() {
        return Ok(None);
    }

    let (mime_type, data_base64) = read_preview_bytes(&abs)?;
    Ok(Some(DocumentBrandingLogoPreview {
        mime_type,
        data_base64,
        relative_path: rel,
    }))
}

// ── The company's logo (side menu, printed documents) ───────────────────────────────────────────

/// Tenant setting that holds the company's logo. The picture is inside the value, so it reaches
/// every PC with the settings (a file under `tenant_branding/` stays on the PC that chose it).
/// JSON `null`: no logo, the side menu shows Maintafox's.
pub const COMPANY_LOGO_SETTING_KEY: &str = "company.logo";
const COMPANY_LOGO_SCOPE: &str = "tenant";
/// The screen trims and shrinks the chosen picture below these limits
/// (`src/lib/company-logo-image.ts`); a larger one did not come from it.
const COMPANY_LOGO_MAX_BYTES: usize = 150_000;
const COMPANY_LOGO_MAX_WIDTH: u32 = 600;
const COMPANY_LOGO_MAX_HEIGHT: u32 = 240;

/// What the side menu, navy, shows of the logo.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum LogoMenuStyle {
    /// The logo in its own colours.
    Original,
    /// Its white version.
    White,
    /// The company's name alone.
    Name,
}

/// One picture as the administrator sets it.
#[derive(Debug, Clone, Deserialize)]
pub struct LogoPictureInput {
    pub png_base64: String,
    pub mark_width: Option<u32>,
}

/// The logo as the administrator sets it.
#[derive(Debug, Clone, Deserialize)]
pub struct CompanyLogoInput {
    /// In its own colours: the picture the printed documents use.
    #[serde(flatten)]
    pub picture: LogoPictureInput,
    pub show_name: bool,
    pub menu_style: LogoMenuStyle,
    /// The white version for the side menu, when there is a clean one.
    pub white: Option<LogoPictureInput>,
}

/// One checked picture.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct LogoPicture {
    pub png_base64: String,
    /// Size of the picture, read from the PNG itself.
    pub width: u32,
    pub height: u32,
    /// Width of the icon at the left of a long logo: all the folded menu shows.
    pub mark_width: Option<u32>,
}

/// The company's logo, checked: its picture, its white version and how the side menu shows it.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct CompanyLogo {
    #[serde(flatten)]
    pub picture: LogoPicture,
    /// Side menu: the company's name is written beside the logo.
    pub show_name: bool,
    pub menu_style: LogoMenuStyle,
    pub white: Option<LogoPicture>,
}

/// Width and height of a PNG, from its header chunk; `None` when the bytes are not a PNG.
fn png_size(bytes: &[u8]) -> Option<(u32, u32)> {
    const SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";
    if !bytes.starts_with(SIGNATURE) || bytes.get(12..16)? != b"IHDR" {
        return None;
    }
    let read = |from: usize| -> Option<u32> { Some(u32::from_be_bytes(bytes.get(from..from + 4)?.try_into().ok()?)) };
    Some((read(16)?, read(20)?))
}

fn logo_invalid() -> AppError {
    AppError::ValidationFailed(vec![
        "GATE_COMPANY_LOGO_INVALID: the logo is not a readable PNG picture".into(),
    ])
}

fn check_logo_picture(input: LogoPictureInput) -> AppResult<LogoPicture> {
    let max_kb = COMPANY_LOGO_MAX_BYTES / 1000;
    let too_large = || {
        AppError::ValidationFailed(vec![format!(
            "GATE_COMPANY_LOGO_TOO_LARGE:max_kb={max_kb}: the logo is too large"
        )])
    };
    // Base64 is a third longer than the picture: refused before it is decoded.
    if input.png_base64.len() > COMPANY_LOGO_MAX_BYTES / 3 * 4 + 4 {
        return Err(too_large());
    }
    let bytes = B64.decode(input.png_base64.as_bytes()).map_err(|_| logo_invalid())?;
    if bytes.len() > COMPANY_LOGO_MAX_BYTES {
        return Err(too_large());
    }
    let (width, height) = png_size(&bytes).ok_or_else(logo_invalid)?;
    if width == 0 || height == 0 {
        return Err(logo_invalid());
    }
    if width > COMPANY_LOGO_MAX_WIDTH || height > COMPANY_LOGO_MAX_HEIGHT {
        return Err(too_large());
    }
    if input.mark_width.is_some_and(|mark| mark == 0 || mark > width) {
        return Err(logo_invalid());
    }
    Ok(LogoPicture {
        png_base64: input.png_base64,
        width,
        height,
        mark_width: input.mark_width,
    })
}

/// The same checks when the logo is set and when it is read (a value received from another PC).
fn check_company_logo(input: CompanyLogoInput) -> AppResult<CompanyLogo> {
    let white = input.white.map(check_logo_picture).transpose()?;
    if input.menu_style == LogoMenuStyle::White && white.is_none() {
        return Err(logo_invalid());
    }
    Ok(CompanyLogo {
        picture: check_logo_picture(input.picture)?,
        show_name: input.show_name,
        menu_style: input.menu_style,
        white,
    })
}

/// Set, replace or (`None`) remove the company's logo. The history keeps who and when, never the
/// picture (`catalog::keeps_value_history`).
pub async fn set_company_logo(
    db: &DatabaseConnection,
    logo: Option<CompanyLogoInput>,
    changed_by_id: i32,
) -> AppResult<()> {
    let (value, summary) = match logo {
        Some(input) => (serde_json::to_string(&check_company_logo(input)?)?, "Company logo set"),
        None => ("null".to_string(), "Company logo removed"),
    };
    set_setting(
        db,
        COMPANY_LOGO_SETTING_KEY,
        COMPANY_LOGO_SCOPE,
        &value,
        Some(changed_by_id),
        summary,
    )
    .await
}

/// The company's logo; `None` when none is set. A stored value that fails the checks is logged and
/// read as none, so it never stops a screen. The checks read the PNG's header, not its pixels: a
/// screen or a print that cannot draw the picture goes on without it.
pub async fn company_logo(db: &impl sea_orm::ConnectionTrait) -> AppResult<Option<CompanyLogo>> {
    let Some(row) = get_setting(db, COMPANY_LOGO_SETTING_KEY, COMPANY_LOGO_SCOPE).await? else {
        return Ok(None);
    };
    let raw = row.setting_value_json;
    if raw.trim() == "null" {
        return Ok(None);
    }
    let checked = serde_json::from_str::<CompanyLogoInput>(&raw)
        .map_err(AppError::from)
        .and_then(check_company_logo);
    match checked {
        Ok(logo) => Ok(Some(logo)),
        Err(e) => {
            tracing::warn!("the stored company logo is ignored: {e}");
            Ok(None)
        }
    }
}

/// The letterhead a print uses, and whether it can be used.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PrintDocumentHeader {
    /// `valid` (printed), `absent` (none configured: prints carry no letterhead, as chosen) or
    /// `invalid` (configured but unreadable: prints carry no letterhead and must say so).
    pub status: String,
    /// `DOC_HEADER_INVALID` when `status` is `invalid`.
    pub code: Option<String>,
    /// The header HTML (already checked against the editor's allowlist) when `valid`.
    pub html: Option<String>,
    /// Why the stored header was refused (server text, for the log / detail).
    pub detail: Option<String>,
}

pub const PRINT_HEADER_VALID: &str = "valid";
pub const PRINT_HEADER_ABSENT: &str = "absent";
pub const PRINT_HEADER_INVALID: &str = "invalid";
pub const CODE_DOC_HEADER_INVALID: &str = "DOC_HEADER_INVALID";

/// The stored letterhead checked with the same rules as the Settings panel (version 1 object,
/// size limit, editor allowlist): a header that fails them is reported, never dropped silently.
pub async fn print_document_header(db: &impl sea_orm::ConnectionTrait) -> AppResult<PrintDocumentHeader> {
    let row = db
        .query_one(sea_orm::Statement::from_sql_and_values(
            sea_orm::DbBackend::Sqlite,
            "SELECT setting_value_json FROM app_settings WHERE setting_key = ? AND setting_scope = ?",
            [DOCUMENT_HEADER_SETTING_KEY.into(), DOCUMENT_HEADER_SCOPE.into()],
        ))
        .await?;
    let absent = PrintDocumentHeader {
        status: PRINT_HEADER_ABSENT.into(),
        code: None,
        html: None,
        detail: None,
    };
    let Some(row) = row else {
        return Ok(absent);
    };
    let raw: String = row.try_get("", "setting_value_json")?;
    if raw.trim().is_empty() || raw.trim() == "null" {
        return Ok(absent);
    }
    let def = super::catalog::definition(DOCUMENT_HEADER_SETTING_KEY)
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("document header missing from the settings catalog")))?;
    match super::catalog::validate_value(def, &raw) {
        Ok(canonical) => {
            let html = serde_json::from_str::<Value>(&canonical)
                .ok()
                .and_then(|v| v.get("html").and_then(Value::as_str).map(str::to_string))
                .unwrap_or_default();
            if html.trim().is_empty() {
                Ok(absent)
            } else {
                Ok(PrintDocumentHeader {
                    status: PRINT_HEADER_VALID.into(),
                    code: None,
                    html: Some(html),
                    detail: None,
                })
            }
        }
        Err(e) => Ok(PrintDocumentHeader {
            status: PRINT_HEADER_INVALID.into(),
            code: Some(CODE_DOC_HEADER_INVALID.into()),
            html: None,
            detail: Some(match e {
                AppError::ValidationFailed(m) => m.join(" "),
                other => other.to_string(),
            }),
        }),
    }
}

#[cfg(test)]
mod print_header_tests {
    use sea_orm::{ConnectionTrait, DbBackend, Statement};

    use super::{
        print_document_header, CODE_DOC_HEADER_INVALID, PRINT_HEADER_ABSENT, PRINT_HEADER_INVALID, PRINT_HEADER_VALID,
    };

    async fn store(db: &sea_orm::DatabaseConnection, value: &str) {
        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT INTO app_settings (setting_key, setting_scope, setting_value_json, category, setting_risk, \
             validation_status, last_modified_at) VALUES ('documents.default_header', 'tenant', ?, 'documents', \
             'low', 'valid', datetime('now')) \
             ON CONFLICT(setting_key, setting_scope) DO UPDATE SET setting_value_json = excluded.setting_value_json",
            [value.into()],
        ))
        .await
        .expect("store header");
    }

    /// A valid, an empty and a corrupt stored letterhead each say what prints get.
    #[tokio::test]
    async fn the_print_header_says_valid_absent_or_invalid() {
        let db = crate::db::test_db::seeded().await;
        store(&db, r#"{"version":1,"html":"<p>ACME Oran</p>"}"#).await;
        let h = print_document_header(&db).await.expect("read");
        assert_eq!(h.status, PRINT_HEADER_VALID);
        assert_eq!(h.html.as_deref(), Some("<p>ACME Oran</p>"));

        store(&db, r#"{"version":1,"html":""}"#).await;
        assert_eq!(
            print_document_header(&db).await.expect("read").status,
            PRINT_HEADER_ABSENT
        );

        for corrupt in [
            r#"{"version":1,"html":"<script>alert(1)</script>"}"#,
            r#"{"version":2,"html":"<p>x</p>"}"#,
            "not json",
        ] {
            store(&db, corrupt).await;
            let h = print_document_header(&db).await.expect("read");
            assert_eq!(h.status, PRINT_HEADER_INVALID, "{corrupt}");
            assert_eq!(h.code.as_deref(), Some(CODE_DOC_HEADER_INVALID));
            assert_eq!(h.html, None, "an invalid header is never printed");
            assert!(h.detail.is_some());
        }
    }
}

#[cfg(test)]
mod company_logo_tests {
    use base64::{engine::general_purpose::STANDARD as B64, Engine as _};

    use super::{
        company_logo, set_company_logo, CompanyLogoInput, LogoMenuStyle, LogoPictureInput, COMPANY_LOGO_MAX_BYTES,
        COMPANY_LOGO_SETTING_KEY,
    };
    use crate::sync::test_support::{exec, scalar_i64, scalar_opt_text, started_device_db, TestServer};

    /// The first bytes of a PNG of that size, padded to `len`: all the engine reads of it.
    fn png(width: u32, height: u32, len: usize) -> String {
        let mut bytes = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR".to_vec();
        bytes.extend(width.to_be_bytes());
        bytes.extend(height.to_be_bytes());
        bytes.resize(len.max(bytes.len()), 0);
        B64.encode(bytes)
    }

    fn input(png_base64: String) -> CompanyLogoInput {
        CompanyLogoInput {
            picture: LogoPictureInput {
                png_base64,
                mark_width: Some(120),
            },
            show_name: false,
            menu_style: LogoMenuStyle::Original,
            white: None,
        }
    }

    /// Shown in white, from a white version of its own.
    fn in_white(png_base64: String, white: String) -> CompanyLogoInput {
        CompanyLogoInput {
            menu_style: LogoMenuStyle::White,
            white: Some(LogoPictureInput {
                png_base64: white,
                mark_width: None,
            }),
            ..input(png_base64)
        }
    }

    async fn admin(db: &sea_orm::DatabaseConnection) -> i32 {
        i32::try_from(scalar_i64(db, "SELECT id FROM user_accounts WHERE username = 'admin'", vec![]).await)
            .expect("admin id")
    }

    #[tokio::test]
    async fn only_a_small_png_is_stored_and_its_size_is_read_from_the_picture() {
        let db = started_device_db().await;
        let user = admin(&db).await;
        assert_eq!(company_logo(&db).await.expect("read"), None, "none at first");

        for (refused, code) in [
            (B64.encode(b"<svg onload=alert(1)>"), "GATE_COMPANY_LOGO_INVALID"),
            ("not base64 !".to_string(), "GATE_COMPANY_LOGO_INVALID"),
            (png(0, 120, 40), "GATE_COMPANY_LOGO_INVALID"),
            (png(100, 50, 40), "GATE_COMPANY_LOGO_INVALID"), // the icon would be wider than the logo
            (png(601, 120, 40), "GATE_COMPANY_LOGO_TOO_LARGE"),
            (png(600, 241, 40), "GATE_COMPANY_LOGO_TOO_LARGE"),
            (png(600, 120, COMPANY_LOGO_MAX_BYTES + 1), "GATE_COMPANY_LOGO_TOO_LARGE"),
        ] {
            let error = set_company_logo(&db, Some(input(refused)), user)
                .await
                .expect_err("refused")
                .to_string();
            assert!(error.contains(code), "{error}");
        }
        // The white version passes the same checks, and is there when the menu shows it.
        for (refused, code) in [
            (
                in_white(png(600, 120, 40), png(601, 120, 40)),
                "GATE_COMPANY_LOGO_TOO_LARGE",
            ),
            (
                CompanyLogoInput {
                    white: None,
                    ..in_white(png(600, 120, 40), String::new())
                },
                "GATE_COMPANY_LOGO_INVALID",
            ),
        ] {
            let error = set_company_logo(&db, Some(refused), user)
                .await
                .expect_err("refused")
                .to_string();
            assert!(error.contains(code), "{error}");
        }
        assert_eq!(company_logo(&db).await.expect("read"), None, "nothing was written");

        // Only its own command writes it, never the general settings.
        let definition = crate::settings::catalog::definition(COMPANY_LOGO_SETTING_KEY).expect("catalog entry");
        assert!(crate::settings::catalog::validate_value(definition, "{}").is_err());

        set_company_logo(&db, Some(input(png(600, 157, COMPANY_LOGO_MAX_BYTES))), user)
            .await
            .expect("set");
        let logo = company_logo(&db).await.expect("read").expect("a logo");
        let picture = &logo.picture;
        assert_eq!(
            (picture.width, picture.height, picture.mark_width),
            (600, 157, Some(120))
        );
        assert!(logo.menu_style == LogoMenuStyle::Original && !logo.show_name && logo.white.is_none());

        // The history says who changed it, never the picture.
        assert_eq!(
            scalar_i64(
                &db,
                "SELECT COUNT(*) FROM settings_change_events WHERE setting_key_or_domain = ? \
                 AND changed_by_id = ? AND old_value_json IS NULL AND new_value_json IS NULL",
                vec![COMPANY_LOGO_SETTING_KEY.into(), user.into()],
            )
            .await,
            1
        );

        // A damaged stored value never stops a screen.
        exec(
            &db,
            "UPDATE app_settings SET setting_value_json = '{\"png_base64\":\"AAAA\"}' WHERE setting_key = ?",
            vec![COMPANY_LOGO_SETTING_KEY.into()],
        )
        .await;
        assert_eq!(company_logo(&db).await.expect("read"), None);
    }

    /// Set on one PC, seen on the other; replaced from the other; removed everywhere.
    #[tokio::test]
    async fn the_logo_and_its_removal_reach_the_other_pc() {
        let mut server = TestServer::new();
        let a = started_device_db().await;
        let b = started_device_db().await;
        let (admin_a, admin_b) = (admin(&a).await, admin(&b).await);

        let (first, white) = (png(600, 157, 2_000), png(600, 157, 1_000));
        set_company_logo(&a, Some(in_white(first.clone(), white.clone())), admin_a)
            .await
            .expect("set on A");
        server.exchange("A", &a).await;
        let report = server.exchange("B", &b).await;
        assert_eq!(report.materialized.conflicts, 0, "{report:?}");
        let on_b = company_logo(&b).await.expect("read").expect("on B");
        assert_eq!(on_b.picture.png_base64, first);
        assert_eq!(on_b.menu_style, LogoMenuStyle::White);
        assert_eq!(on_b.white.expect("its white version").png_base64, white);

        let second = png(240, 240, 3_000);
        set_company_logo(&b, Some(input(second.clone())), admin_b)
            .await
            .expect("replace on B");
        server.exchange("B", &b).await;
        server.exchange("A", &a).await;
        let on_a = company_logo(&a).await.expect("read").expect("on A");
        assert_eq!((on_a.picture.png_base64, on_a.white), (second, None));

        set_company_logo(&a, None, admin_a).await.expect("remove on A");
        server.exchange("A", &a).await;
        server.exchange("B", &b).await;
        assert_eq!(company_logo(&b).await.expect("read"), None);
        assert_eq!(
            scalar_opt_text(
                &b,
                "SELECT setting_value_json FROM app_settings WHERE setting_key = 'company.logo'",
                vec![],
            )
            .await
            .as_deref(),
            Some("null")
        );
    }
}
