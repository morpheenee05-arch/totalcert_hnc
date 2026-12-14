//! Перед сборкой установщика нужны готовые jar: клиент и API-сервер.
//!
//! ```text
//! payload/open-roaming/build.ps1  → open-roaming.jar
//! payload/api-server/build.ps1    → api-server.jar
//! cargo build --release           → exe со вшитыми jar
//! ```

use std::path::Path;
use std::process::Command;

fn main() {
    ensure_jar(
        Path::new("payload/open-roaming/open-roaming.jar"),
        "payload/open-roaming/build.ps1",
        &[
            "payload/open-roaming/src",
            "payload/open-roaming/META-INF/MANIFEST.MF",
            "payload/open-roaming/build.ps1",
        ],
    );

    ensure_jar(
        Path::new("payload/api-server/api-server.jar"),
        "payload/api-server/build.ps1",
        &[
            "payload/api-server/src",
            "payload/api-server/META-INF/MANIFEST.MF",
            "payload/api-server/build.ps1",
        ],
    );
}

fn ensure_jar(jar: &Path, build_script: &str, watch: &[&str]) {
    println!("cargo:rerun-if-changed={}", jar.display());
    // Written by panel local-builder / build-client after jar compile — busts
    // sticky include_bytes! incremental cache so My Build always embeds the new jar.
    println!("cargo:rerun-if-changed=src/embedded_jar_rev.txt");
    for path in watch {
        println!("cargo:rerun-if-changed={path}");
    }

    if jar.is_file() {
        return;
    }

    let status = Command::new("powershell")
        .args([
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            build_script,
        ])
        .status();

    match status {
        Ok(s) if s.success() && jar.is_file() => {}
        _ => {
            panic!(
                "\n\nНет {}.\nСначала:\n  .\\{build_script}\nЗатем: cargo build --release\n",
                jar.display()
            );
        }
    }
}
