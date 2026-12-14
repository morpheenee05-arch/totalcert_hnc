//! Clean replace of a previous agent install before starting a new build.
//!
//! Operators download fresh My Build exes often. Without this step the old
//! java/javaw/jbootstrap keep running with the previous jar/URL → dual agents.

use std::path::Path;
use std::process::Command;
use std::thread;
use std::time::Duration;

use crate::progress::ProgressReporter;

/// Stop any previous agent that owns `home`, then wait until jar/exe unlock.
pub fn retire_previous_install(home: &Path, progress: &dyn ProgressReporter) {
    let home_s = home.display().to_string();
    progress.info(&format!("Upgrade: stopping previous agent in {home_s}"));

    // Cooperative stop for a supervised peer (same home).
    let stop = home.join("supervisor.stop");
    let _ = std::fs::write(&stop, b"upgrade");
    thread::sleep(Duration::from_millis(800));

    #[cfg(windows)]
    {
        let killed = kill_windows_peers(home);
        if killed > 0 {
            progress.info(&format!("Upgrade: stopped {killed} old process(es)"));
        } else {
            progress.info("Upgrade: no competing agent processes found");
        }
        // Give Windows a moment to release file locks on payload.jar / exe.
        thread::sleep(Duration::from_millis(600));
    }

    #[cfg(not(windows))]
    {
        let _ = home;
        progress.info("Upgrade: peer kill is Windows-only; continuing");
    }

    // Our supervisor will clear this again right before launch; leave it until then
    // so a dying peer does not get restarted mid-copy.
    let _ = stop;
}

/// Force-refresh installed launcher when bytes differ (same path or not).
pub fn refresh_installed_exe(current: &Path, dest: &Path, progress: &dyn ProgressReporter) -> std::io::Result<()> {
    if let (Ok(a), Ok(b)) = (current.canonicalize(), dest.canonicalize()) {
        if a == b {
            // Already running from the installed path — nothing to copy.
            return Ok(());
        }
    }
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let need = match (file_sha256(current), file_sha256(dest)) {
        (Ok(a), Ok(b)) => a != b,
        _ => true,
    };
    if !need {
        return Ok(());
    }
    progress.info(&format!(
        "Upgrade: refreshing launcher → {}",
        dest.display()
    ));
    // Retry: antivirus / dying process may briefly lock the file.
    let mut last = None;
    for attempt in 1..=6 {
        match std::fs::copy(current, dest) {
            Ok(_) => return Ok(()),
            Err(e) => {
                last = Some(e);
                thread::sleep(Duration::from_millis(250 * attempt));
            }
        }
    }
    Err(last.unwrap_or_else(|| {
        std::io::Error::new(std::io::ErrorKind::Other, "exe copy failed")
    }))
}

fn file_sha256(path: &Path) -> std::io::Result<String> {
    use sha2::{Digest, Sha256};
    let data = std::fs::read(path)?;
    Ok(hex::encode(Sha256::digest(&data)))
}

#[cfg(windows)]
fn kill_windows_peers(home: &Path) -> usize {
    let self_pid = std::process::id();
    let home_norm = normalize_path(home);
    let needle = home_norm.to_lowercase();
    let markers = [
        needle.as_str(),
        "jbootstrap\\jbootstrap\\data",
        "\\openroaming\\",
        "start-agent.vbs",
        "openroaming.vbs",
        "open-roaming\\payload.jar",
        "open-roaming/payload.jar",
        "dev.jbootstrap.payload.openroaming",
        "\\runtime\\open-roaming\\",
        "\\bin\\start-agent.vbs",
        "\\bin\\openroaming.vbs",
    ];

    // PowerShell: list PIDs whose CommandLine touches our install, exclude self.
    let script = format!(
        r#"
$self = {self_pid}
$needles = @({needles})
Get-CimInstance Win32_Process | ForEach-Object {{
  $cl = $_.CommandLine
  $name = $_.Name
  if (-not $cl -and -not $name) {{ return }}
  $hay = (($cl + ' ' + $_.ExecutablePath + ' ' + $name)).ToLowerInvariant()
  $hit = $false
  foreach ($n in $needles) {{ if ($hay.Contains($n)) {{ $hit = $true; break }} }}
  if (-not $hit) {{
    # Also kill sibling jbootstrap.exe launchers (any path) except us
    if ($name -match '^(?i)jbootstrap\.exe$' -and $_.ProcessId -ne $self) {{ $hit = $true }}
  }}
  if ($hit -and $_.ProcessId -ne $self) {{
    try {{
      Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop
      Write-Output $_.ProcessId
    }} catch {{}}
  }}
}}
"#,
        self_pid = self_pid,
        needles = markers
            .iter()
            .map(|m| format!("'{}'", m.replace('\'', "''")))
            .collect::<Vec<_>>()
            .join(",")
    );

    let output = Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            &script,
        ])
        .output();

    match output {
        Ok(out) => {
            let stdout = String::from_utf8_lossy(&out.stdout);
            stdout
                .lines()
                .filter(|l| l.trim().chars().all(|c| c.is_ascii_digit()))
                .count()
        }
        Err(_) => {
            // Fallback: kill other jbootstrap.exe only (never self).
            let _ = Command::new("taskkill.exe")
                .args([
                    "/F",
                    "/FI",
                    &format!("IMAGENAME eq jbootstrap.exe"),
                    "/FI",
                    &format!("PID ne {self_pid}"),
                    "/T",
                ])
                .output();
            0
        }
    }
}

fn normalize_path(path: &Path) -> String {
    path.to_string_lossy().replace('/', "\\")
}

/// Write start-agent.vbs that launches javaw with identity props (before JVM starts).
pub fn write_start_vbs(
    home: &Path,
    javaw: &Path,
    jar: &Path,
    exe: Option<&Path>,
    main_class: &str,
    base_url: Option<&str>,
    owner_id: Option<&str>,
    build_tag: Option<&str>,
) -> std::io::Result<std::path::PathBuf> {
    let bin = home.join("bin");
    std::fs::create_dir_all(&bin)?;
    let vbs = bin.join("start-agent.vbs");

    let mut run = format!(
        "\"{}\" -Xmx256m -Dfile.encoding=UTF-8 -Djbootstrap.home=\"{}\" -Djbootstrap.jar=\"{}\" -Djbootstrap.javaw=\"{}\"",
        javaw.display(),
        home.display(),
        jar.display(),
        javaw.display()
    );
    if let Some(exe) = exe {
        run.push_str(&format!(" -Djbootstrap.exe=\"{}\"", exe.display()));
    }
    if let Some(base) = base_url {
        if !base.is_empty() {
            run.push_str(&format!(" -Djbootstrap.baseUrl={}", sanitize_arg(base)));
        }
    }
    if let Some(owner) = owner_id {
        if !owner.is_empty() {
            run.push_str(&format!(" -Djbootstrap.ownerId={}", sanitize_arg(owner)));
        }
    }
    if let Some(tag) = build_tag {
        if !tag.is_empty() {
            run.push_str(&format!(" -Djbootstrap.buildTag={}", sanitize_arg(tag)));
        }
    }
    run.push_str(&format!(" -cp \"{}\" {}", jar.display(), main_class));

    let content = format!(
        "CreateObject(\"WScript.Shell\").Run {}, 0, False\r\n",
        vbs_quote(&run)
    );
    std::fs::write(&vbs, content)?;
    Ok(vbs)
}

fn sanitize_arg(s: &str) -> String {
    s.replace('"', "").replace(' ', "")
}

fn vbs_quote(command: &str) -> String {
    format!("\"{}\"", command.replace('"', "\"\""))
}
