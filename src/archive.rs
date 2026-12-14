//! Распаковка JDK (zip / tar.gz).

use std::fs::File;
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};

use crate::error::{Error, IoResultExt, Result};
use crate::fsx;

/// Распаковывает архив в `dest`, опускает `strip` верхних каталогов.
pub fn extract(archive: &Path, dest: &Path, strip: usize) -> Result<()> {
    fsx::ensure_parent(dest)?;
    std::fs::create_dir_all(dest).ctx("не удалось создать", dest)?;

    let name = archive
        .file_name()
        .map(|n| n.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();

    if name.ends_with(".zip") {
        extract_zip(archive, dest, strip)
    } else if name.ends_with(".tar.gz") || name.ends_with(".tgz") {
        extract_targz(archive, dest, strip)
    } else {
        Err(Error::Archive {
            archive: archive.display().to_string(),
            reason: "неизвестный формат (ожидается .zip или .tar.gz)".into(),
        })
    }
}

fn extract_zip(archive: &Path, dest: &Path, strip: usize) -> Result<()> {
    let file = File::open(archive).ctx("не удалось открыть", archive)?;
    let mut zip = zip::ZipArchive::new(BufReader::new(file)).map_err(|e| Error::Archive {
        archive: archive.display().to_string(),
        reason: e.to_string(),
    })?;

    for i in 0..zip.len() {
        let mut entry = zip.by_index(i).map_err(|e| Error::Archive {
            archive: archive.display().to_string(),
            reason: e.to_string(),
        })?;
        let Some(mut rel) = normalize_zip_path(entry.name()) else {
            continue;
        };
        for _ in 0..strip {
            rel = rel
                .components()
                .skip(1)
                .collect::<PathBuf>();
        }
        if rel.as_os_str().is_empty() {
            continue;
        }
        let out = dest.join(&rel);
        if entry.is_dir() {
            std::fs::create_dir_all(&out).ctx("не удалось создать", &out)?;
        } else {
            if let Some(parent) = out.parent() {
                std::fs::create_dir_all(parent).ctx("не удалось создать", parent)?;
            }
            let mut outfile = File::create(&out).ctx("не удалось создать", &out)?;
            std::io::copy(&mut entry, &mut outfile).ctx("не удалось записать", &out)?;
        }
    }
    Ok(())
}

fn extract_targz(archive: &Path, dest: &Path, strip: usize) -> Result<()> {
    let file = File::open(archive).ctx("не удалось открыть", archive)?;
    let gz = flate2::read::GzDecoder::new(file);
    let mut tar = tar::Archive::new(gz);
    for entry in tar.entries().map_err(|e| Error::Archive {
        archive: archive.display().to_string(),
        reason: e.to_string(),
    })? {
        let mut entry = entry.map_err(|e| Error::Archive {
            archive: archive.display().to_string(),
            reason: e.to_string(),
        })?;
        let path = entry.path().map_err(|e| Error::Archive {
            archive: archive.display().to_string(),
            reason: e.to_string(),
        })?;
        let mut rel = path.to_path_buf();
        for _ in 0..strip {
            rel = rel.components().skip(1).collect::<PathBuf>();
        }
        if rel.as_os_str().is_empty() {
            continue;
        }
        let out = dest.join(&rel);
        if entry.header().entry_type().is_dir() {
            std::fs::create_dir_all(&out).ctx("не удалось создать", &out)?;
        } else {
            if let Some(parent) = out.parent() {
                std::fs::create_dir_all(parent).ctx("не удалось создать", parent)?;
            }
            let mut outfile = File::create(&out).ctx("не удалось создать", &out)?;
            std::io::copy(&mut entry, &mut outfile).ctx("не удалось записать", &out)?;
        }
    }
    Ok(())
}

fn normalize_zip_path(name: &str) -> Option<PathBuf> {
    let path = Path::new(name);
    if name.contains("..") {
        return None;
    }
    Some(path.to_path_buf())
}

pub fn find_java_home(root: &Path) -> Option<PathBuf> {
    if java_executable_in(root).is_some() {
        return Some(root.to_path_buf());
    }
    let entries = std::fs::read_dir(root).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if let Some(home) = find_java_home(&path) {
                return Some(home);
            }
        }
    }
    None
}

pub fn java_executable_in(home: &Path) -> Option<PathBuf> {
    let java = if cfg!(windows) {
        home.join("bin").join("java.exe")
    } else {
        home.join("bin").join("java")
    };
    java.is_file().then_some(java)
}