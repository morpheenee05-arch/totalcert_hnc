//! Поиск системной Java.

use std::process::Command;

use crate::archive;
use crate::jdk::runtime::{JavaRuntime, RuntimeSource};
use crate::jdk::spec::{JdkSpec, parse_feature_version};

pub fn discover(spec: &JdkSpec) -> Option<JavaRuntime> {
    let java = which_java()?;
    let version = java_version(&java)?;
    let feature = parse_feature_version(&version)?;
    if feature < spec.feature_version {
        return None;
    }
    let home = java_home_from(&java)?;
    Some(JavaRuntime {
        home: home.clone(),
        executable: java,
        version,
        feature_version: feature,
        source: RuntimeSource::System,
    })
}

fn which_java() -> Option<std::path::PathBuf> {
    #[cfg(windows)]
    {
        let output = Command::new("where").arg("java").output().ok()?;
        if !output.status.success() {
            return None;
        }
        let line = String::from_utf8_lossy(&output.stdout)
            .lines()
            .next()?
            .trim()
            .to_string();
        let path = std::path::PathBuf::from(line);
        path.is_file().then_some(path)
    }
    #[cfg(not(windows))]
    {
        let output = Command::new("which").arg("java").output().ok()?;
        if !output.status.success() {
            return None;
        }
        let line = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let path = std::path::PathBuf::from(line);
        path.is_file().then_some(path)
    }
}

fn java_version(java: &std::path::Path) -> Option<String> {
    let output = Command::new(java).arg("-version").output().ok()?;
    let text = String::from_utf8_lossy(&output.stderr);
    for line in text.lines() {
        if let Some(rest) = line.strip_prefix("openjdk version \"") {
            let ver = rest.split('"').next()?.to_string();
            return Some(ver);
        }
        if let Some(rest) = line.strip_prefix("java version \"") {
            let ver = rest.split('"').next()?.to_string();
            return Some(ver);
        }
    }
    None
}

fn java_home_from(java: &std::path::Path) -> Option<std::path::PathBuf> {
    java.parent()
        .and_then(|bin| bin.parent())
        .filter(|home| archive::java_executable_in(home).is_some())
        .map(|p| p.to_path_buf())
}