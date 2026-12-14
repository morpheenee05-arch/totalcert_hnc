//! Единый тип ошибок лаунчера.

use std::path::{Path, PathBuf};

use thiserror::Error;

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, Error)]
pub enum Error {
    #[error("{context}: {path}: {source}")]
    Io {
        context: String,
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },

    #[error("{context}: {path}: {source}")]
    Path {
        context: String,
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },

    #[error("HTTP {url}: {source}")]
    Http {
        url: String,
        #[source]
        source: reqwest::Error,
    },

    #[error("HTTP {status} for {url}")]
    HttpStatus { url: String, status: u16 },

    #[error("{0}")]
    Manifest(String),

    #[error("{0}")]
    Launch(String),

    #[error("архив {archive}: {reason}")]
    Archive { archive: String, reason: String },

    #[error("артефакт не найден: {coords}")]
    ArtifactNotFound { coords: String },

    #[error("JDK не найдена ({spec} на {platform})")]
    JdkNotFound { spec: String, platform: String },

    #[error("контрольная сумма: ожидалось {expected}, файл {path}")]
    Checksum {
        path: PathBuf,
        expected: String,
        actual: String,
    },

    #[error("{0}")]
    UnsupportedPlatform(String),

    #[error("координаты Maven: {0}")]
    Coordinates(String),
}

impl Error {
    pub fn path(context: impl Into<String>, path: impl AsRef<Path>, source: std::io::Error) -> Self {
        Self::Path {
            context: context.into(),
            path: path.as_ref().to_path_buf(),
            source,
        }
    }

    pub fn io(context: impl Into<String>, source: std::io::Error) -> Self {
        Self::Io {
            context: context.into(),
            path: PathBuf::new(),
            source,
        }
    }
}

pub trait IoResultExt<T> {
    fn ctx(self, context: impl Into<String>, path: impl AsRef<Path>) -> Result<T>;
}

impl<T> IoResultExt<T> for std::io::Result<T> {
    fn ctx(self, context: impl Into<String>, path: impl AsRef<Path>) -> Result<T> {
        self.map_err(|source| Error::Io {
            context: context.into(),
            path: path.as_ref().to_path_buf(),
            source,
        })
    }
}