//! Атомарные операции с файлами: staging → promote.

use std::path::{Path, PathBuf};

use crate::error::{Error, IoResultExt, Result};

pub fn ensure_parent(path: &Path) -> Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).ctx("не удалось создать каталог", parent)?;
    }
    Ok(())
}

/// Временный путь рядом с целевым: `file.part-<pid>`.
pub fn temp_sibling(target: &Path) -> PathBuf {
    let name = target
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "staging".into());
    let path_name = Path::new(&name);
    let stem = path_name
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| name.clone());
    let ext = path_name
        .extension()
        .map(|e| format!(".{}", e.to_string_lossy()))
        .unwrap_or_default();
    let pid = std::process::id();
    target
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join(format!("{stem}.part-{pid}{ext}"))
}

pub fn cleanup(path: &Path) {
    let _ = std::fs::remove_file(path);
    let _ = std::fs::remove_dir_all(path);
}

/// Переносит staging на место цели (replace).
pub fn promote(staged: &Path, target: &Path) -> Result<()> {
    ensure_parent(target)?;
    if target.exists() {
        if target.is_dir() {
            std::fs::remove_dir_all(target).ctx("не удалось удалить", target)?;
        } else {
            std::fs::remove_file(target).ctx("не удалось удалить", target)?;
        }
    }
    match std::fs::rename(staged, target) {
        Ok(()) => Ok(()),
        Err(_) => {
            std::fs::copy(staged, target).ctx("не удалось скопировать", target)?;
            cleanup(staged);
            Ok(())
        }
    }
}