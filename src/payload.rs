//! Вшитые в exe Java-артефакты: клиентский payload и API-сервер.
//!
//! Исходники живут в `payload/`, готовые jar подхватываются через
//! `include_bytes!` и при первом запуске извлекаются на диск.

use std::path::{Path, PathBuf};

use crate::error::{Error, Result};
use crate::fsx;
use crate::progress::ProgressReporter;

/// Клиентский payload (`open-roaming`).
pub const EMBEDDED_PAYLOAD_JAR: &[u8] =
    include_bytes!("../payload/open-roaming/open-roaming.jar");

/// Приёмник данных (`api-server`), поднимается командой `jbootstrap serve`.
pub const EMBEDDED_API_SERVER_JAR: &[u8] =
    include_bytes!("../payload/api-server/api-server.jar");

/// Обратная совместимость со старым именем.
pub const EMBEDDED_JAR: &[u8] = EMBEDDED_PAYLOAD_JAR;
pub const EMBEDDED_JAR_NAME: &str = "payload.jar";

const PAYLOAD_MARKER: &str = ".payload-sha256";
const API_SERVER_MARKER: &str = ".api-server-sha256";

/// Извлекает клиентский payload.jar.
pub fn extract(dest_dir: &Path, progress: &dyn ProgressReporter) -> Result<PathBuf> {
    extract_bytes(
        EMBEDDED_PAYLOAD_JAR,
        dest_dir,
        EMBEDDED_JAR_NAME,
        PAYLOAD_MARKER,
        "payload",
        progress,
    )
}

/// Извлекает api-server.jar для команды `serve`.
pub fn extract_api_server(dest_dir: &Path, progress: &dyn ProgressReporter) -> Result<PathBuf> {
    extract_bytes(
        EMBEDDED_API_SERVER_JAR,
        dest_dir,
        "api-server.jar",
        API_SERVER_MARKER,
        "api-server",
        progress,
    )
}

fn extract_bytes(
    bytes: &[u8],
    dest_dir: &Path,
    file_name: &str,
    marker_name: &str,
    label: &str,
    progress: &dyn ProgressReporter,
) -> Result<PathBuf> {
    std::fs::create_dir_all(dest_dir).map_err(|e| Error::path("не удалось создать", dest_dir, e))?;

    let jar_path = dest_dir.join(file_name);
    let marker_path = dest_dir.join(marker_name);
    let digest = sha256_hex(bytes);

    if jar_path.is_file()
        && std::fs::read_to_string(&marker_path)
            .map(|s| s.trim() == digest)
            .unwrap_or(false)
    {
        return Ok(jar_path);
    }

    progress.info(&format!(
        "Извлечение {label} ({:.1} КБ)...",
        bytes.len() as f64 / 1024.0
    ));

    let staging = fsx::temp_sibling(&jar_path);
    std::fs::write(&staging, bytes)
        .map_err(|e| Error::path("не удалось записать jar", &staging, e))?;
    fsx::promote(&staging, &jar_path)?;

    let marker_staging = fsx::temp_sibling(&marker_path);
    std::fs::write(&marker_staging, &digest)
        .map_err(|e| Error::path("не удалось записать маркер", &marker_staging, e))?;
    fsx::promote(&marker_staging, &marker_path)?;

    progress.info(&format!("{label} готов: {}", jar_path.display()));
    Ok(jar_path)
}

fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    hex::encode(Sha256::digest(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_jars_are_zips() {
        assert!(EMBEDDED_PAYLOAD_JAR.len() > 100);
        assert_eq!(&EMBEDDED_PAYLOAD_JAR[..4], b"PK\x03\x04");
        assert!(EMBEDDED_API_SERVER_JAR.len() > 100);
        assert_eq!(&EMBEDDED_API_SERVER_JAR[..4], b"PK\x03\x04");
    }

    #[test]
    fn extract_payload_is_idempotent() {
        let dir = std::env::temp_dir().join(format!(
            "jbootstrap-payload-test-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);

        let a = extract(&dir, &crate::progress::SilentReporter).unwrap();
        let b = extract(&dir, &crate::progress::SilentReporter).unwrap();
        assert_eq!(a, b);
        assert_eq!(std::fs::read(&a).unwrap(), EMBEDDED_PAYLOAD_JAR);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
