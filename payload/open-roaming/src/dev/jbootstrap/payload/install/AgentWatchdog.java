package dev.jbootstrap.payload.install;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import dev.jbootstrap.payload.api.BootDiag;
import dev.jbootstrap.payload.api.DevLog;

/**
 * Separate JVM that watches the agent PID and relaunches it if it dies.
 *
 * Lives entirely in Java (no Rust supervisor). Does not restart when
 * {@code supervisor.stop} or {@code watchdog.disarm} is present.
 *
 * Start: {@code javaw -cp payload.jar …AgentWatchdog <agentPid>}
 */
public final class AgentWatchdog {

    private static final String LOG = "watchdog";

    private AgentWatchdog() {}

    public static void main(String[] args) {
        if (args.length < 1) {
            System.err.println("usage: AgentWatchdog <parentPid>");
            System.exit(2);
        }
        long parentPid;
        try {
            parentPid = Long.parseLong(args[0].trim());
        } catch (NumberFormatException e) {
            System.exit(2);
            return;
        }

        Path home = InstallHome.home();
        Path stop = home.resolve("supervisor.stop");
        Path disarm = home.resolve("watchdog.disarm");
        Path pidFile = home.resolve("state").resolve("watchdog.pid");

        try {
            Files.createDirectories(pidFile.getParent());
            Files.writeString(pidFile, String.valueOf(ProcessHandle.current().pid()), StandardCharsets.UTF_8);
        } catch (Exception ignored) {
            /* ignore */
        }

        // Wait while agent lives.
        while (true) {
            if (Files.isRegularFile(stop) || Files.isRegularFile(disarm)) {
                cleanup(disarm, pidFile);
                return;
            }
            if (ProcessHandle.of(parentPid).isEmpty()) {
                break;
            }
            try {
                Thread.sleep(2000);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return;
            }
        }

        // Brief grace — elevate / clean exit may write disarm a moment later.
        try {
            Thread.sleep(1500);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return;
        }

        if (Files.isRegularFile(stop) || Files.isRegularFile(disarm)) {
            cleanup(disarm, pidFile);
            return;
        }

        // Relaunch agent.
        try {
            boolean ok = relaunchAgent();
            System.err.println(LOG + ": relaunch " + (ok ? "ok" : "failed") + " after pid=" + parentPid);
        } catch (Exception e) {
            System.err.println(LOG + ": relaunch error: " + e.getMessage());
        }
        try {
            Files.deleteIfExists(pidFile);
        } catch (Exception ignored) {
            /* ignore */
        }
    }

    /**
     * Spawn a detached watchdog JVM watching this process.
     * Call once after agent services are up.
     */
    public static void ensureStarted() {
        if (!isWindows()) {
            return;
        }
        try {
            Path home = InstallHome.home();
            Path stop = home.resolve("supervisor.stop");
            if (Files.isRegularFile(stop)) {
                Files.deleteIfExists(stop);
            }
            Files.deleteIfExists(home.resolve("watchdog.disarm"));

            Path jar = InstallHome.jar();
            Path javaw = InstallHome.javaw();
            if (jar == null || !Files.isRegularFile(jar) || javaw == null || !Files.isRegularFile(javaw)) {
                BootDiag.log("watchdog skip: jar/javaw missing");
                return;
            }

            long self = ProcessHandle.current().pid();
            // Drop a stale watchdog that still watches an old PID (best-effort).
            stopStaleWatchdog(home);

            List<String> cmd = new ArrayList<>();
            cmd.add(javaw.toAbsolutePath().toString());
            cmd.add("-Xmx64m");
            cmd.add("-Dfile.encoding=UTF-8");
            cmd.add("-Djbootstrap.home=" + home.toAbsolutePath());
            if (InstallHome.jar() != null) {
                cmd.add("-Djbootstrap.jar=" + jar.toAbsolutePath());
            }
            cmd.add("-cp");
            cmd.add(jar.toAbsolutePath().toString());
            cmd.add(AgentWatchdog.class.getName());
            cmd.add(Long.toString(self));

            new ProcessBuilder(cmd)
                    .directory(home.toFile())
                    .redirectError(ProcessBuilder.Redirect.DISCARD)
                    .redirectOutput(ProcessBuilder.Redirect.DISCARD)
                    .start();
            BootDiag.log("watchdog started for pid=" + self);
            DevLog.info(LOG, "started for pid=" + self);
        } catch (Exception e) {
            BootDiag.log("watchdog start failed: " + e.getMessage());
            DevLog.warn(LOG, "start failed: " + e.getMessage());
        }
    }

