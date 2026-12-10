//! Models the app can install (ADR-006). Each file is pinned to a repository commit and a SHA-256:
//! a downloaded or imported file is kept only if it matches.
//!
//! White label: the window only ever sees our own id, name and size ("Maintafox IA Standard",
//! "Maintafox IA Léger"). The upstream model, its file name, its URL and its hash stay here and in
//! ADR-006; the file is stored on disk under our own name. Licences: THIRD_PARTY_NOTICES.md.

use serde::Serialize;

/// One installable model.
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelSpec {
    /// Stable id stored in `ai/config.json`; the window names the model from it.
    pub id: &'static str,
    /// Our own product name (logs and audit only; the window translates the id).
    pub label: &'static str,
    /// Our own file name in `ai/models/`.
    #[serde(skip)]
    pub file_name: &'static str,
    /// Official Hugging Face file, pinned to a commit.
    #[serde(skip)]
    pub url: &'static str,
    pub size_bytes: u64,
    #[serde(skip)]
    pub sha256: &'static str,
    /// Total memory of the PC this model is recommended for.
    pub min_total_ram_gb: f64,
    /// Free memory needed to start the engine with this model.
    pub need_free_ram_gb: f64,
    /// Context window given to the engine (system prompt + plant facts + conversation).
    pub context_tokens: u32,
}

/// "Standard" = Qwen3.5 4B Q4_K_M, the default (bench of 2026-12-05: best topic control, no
/// forbidden-data leak).
pub const STANDARD: ModelSpec = ModelSpec {
    id: "standard",
    label: "Maintafox IA Standard",
    file_name: "maintafox-ai-standard.gguf",
    url: "https://huggingface.co/ggml-org/Qwen3.5-4B-GGUF/resolve/8d43d974efc48399cb58957ad49c8b26bf5a109c/Qwen3.5-4B-Q4_K_M.gguf",
    size_bytes: 3_032_091_584,
    sha256: "217002fa8008ef4fc6d548353a3aebef055a96e6ff8e0e2c0953ef8254a89c14",
    min_total_ram_gb: 12.0,
    need_free_ram_gb: 4.5,
    context_tokens: 8192,
};

/// "Léger" = Qwen3.5 2B Q4_K_M, for PCs with 8 GB.
pub const LIGHT: ModelSpec = ModelSpec {
    id: "light",
    label: "Maintafox IA Léger",
    file_name: "maintafox-ai-light.gguf",
    url: "https://huggingface.co/unsloth/Qwen3.5-2B-GGUF/resolve/f6d5376be1edb4d416d56da11e5397a961aca8ae/Qwen3.5-2B-Q4_K_M.gguf",
    size_bytes: 1_280_835_840,
    sha256: "aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223",
    min_total_ram_gb: 7.5,
    need_free_ram_gb: 2.5,
    context_tokens: 6144,
};

pub const MODELS: &[ModelSpec] = &[STANDARD, LIGHT];

/// Below this total memory the AI is not offered at all (plan §2: "< 8 GB: not supported").
pub const MIN_SUPPORTED_RAM_GB: f64 = 7.5;

pub fn find(id: &str) -> Option<&'static ModelSpec> {
    MODELS.iter().find(|m| m.id == id)
}

/// The best model for a PC with `total_ram_gb` of memory, or none when the PC is too small.
pub fn recommended(total_ram_gb: f64) -> Option<&'static ModelSpec> {
    MODELS.iter().find(|m| total_ram_gb >= m.min_total_ram_gb)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recommendation_follows_memory() {
        assert_eq!(recommended(16.0).map(|m| m.id), Some("standard"));
        assert_eq!(recommended(14.0).map(|m| m.id), Some("standard"));
        assert_eq!(recommended(8.0).map(|m| m.id), Some("light"));
        assert_eq!(recommended(4.0).map(|m| m.id), None);
    }

    #[test]
    fn pins_are_well_formed() {
        for m in MODELS {
            assert_eq!(m.sha256.len(), 64, "{}", m.id);
            assert!(m.sha256.chars().all(|c| c.is_ascii_hexdigit()), "{}", m.id);
            assert!(m.url.starts_with("https://huggingface.co/"), "{}", m.id);
            assert!(m.url.ends_with(".gguf"), "{}", m.id);
            assert!(
                m.file_name.starts_with("maintafox-ai-"),
                "{} keeps our own file name",
                m.id
            );
            let shown = serde_json::to_string(m).unwrap().to_lowercase();
            assert!(
                !shown.contains("qwen") && !shown.contains("huggingface"),
                "{} leaks upstream",
                m.id
            );
            assert!(
                m.url.contains("/resolve/") && !m.url.contains("/resolve/main/"),
                "{} must pin a commit",
                m.id
            );
            assert_eq!(find(m.id).map(|f| f.file_name), Some(m.file_name));
        }
    }
}
