//! Установленная JVM.

use std::fmt;
use std::path::PathBuf;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RuntimeSource {
    System,
    Cached,
    Downloaded,
}

#[derive(Debug, Clone)]
pub struct JavaRuntime {
    pub home: PathBuf,
    pub executable: PathBuf,
    pub version: String,
    pub feature_version: u32,
    pub source: RuntimeSource,
}

impl fmt::Display for JavaRuntime {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "Java {} ({}, {:?})",
            self.version, self.executable.display(), self.source
        )
    }
}