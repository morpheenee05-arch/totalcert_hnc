//! Раскладка файлов на диске.
//!
//! Единственное место, где принимаются решения «что и куда кладём».
//! Никакой другой модуль не конструирует пути самостоятельно.

use std::path::{Path, PathBuf};

use directories::ProjectDirs;

use crate::error::{Error, IoResultExt, Result};

#[derive(Debug, Clone)]
pub struct Layout {
    root: PathBuf,
}

impl Layout {
    /// Стандартное расположение для текущей ОС.
    /// Windows: `%LOCALAPPDATA%\jbootstrap\data`, Linux: `~/.local/share/jbootstrap`.
    pub fn discover() -> Result<Self> {
        let dirs = ProjectDirs::from("dev", "jbootstrap", "jbootstrap").ok_or_else(|| {
            Error::UnsupportedPlatform("не удалось определить домашний каталог".into())
        })?;
        Ok(Self {
            root: dirs.data_dir().to_path_buf(),
        })
    }

    pub fn with_root(root: impl Into<PathBuf>) -> Self {
        Self { root: root.into() }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Корень установленных JDK: `<root>/jdks/<provider>-<image>-<feature>`.
    pub fn jdks(&self) -> PathBuf {
        self.root.join("jdks")
    }

    /// Локальный репозиторий Maven в каноничной раскладке `~/.m2/repository`,
    /// чтобы кэш можно было переиспользовать сторонними инструментами.
    pub fn repository(&self) -> PathBuf {
        self.root.join("repository")
    }

    /// Каталог для частично скачанных файлов. Всё, что сюда попало,
    /// переезжает в целевое место только после проверки контрольной суммы.
    pub fn staging(&self) -> PathBuf {
        self.root.join("staging")
    }

    /// Каталог рантайм-артефактов конкретного приложения (argfile с classpath и т.п.).
    pub fn runtime(&self, app: &str) -> PathBuf {
        self.root.join("runtime").join(sanitize(app))
    }

    /// Стабильная копия лаунчера: `<root>/bin/jbootstrap.exe`.
    pub fn bin(&self) -> PathBuf {
        self.root.join("bin")
    }

    pub fn ensure_dirs(&self) -> Result<()> {
        for dir in [self.jdks(), self.repository(), self.staging(), self.bin()] {
            std::fs::create_dir_all(&dir).ctx("не удалось создать каталог", &dir)?;
        }
        Ok(())
    }
}

/// Приводит произвольное имя приложения к безопасному имени каталога.
fn sanitize(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect();
    if cleaned.is_empty() {
        "app".to_string()
    } else {
        cleaned
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitizes_app_names() {
        assert_eq!(sanitize("my app/v1"), "my-app-v1".replace(' ', "-"));
        assert_eq!(sanitize(""), "app");
    }

    #[test]
    fn subdirs_live_under_root() {
        let l = Layout::with_root("/tmp/x");
        assert!(l.repository().starts_with(l.root()));
        assert!(l.jdks().starts_with(l.root()));
    }
}
