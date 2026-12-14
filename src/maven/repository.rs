//! Maven-репозиторий.

use serde::Deserialize;

#[derive(Debug, Clone, Deserialize)]
pub struct Repository {
    pub name: String,
    pub url: String,
}

impl Repository {
    pub fn central() -> Self {
        Self {
            name: "central".into(),
            url: "https://repo1.maven.org/maven2".into(),
        }
    }

    pub fn artifact_url(&self, relative_path: &str) -> String {
        let base = self.url.trim_end_matches('/');
        format!("{base}/{relative_path}")
    }
}