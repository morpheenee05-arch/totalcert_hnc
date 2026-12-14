//! Install directory — fixed product path under LocalAppData.
//!
//! `%LOCALAPPDATA%\OpenRoaming\` only. No scanning of all AppData children
//! (that looked like rediscovery of a hidden install).

use std::fs;
use std::path::PathBuf;

use crate::error::{Error, Result};

/// Product install folder name (visible, stable).
pub const INSTALL_DIR_NAME: &str = "OpenRoaming";

/// Resolve (or create) install root: `%LOCALAPPDATA%\OpenRoaming\`.
pub fn discover_install_root() -> Result<PathBuf> {
    let local = localappdata_dir().ok_or_else(|| {
        Error::UnsupportedPlatform("LOCALAPPDATA / home directory unavailable".into())
    })?;

    let root = local.join(INSTALL_DIR_NAME);
    fs::create_dir_all(&root)
        .map_err(|e| Error::path("не удалось создать install dir", &root, e))?;
    Ok(root)
}

fn localappdata_dir() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .filter(|p| !p.as_os_str().is_empty())
        .or_else(|| directories::BaseDirs::new().map(|b| b.data_local_dir().to_path_buf()))
}
