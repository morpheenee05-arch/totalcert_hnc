//! Проверка SHA-256 (Adoptium) и SHA-1 (Maven).

use std::path::Path;

use sha1::Sha1;
use sha2::{Digest, Sha256};

use crate::error::{Error, Result};

#[derive(Debug, Clone)]
pub enum Checksum {
    Sha256(String),
    Sha1(String),
}

impl Checksum {
    pub fn verify_file(&self, path: &Path) -> Result<()> {
        let data = std::fs::read(path).map_err(|e| Error::path("не удалось прочитать", path, e))?;
        let actual = match self {
            Self::Sha256(_) => hex::encode(Sha256::digest(&data)),
            Self::Sha1(_) => hex::encode(Sha1::digest(&data)),
        };
        let expected = match self {
            Self::Sha256(h) | Self::Sha1(h) => h.to_ascii_lowercase(),
        };
        if actual == expected {
            Ok(())
        } else {
            Err(Error::Checksum {
                path: path.to_path_buf(),
                expected,
                actual,
            })
        }
    }
}