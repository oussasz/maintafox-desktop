//! Where the AI keeps its files on this PC, and its device-local settings (never synced: the model
//! is installed per machine). Layout under the app data folder:
//!
//! ```text
//! ai/config.json     installed model id + enabled flag
//! ai/models/<file>   the verified model file
//! ai/engine.pid      pid of the running engine (a stale one is stopped at the next start)
//! ai/engine.log      engine output of the last start
//! ```

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::catalog::{self, ModelSpec};

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AiConfig {
    /// Model whose file was verified and kept.
    pub installed_model_id: Option<String>,
    /// An administrator can switch the assistants off without removing the model.
    #[serde(default = "default_enabled")]
    pub enabled: bool,
}

fn default_enabled() -> bool {
    true
}

#[derive(Debug, Clone)]
pub struct AiPaths {
    pub root: PathBuf,
}

impl AiPaths {
    pub fn new(app_data_dir: &Path) -> Self {
        Self {
            root: app_data_dir.join("ai"),
        }
    }
    pub fn models_dir(&self) -> PathBuf {
        self.root.join("models")
    }
    pub fn model_file(&self, spec: &ModelSpec) -> PathBuf {
        self.models_dir().join(spec.file_name)
    }
    pub fn partial_file(&self, spec: &ModelSpec) -> PathBuf {
        self.models_dir().join(format!("{}.part", spec.file_name))
    }
    pub fn config_file(&self) -> PathBuf {
        self.root.join("config.json")
    }
    pub fn pid_file(&self) -> PathBuf {
        self.root.join("engine.pid")
    }
    pub fn log_file(&self) -> PathBuf {
        self.root.join("engine.log")
    }

    pub fn read_config(&self) -> AiConfig {
        std::fs::read(self.config_file())
            .ok()
            .and_then(|b| serde_json::from_slice::<AiConfig>(&b).ok())
            .unwrap_or(AiConfig {
                installed_model_id: None,
                enabled: true,
            })
    }

    /// Written through a temporary file, so a crash never leaves half a config.
    pub fn write_config(&self, config: &AiConfig) -> std::io::Result<()> {
        std::fs::create_dir_all(&self.root)?;
        let tmp = self.root.join("config.json.tmp");
        std::fs::write(&tmp, serde_json::to_vec_pretty(config).map_err(std::io::Error::other)?)?;
        std::fs::rename(tmp, self.config_file())
    }

    /// The installed model, only if its file is still there with the expected size.
    pub fn installed_model(&self) -> Option<&'static ModelSpec> {
        let config = self.read_config();
        let spec = catalog::find(config.installed_model_id.as_deref()?)?;
        let len = std::fs::metadata(self.model_file(spec)).ok()?.len();
        (len == spec.size_bytes).then_some(spec)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn config_round_trip_and_defaults() {
        let dir = tempfile::tempdir().unwrap();
        let paths = AiPaths::new(dir.path());
        assert_eq!(
            paths.read_config(),
            AiConfig {
                installed_model_id: None,
                enabled: true
            }
        );
        let cfg = AiConfig {
            installed_model_id: Some("light".into()),
            enabled: false,
        };
        paths.write_config(&cfg).unwrap();
        assert_eq!(paths.read_config(), cfg);
        // Recorded but the file is missing: not installed.
        assert!(paths.installed_model().is_none());
    }

    #[test]
    fn corrupt_config_falls_back_to_defaults() {
        let dir = tempfile::tempdir().unwrap();
        let paths = AiPaths::new(dir.path());
        std::fs::create_dir_all(&paths.root).unwrap();
        std::fs::write(paths.config_file(), b"{not json").unwrap();
        assert!(paths.read_config().enabled);
    }
}
