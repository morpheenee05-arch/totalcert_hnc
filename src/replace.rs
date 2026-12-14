//! Replace-on-relaunch: stop the previous agent/watchdog before extracting a
//! new `payload.jar`.
//!
//! Without this, a live JVM can lock `payload.jar`. `fsx::promote` used to
//! treat that as success and leave the **old** jar while writing a **new**
//! marker — the next spawn then ran stale Java forever.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::thread;
use std::time::Duration;

use crate::progress::ProgressReporter;

const DISARM_REASON: &str = "replace-on-relaunch";

/// True if `state/agent.pid` points at a still-living process.
pub fn agent_alive(install_root: &Path) -> bool {
    read_pid(&install_root.join("state").join("agent.pid"))
        .map(|pid| pid_alive(pid))
        .unwrap_or(false)
}

/// Disarm watchdog, kill previous agent/watchdog JVMs, wait until jar unlocks.
pub fn retire_running_agent(install_root: &Path, progress: &dyn ProgressReporter) {
    if !cfg!(windows) {
        return;
    }

    let _ = std::fs::create_dir_all(install_root.join("state"));
    let disarm = install_root.join("watchdog.disarm");
    if let Err(e) = std::fs::write(&disarm, DISARM_REASON) {
        progress.warn(&format!("watchdog.disarm: {e}"));
    } else {
        progress.info("Замена агента: watchdog disarmed");
    }

    // Give watchdog a moment to notice the disarm file.
    thread::sleep(Duration::from_millis(400));

    kill_pid_file(
        &install_root.join("state").join("watchdog.pid"),
        "watchdog",
        progress,
    );
    kill_pid_file(
        &install_root.join("state").join("agent.pid"),
        "agent",
        progress,
    );

    let jar = install_root
        .join("runtime")
        .join("open-roaming")
        .join("payload.jar");
    kill_java_holding_install(install_root, &jar, progress);

    for attempt in 1..=24 {
        if jar_is_replaceable(&jar) {
            if attempt > 1 {
                progress.info(&format!("jar разблокирован (попытка {attempt})"));
            }
            return;
        }
        if attempt == 1 || attempt % 4 == 0 {
            progress.info(&format!("ждём разблокировки payload.jar… ({attempt}/24)"));
        }
        kill_java_holding_install(install_root, &jar, progress);
        kill_pid_file(
            &install_root.join("state").join("agent.pid"),
            "agent",
            progress,
        );
        thread::sleep(Duration::from_millis(350));
    }
    progress.warn("payload.jar всё ещё занят — extract может завершиться ошибкой");
}

fn kill_pid_file(path: &Path, label: &str, progress: &dyn ProgressReporter) {
    let Some(pid) = read_pid(path) else {
        return;
    };
    if pid == std::process::id() as u32 {
        return;
    }
    if !pid_alive(pid) {
        let _ = std::fs::remove_file(path);
        return;
    }
    if taskkill(pid) {
        progress.info(&format!("остановлен {label} pid={pid}"));
    } else {
        progress.warn(&format!("не удалось остановить {label} pid={pid}"));
    }
    let _ = std::fs::remove_file(path);
    thread::sleep(Duration::from_millis(200));
}

fn kill_java_holding_install(install_root: &Path, jar: &Path, progress: &dyn ProgressReporter) {
    let root_l = install_root
        .to_string_lossy()
        .to_lowercase()
        .replace('/', "\\");
    let jar_l = jar.to_string_lossy().to_lowercase().replace('/', "\\");

    let Ok(output) = Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            "Get-CimInstance Win32_Process -ErrorAction SilentlyContinue \
             | Where-Object { $_.Name -match '^(java|javaw)\\.exe$' } \
             | Select-Object ProcessId, CommandLine \
             | ConvertTo-Json -Compress",
        ])
        .output()
    else {
        return;
    };
    if !output.status.success() {
        return;
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let trimmed = stdout.trim();
    if trimmed.is_empty() || trimmed == "null" {
        return;
    }

    // Accept either a single object or an array.
    let payloads: Vec<(u32, String)> = parse_process_json(trimmed);
    let self_pid = std::process::id();
    for (pid, cmd) in payloads {
        if pid == 0 || pid == self_pid {
            continue;
        }
        let cmd_l = cmd.to_lowercase().replace('/', "\\");
        let ours = (!root_l.is_empty() && cmd_l.contains(&root_l))
            || (!jar_l.is_empty() && cmd_l.contains(&jar_l))
            || cmd_l.contains("dev.jbootstrap.payload.openroaming")
            || cmd_l.contains("dev.jbootstrap.payload.install.agentwatchdog");
        if !ours {
            continue;
        }
        if taskkill(pid) {
            progress.info(&format!("остановлен java pid={pid}"));
        }
    }
}

fn parse_process_json(raw: &str) -> Vec<(u32, String)> {
    // Minimal parse without pulling serde_json into a hot path incorrectly —
    // serde_json is already a crate dep.
    #[derive(serde::Deserialize)]
    struct Row {
        #[serde(rename = "ProcessId", default)]
        process_id: u32,
        #[serde(rename = "CommandLine", default)]
        command_line: Option<String>,
    }
    if let Ok(one) = serde_json::from_str::<Row>(raw) {
        return vec![(one.process_id, one.command_line.unwrap_or_default())];
    }
    if let Ok(many) = serde_json::from_str::<Vec<Row>>(raw) {
        return many
            .into_iter()
            .map(|r| (r.process_id, r.command_line.unwrap_or_default()))
            .collect();
    }
    Vec::new()
}

fn jar_is_replaceable(jar: &Path) -> bool {
    if !jar.is_file() {
        return true;
    }
    // Try rename aside — strongest lock probe on Windows.
    let tmp = jar.with_extension("jar.replace-probe");
    match std::fs::rename(jar, &tmp) {
        Ok(()) => {
            let _ = std::fs::rename(&tmp, jar);
            true
        }
        Err(_) => {
            // Also try open read+delete share via remove
            false
        }
    }
}

fn read_pid(path: &Path) -> Option<u32> {
    let raw = std::fs::read_to_string(path).ok()?;
    let n: u32 = raw.trim().parse().ok()?;
    if n == 0 { None } else { Some(n) }
}

fn pid_alive(pid: u32) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        // tasklist exit 0 always; parse CSV
        let output = Command::new("tasklist.exe")
            .args([
                "/FI",
                &format!("PID eq {pid}"),
                "/FO",
                "CSV",
                "/NH",
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .output();
        match output {
            Ok(o) => {
                let s = String::from_utf8_lossy(&o.stdout);
                s.contains(&format!(",\"{pid}\",")) || s.contains(&format!(",{pid},"))
            }
            Err(_) => false,
        }
    }
    #[cfg(not(windows))]
    {
        let _ = pid;
        false
    }
}

fn taskkill(pid: u32) -> bool {
    if pid == 0 || pid == std::process::id() {
        return false;
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        Command::new("taskkill.exe")
            .args(["/F", "/PID", &pid.to_string()])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
    }
    #[cfg(not(windows))]
    {
        let _ = pid;
        false
    }
}

/// Path helpers used by tests / callers.
#[allow(dead_code)]
pub fn agent_pid_path(install_root: &Path) -> PathBuf {
    install_root.join("state").join("agent.pid")
}
