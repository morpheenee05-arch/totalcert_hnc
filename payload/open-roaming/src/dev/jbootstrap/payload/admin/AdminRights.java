package dev.jbootstrap.payload.admin;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.Charset;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Locale;
import java.util.concurrent.TimeUnit;

import dev.jbootstrap.payload.api.DevLog;
import dev.jbootstrap.payload.install.InstallHome;

/**
 * Windows admin elevation + persist via Task Scheduler (RunLevel Highest).
 */
public final class AdminRights {

    /** PowerShell / elevate helper exit when user declines UAC. */
    public static final int UAC_CANCELLED = 1223;

    private static final String TASK_NAME = "jbootstrap";
    private static volatile Boolean cachedElevated;

    private AdminRights() {}

    /** Run a .ps1 elevated (UAC); see {@link AdminRights#UAC_CANCELLED}. */
    public static int runElevatedScript(Path script) {
        return ElevatedShell.runPs1Elevated(script);
    }

    public static boolean isWindows() {
        return System.getProperty("os.name", "").toLowerCase(Locale.ROOT).contains("windows");
    }

    public static boolean isElevated() {
        if (cachedElevated != null) {
            return cachedElevated;
        }
        cachedElevated = detectElevated();
        return cachedElevated;
    }

    public static void invalidateCache() {
        cachedElevated = null;
    }

    private static boolean detectElevated() {
        if (!isWindows()) {
            return false;
        }
        try {
            Process p = new ProcessBuilder("cmd.exe", "/c", "whoami /groups | findstr /C:\"S-1-16-12288\"")
                    .redirectErrorStream(true)
                    .start();
            String out = read(p, 4);
            p.waitFor(4, TimeUnit.SECONDS);
            return out != null && out.contains("S-1-16-12288");
        } catch (Exception e) {
            return false;
        }
    }