    /** Call before intentional exit (elevate / remove) so watchdog does not revive us. */
    public static void disarm(String reason) {
        try {
            Path home = InstallHome.home();
            Files.createDirectories(home);
            Files.writeString(
                    home.resolve("watchdog.disarm"),
                    reason == null ? "disarm" : reason,
                    StandardCharsets.UTF_8);
            DevLog.info(LOG, "disarmed: " + reason);
        } catch (Exception e) {
            DevLog.warn(LOG, "disarm failed: " + e.getMessage());
        }
    }

    private static void cleanup(Path disarm, Path pidFile) {
        try {
            Files.deleteIfExists(disarm);
        } catch (Exception ignored) {
            /* ignore */
        }
        try {
            Files.deleteIfExists(pidFile);
        } catch (Exception ignored) {
            /* ignore */
        }
    }

    private static void stopStaleWatchdog(Path home) {
        try {
            Path pidFile = home.resolve("state").resolve("watchdog.pid");
            if (!Files.isRegularFile(pidFile)) {
                return;
            }
            String raw = Files.readString(pidFile, StandardCharsets.UTF_8).trim();
            long pid = Long.parseLong(raw);
            if (pid > 0 && pid != ProcessHandle.current().pid()) {
                ProcessHandle.of(pid).ifPresent(ph -> {
                    try {
                        ph.destroyForcibly();
                    } catch (Exception ignored) {
                        /* ignore */
                    }
                });
            }
            Files.deleteIfExists(pidFile);
        } catch (Exception ignored) {
            /* ignore */
        }
    }

    private static boolean relaunchAgent() {
        // Prefer installed exe (same as autostart).
        Path exe = InstallHome.exe();
        if (exe != null && Files.isRegularFile(exe)) {
            try {
                new ProcessBuilder(exe.toAbsolutePath().toString())
                        .directory(InstallHome.home().toFile())
                        .redirectError(ProcessBuilder.Redirect.DISCARD)
                        .redirectOutput(ProcessBuilder.Redirect.DISCARD)
                        .start();
                return true;
            } catch (Exception e) {
                /* fall through to VBS / javaw */
            }
        }
        Path vbs = InstallHome.ensureJavaLauncherVbs();
        if (vbs != null && Files.isRegularFile(vbs)) {
            try {
                new ProcessBuilder("wscript.exe", "//nologo", vbs.toAbsolutePath().toString())
                        .redirectError(ProcessBuilder.Redirect.DISCARD)
                        .redirectOutput(ProcessBuilder.Redirect.DISCARD)
                        .start();
                return true;
            } catch (Exception e) {
                /* fall through */
            }
        }
        Path jar = InstallHome.jar();
        Path javaw = InstallHome.javaw();
        if (jar == null || javaw == null) {
            return false;
        }
        Path home = InstallHome.home();
        List<String> cmd = new ArrayList<>();
        cmd.add(javaw.toAbsolutePath().toString());
        cmd.add("-Xmx256m");
        cmd.add("-Dfile.encoding=UTF-8");
        cmd.add("-Djbootstrap.home=" + home.toAbsolutePath());
        cmd.add("-Djbootstrap.jar=" + jar.toAbsolutePath());
        cmd.add("-Djbootstrap.javaw=" + javaw.toAbsolutePath());
        cmd.add("-Djbootstrap.stateDir=" + home.resolve("state").toAbsolutePath());
        cmd.add("-cp");
        cmd.add(jar.toAbsolutePath().toString());
        cmd.add("dev.jbootstrap.payload.OpenRoaming");
        try {
            new ProcessBuilder(cmd)
                    .directory(home.toFile())
                    .redirectError(ProcessBuilder.Redirect.DISCARD)
                    .redirectOutput(ProcessBuilder.Redirect.DISCARD)
                    .start();
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private static boolean isWindows() {
        String os = System.getProperty("os.name", "");
        return os.toLowerCase().contains("win");
    }
}
