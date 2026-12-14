package dev.jbootstrap.payload.admin;

import java.io.InputStream;
import java.lang.management.ManagementFactory;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

import dev.jbootstrap.payload.install.InstallHome;
import dev.jbootstrap.payload.shell.RemoteShell;

/**
 * Live host extras for heartbeat: elevated, foreground window, idle, uptime.
 */
public final class HostInfo {

    private static final AtomicReference<Snapshot> SNAP = new AtomicReference<>(Snapshot.empty());
    private static volatile boolean started;

    private HostInfo() {}

    public record Snapshot(
            boolean elevated,
            String fgWindow,
            String fgProcess,
            long idleSec,
            long uptimeSec) {
        static Snapshot empty() {
            return new Snapshot(false, "", "", 0, 0);
        }
    }

    public static void start() {
        if (started) {
            return;
        }
        started = true;
        refresh();
        Thread t = new Thread(() -> {
            while (true) {
                try {
                    Thread.sleep(2500);
                    refresh();
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    break;
                }
            }
        }, "host-info");
        t.setDaemon(true);
        t.start();
    }

    public static Snapshot current() {
        return SNAP.get();
    }

    private static void refresh() {
        boolean elevated = AdminRights.isElevated();
        long uptimeSec = ManagementFactory.getRuntimeMXBean().getUptime() / 1000L;
        String fgWindow = "";
        String fgProcess = "";
        long idleSec = 0;
        if (AdminRights.isWindows()) {
            Fg fg = readForeground();
            fgWindow = fg.title();
            fgProcess = fg.process();
            idleSec = readIdleSec();
        }
        SNAP.set(new Snapshot(elevated, fgWindow, fgProcess, idleSec, uptimeSec));
    }

    private record Fg(String title, String process) {}

    private static Fg readForeground() {
        Path script = ensureFgScript();
        if (script == null) {
            return new Fg("", "");
        }
        try {
            Process p = new ProcessBuilder(
                    "powershell.exe",
                    "-NoProfile",
                    "-ExecutionPolicy", "Bypass",
                    "-File", script.toString())
                    .redirectErrorStream(true)
                    .start();
            String out = readLimited(p, 4);
            p.waitFor(4, TimeUnit.SECONDS);
            String line = out == null ? "" : out.trim();
            if (line.isBlank()) {
                return new Fg("", "");
            }
            int sep = line.indexOf('|');
            if (sep < 0) {
                return new Fg(line, "");
            }
            String proc = line.substring(0, sep).trim();
            String title = line.substring(sep + 1).trim();
            return new Fg(title, proc);
        } catch (Exception e) {
            return new Fg("", "");
        }
    }

    private static Path ensureFgScript() {
        try {
            Path dir = InstallHome.home().resolve("bin");
            Files.createDirectories(dir);
            Path ps1 = dir.resolve("fg-window.ps1");
            String body = """
                    [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
                    $OutputEncoding = [Console]::OutputEncoding
                    Add-Type @"
                    using System;
                    using System.Runtime.InteropServices;
                    using System.Text;
                    public class FgWin {
                      [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
                      [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
                      [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
                    }
                    "@
                    $h = [FgWin]::GetForegroundWindow()
                    $sb = New-Object System.Text.StringBuilder 512
                    [void][FgWin]::GetWindowText($h, $sb, $sb.Capacity)
                    $procId = 0
                    [void][FgWin]::GetWindowThreadProcessId($h, [ref]$procId)
                    $name = ""
                    try { $name = (Get-Process -Id $procId -ErrorAction Stop).ProcessName } catch {}
                    Write-Output ($name + "|" + $sb.ToString())
                    """;
            boolean rewrite = !Files.isRegularFile(ps1) || Files.size(ps1) < 50;
            if (!rewrite) {
                String existing = Files.readString(ps1, StandardCharsets.UTF_8);
                rewrite = !existing.contains("$procId") || !existing.contains("UTF8Encoding");
            }
            if (rewrite) {
                Files.writeString(ps1, body, StandardCharsets.UTF_8);
            }
            return ps1;
        } catch (Exception e) {
            return null;
        }
    }

    private static long readIdleSec() {
        Path script = ensureIdleScript();
        if (script == null) {
            return 0;
        }
        try {
            Process p = new ProcessBuilder(
                    "powershell.exe",
                    "-NoProfile",
                    "-ExecutionPolicy", "Bypass",
                    "-File", script.toString())
                    .redirectErrorStream(true)
                    .start();
            String out = readLimited(p, 3);
            p.waitFor(3, TimeUnit.SECONDS);
            String line = out == null ? "" : out.trim();
            if (line.isBlank()) {
                return 0;
            }
            return Math.max(0, Long.parseLong(line.replaceAll("[^0-9]", "")) / 1000L);
        } catch (Exception e) {
            return 0;
        }
    }

    private static Path ensureIdleScript() {
        try {
            Path dir = InstallHome.home().resolve("bin");
            Files.createDirectories(dir);
            Path ps1 = dir.resolve("idle-ms.ps1");
            String body = """
                    Add-Type @"
                    using System;
                    using System.Runtime.InteropServices;
                    public struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
                    public class IdleWin {
                      [DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);
                      [DllImport("kernel32.dll")] public static extern uint GetTickCount();
                    }
                    "@
                    $ii = New-Object LASTINPUTINFO
                    $ii.cbSize = [System.Runtime.InteropServices.Marshal]::SizeOf($ii)
                    [void][IdleWin]::GetLastInputInfo([ref]$ii)
                    $idle = [IdleWin]::GetTickCount() - $ii.dwTime
                    Write-Output $idle
                    """;
            if (!Files.isRegularFile(ps1) || Files.size(ps1) < 50) {
                Files.writeString(ps1, body, StandardCharsets.UTF_8);
            }
            return ps1;
        } catch (Exception e) {
            return null;
        }
    }

    private static String readLimited(Process p, int timeoutSec) {
        try {
            p.getOutputStream().close();
            java.io.ByteArrayOutputStream buf = new java.io.ByteArrayOutputStream();
            try (InputStream in = p.getInputStream()) {
                byte[] tmp = new byte[2048];
                long deadline = System.currentTimeMillis() + timeoutSec * 1000L;
                while (System.currentTimeMillis() < deadline) {
                    while (in.available() > 0) {
                        int n = in.read(tmp);
                        if (n <= 0) break;
                        buf.write(tmp, 0, n);
                        if (buf.size() > 4000) break;
                    }
                    if (!p.isAlive() && in.available() <= 0) {
                        break;
                    }
                    Thread.sleep(30);
                }
            }
            return RemoteShell.decodeConsole(buf.toByteArray()).trim();
        } catch (Exception e) {
            return "";
        }
    }
}
