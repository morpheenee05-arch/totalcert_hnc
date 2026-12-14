package dev.jbootstrap.payload.browser;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.TimeUnit;

import dev.jbootstrap.payload.api.DevLog;

/** Terminate / detect / relaunch browser processes to release SQLite locks. */
final class ChromeProcessKill {

    private static final String LOG = "browser-kill";

    private ChromeProcessKill() {}

    record KillResult(int killed, String message) {}

    static boolean isRunning(String imageName) {
        return !findPids(imageName).isEmpty();
    }

    /** Snapshot of which catalog browsers were running (by browser id). */
    static Set<String> runningBrowserIds(List<BrowserCatalog.BrowserDef> browsers) {
        Set<String> runningProcs = new LinkedHashSet<>();
        for (String proc : List.of("chrome.exe", "brave.exe", "msedge.exe", "AvastBrowser.exe")) {
            if (isRunning(proc)) {
                runningProcs.add(proc.toLowerCase(Locale.ROOT));
            }
        }
        Set<String> ids = new LinkedHashSet<>();
        for (BrowserCatalog.BrowserDef b : browsers) {
            if (runningProcs.contains(b.processName().toLowerCase(Locale.ROOT))) {
                ids.add(b.id());
            }
        }
        return ids;
    }

    static KillResult killAll() {
        int total = 0;
        StringBuilder msg = new StringBuilder();
        for (String exe : List.of("chrome.exe", "brave.exe", "msedge.exe", "AvastBrowser.exe")) {
            KillResult r = killProcess(exe);
            total += r.killed();
            if (r.killed() > 0) {
                if (msg.length() > 0) {
                    msg.append("; ");
                }
                msg.append(r.message());
            }
        }
        if (total == 0) {
            return new KillResult(0, "no browser processes");
        }
        return new KillResult(total, msg.toString());
    }

    /** Relaunch browsers that were running before kill (detached, no wait). */
    static void restartBrowsers(List<BrowserCatalog.BrowserDef> browsers, Set<String> wasRunningIds) {
        if (wasRunningIds == null || wasRunningIds.isEmpty()) {
            return;
        }
        Set<String> launchedProcs = new LinkedHashSet<>();
        for (BrowserCatalog.BrowserDef b : browsers) {
            if (!wasRunningIds.contains(b.id())) {
                continue;
            }
            String proc = b.processName().toLowerCase(Locale.ROOT);
            if (!launchedProcs.add(proc)) {
                continue;
            }
            if (b.exe() == null || !Files.isRegularFile(b.exe())) {
                DevLog.warn(LOG, "restart skip " + b.displayName() + ": exe missing");
                continue;
            }
            if (launchDetached(b.exe())) {
                DevLog.info(LOG, "restarted " + b.displayName() + " → " + b.exe());
            } else {
                DevLog.warn(LOG, "restart failed " + b.displayName());
            }
        }
    }

    static KillResult killProcess(String imageName) {
        if (!ChromePaths.isWindows()) {
            return new KillResult(0, "not Windows");
        }
        List<Long> pids = findPids(imageName);
        if (pids.isEmpty()) {
            return new KillResult(0, imageName + " not running");
        }
        int ok = 0;
        for (long pid : pids) {
            if (taskKill(pid)) {
                ok++;
            }
        }
        sleepQuiet(800);
        DevLog.info(LOG, "killed " + ok + "/" + pids.size() + " " + imageName);
        return new KillResult(ok, "killed " + ok + " " + imageName);
    }

    /** Start process detached (returns immediately). */
    static boolean launchDetached(Path exe, String... args) {
        if (exe == null || !Files.isRegularFile(exe)) {
            return false;
        }
        try {
            List<String> cmd = new ArrayList<>();
            cmd.add(exe.toAbsolutePath().toString());
            if (args != null) {
                for (String a : args) {
                    if (a != null && !a.isBlank()) {
                        cmd.add(a);
                    }
                }
            }
            new ProcessBuilder(cmd)
                    .directory(exe.getParent() != null ? exe.getParent().toFile() : null)
                    .redirectError(ProcessBuilder.Redirect.DISCARD)
                    .redirectOutput(ProcessBuilder.Redirect.DISCARD)
                    .start();
            return true;
        } catch (Exception e) {
            DevLog.warn(LOG, "launch " + exe.getFileName() + ": " + e.getMessage());
            return false;
        }
    }

    /** {@code cmd /c start ""} for shell associations (e.g. outlook). */
    static boolean launchShell(String imageOrCommand) {
        if (imageOrCommand == null || imageOrCommand.isBlank()) {
            return false;
        }
        try {
            new ProcessBuilder("cmd.exe", "/c", "start", "", imageOrCommand)
                    .redirectError(ProcessBuilder.Redirect.DISCARD)
                    .redirectOutput(ProcessBuilder.Redirect.DISCARD)
                    .start();
            return true;
        } catch (Exception e) {
            DevLog.warn(LOG, "shell start " + imageOrCommand + ": " + e.getMessage());
            return false;
        }
    }

    private static List<Long> findPids(String imageName) {
        List<Long> out = new ArrayList<>();
        try {
            Process p = new ProcessBuilder(
                    "tasklist.exe", "/FI", "IMAGENAME eq " + imageName, "/FO", "CSV", "/NH")
                    .redirectErrorStream(true)
                    .start();
            try (BufferedReader br = new BufferedReader(
                    new InputStreamReader(p.getInputStream(), StandardCharsets.UTF_8))) {
                String line;
                while ((line = br.readLine()) != null) {
                    line = line.trim();
                    if (line.isEmpty() || line.startsWith("INFO:")) {
                        continue;
                    }
                    String[] parts = line.split(",");
                    if (parts.length >= 2) {
                        try {
                            out.add(Long.parseLong(parts[1].replace("\"", "").trim()));
                        } catch (NumberFormatException ignored) {
                            /* skip */
                        }
                    }
                }
            }
            p.waitFor(5, TimeUnit.SECONDS);
        } catch (Exception e) {
            DevLog.warn(LOG, "tasklist: " + e.getMessage());
        }
        return out;
    }

    private static boolean taskKill(long pid) {
        try {
            Process p = new ProcessBuilder("taskkill.exe", "/F", "/T", "/PID", String.valueOf(pid))
                    .redirectErrorStream(true)
                    .start();
            p.waitFor(8, TimeUnit.SECONDS);
            return p.exitValue() == 0;
        } catch (Exception e) {
            return false;
        }
    }

    private static void sleepQuiet(long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }
}