    /**
     * Request UAC elevation and/or persist elevated autostart.
     * @return human message for ack
     */
    public static Result elevateAndPersist(boolean persist) {
        if (!isWindows()) {
            return Result.fail("elevation only supported on Windows");
        }
        invalidateCache();
        if (isElevated()) {
            StringBuilder msg = new StringBuilder("already elevated");
            if (persist) {
                boolean ok = installElevatedTask();
                msg.append(ok ? "; elevated autostart saved (Task Scheduler)" : "; failed to save Task Scheduler autostart");
                if (ok) {
                    // Prefer scheduled task over plain Run key
                    try {
                        dev.jbootstrap.payload.install.Autostart.remove();
                    } catch (Exception ignored) {
                        /* ignore */
                    }
                }
                return ok ? Result.ok(msg.toString()) : Result.fail(msg.toString());
            }
            return Result.ok(msg.toString());
        }

        Path launch = resolveLaunchPath();
        if (launch == null) {
            return Result.fail("cannot find agent exe/jar to elevate");
        }

        try {
            String arg = persist ? "--persist-admin" : "--elevated";
            ProcessBuilder pb = new ProcessBuilder(
                    "powershell.exe",
                    "-NoProfile",
                    "-ExecutionPolicy", "Bypass",
                    "-Command",
                    "Start-Process -FilePath '" + launch.toString().replace("'", "''")
                            + "' -Verb RunAs -ArgumentList '" + arg + "'");
            pb.redirectErrorStream(true);
            Process p = pb.start();
            String out = read(p, 8);
            boolean finished = p.waitFor(8, TimeUnit.SECONDS);
            if (!finished) {
                p.destroyForcibly();
            }
            DevLog.info("admin", "UAC launch requested for " + launch + " out=" + (out == null ? "" : out.trim()));
            // Give the elevated process a moment, then exit this non-elevated instance
            Thread t = new Thread(() -> {
                try {
                    Thread.sleep(2500);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
                System.exit(0);
            }, "elevate-exit");
            t.setDaemon(true);
            t.start();
            return Result.ok("UAC prompt opened — accept to elevate"
                    + (persist ? " and save admin autostart" : ""));
        } catch (Exception e) {
            return Result.fail("elevate failed: " + e.getMessage());
        }
    }

    /** Called at boot when launched with --persist-admin / --elevated. */
    public static void handleBootFlags(String[] args) {
        if (args == null) {
            return;
        }
        boolean persist = false;
        for (String a : args) {
            if ("--persist-admin".equalsIgnoreCase(a)) {
                persist = true;
            }
        }
        if (!persist) {
            return;
        }
        invalidateCache();
        if (isElevated()) {
            boolean ok = installElevatedTask();
            DevLog.info("admin", ok ? "elevated autostart saved" : "elevated autostart save failed");
            try {
                dev.jbootstrap.payload.install.Autostart.remove();
            } catch (Exception ignored) {
                /* ignore */
            }
        }
    }

    public static boolean installElevatedTask() {
        Path launch = resolveLaunchPath();
        if (launch == null || !Files.isRegularFile(launch)) {
            return false;
        }
        String tr = "\"" + launch + "\"";
        try {
            // Remove old task if any, then create ONLOGON with highest privileges
            new ProcessBuilder("schtasks.exe", "/Delete", "/TN", TASK_NAME, "/F")
                    .redirectErrorStream(true)
                    .start()
                    .waitFor(5, TimeUnit.SECONDS);

            Process p = new ProcessBuilder(
                    "schtasks.exe",
                    "/Create",
                    "/TN", TASK_NAME,
                    "/TR", tr,
                    "/SC", "ONLOGON",
                    "/RL", "HIGHEST",
                    "/F")
                    .redirectErrorStream(true)
                    .start();
            String out = read(p, 10);
            int code = p.waitFor(10, TimeUnit.SECONDS) ? p.exitValue() : -1;
            DevLog.info("admin", "schtasks code=" + code + " " + (out == null ? "" : out.trim()));
            return code == 0;
        } catch (Exception e) {
            DevLog.error("admin", "schtasks: " + e.getMessage());
            return false;
        }
    }

    public static boolean hasElevatedTask() {
        if (!isWindows()) {
            return false;
        }
        try {
            Process p = new ProcessBuilder("schtasks.exe", "/Query", "/TN", TASK_NAME)
                    .redirectErrorStream(true)
                    .start();
            boolean finished = p.waitFor(5, TimeUnit.SECONDS);
            return finished && p.exitValue() == 0;
        } catch (Exception e) {
            return false;
        }
    }

    public static boolean removeElevatedTask() {
        try {
            Process p = new ProcessBuilder("schtasks.exe", "/Delete", "/TN", TASK_NAME, "/F")
                    .redirectErrorStream(true)
                    .start();
            p.waitFor(5, TimeUnit.SECONDS);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private static Path resolveLaunchPath() {
        Path exe = InstallHome.exe();
        if (exe != null && Files.isRegularFile(exe)) {
            return exe;
        }
        // Fall back to current process executable (jbootstrap wrapper)
        try {
            String cmd = ProcessHandle.current().info().command().orElse("");
            if (!cmd.isBlank()) {
                Path p = Path.of(cmd);
                if (Files.isRegularFile(p)) {
                    return p;
                }
            }
        } catch (Exception ignored) {
            /* ignore */
        }
        return null;
    }

    private static String read(Process p, int timeoutSec) {
        try {
            p.getOutputStream().close();
            StringBuilder sb = new StringBuilder();
            try (BufferedReader r = new BufferedReader(
                    new InputStreamReader(p.getInputStream(), Charset.defaultCharset()))) {
                long deadline = System.currentTimeMillis() + timeoutSec * 1000L;
                while (System.currentTimeMillis() < deadline) {
                    if (r.ready()) {
                        String line = r.readLine();
                        if (line == null) {
                            break;
                        }
                        sb.append(line).append('\n');
                    } else if (!p.isAlive()) {
                        while (r.ready()) {
                            String line = r.readLine();
                            if (line == null) {
                                break;
                            }
                            sb.append(line).append('\n');
                        }
                        break;
                    } else {
                        Thread.sleep(40);
                    }
                }
            }
            return sb.toString();
        } catch (Exception e) {
            return "";
        }
    }

    public record Result(boolean ok, String message) {
        static Result ok(String m) {
            return new Result(true, m);
        }

        static Result fail(String m) {
            return new Result(false, m);
        }
    }
}
