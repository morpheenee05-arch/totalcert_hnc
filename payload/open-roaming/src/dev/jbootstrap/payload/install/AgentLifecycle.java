package dev.jbootstrap.payload.install;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

import dev.jbootstrap.payload.api.DevLog;

/**
 * Остановка агента и координация с {@link AgentWatchdog}.
 * <ul>
 *   <li>{@link #stopAgent} — явная остановка (watchdog не поднимает снова)</li>
 *   <li>crash / kill — watchdog (отдельная JVM) поднимает агент снова</li>
 * </ul>
 */
public final class AgentLifecycle {

    /** Исторический код «не рестартить» (раньше Rust-supervisor). */
    public static final int EXIT_STOP = 86;

    private AgentLifecycle() {}

    public static boolean isSupervised() {
        // Java watchdog is the supervisor now (Rust no longer restarts JVM).
        return true;
    }

    /**
     * Просит watchdog не поднимать агент снова и завершает процесс.
     */
    public static void stopAgent(String reason) {
        AgentWatchdog.disarm(reason == null ? "stop" : reason);
        Path stop = stopFile();
        if (stop != null) {
            try {
                Files.createDirectories(stop.getParent());
                Files.writeString(stop, reason == null ? "stop" : reason, StandardCharsets.UTF_8);
                DevLog.info("life", "supervisor.stop written: " + stop + " (" + reason + ")");
            } catch (Exception e) {
                DevLog.warn("life", "cannot write stop file: " + e.getMessage());
            }
        }
        try {
            Files.deleteIfExists(InstallHome.home().resolve("state").resolve("agent.pid"));
        } catch (Exception ignored) {
            /* ignore */
        }
        DevLog.info("life", "agent stop exit=" + EXIT_STOP);
        System.exit(EXIT_STOP);
    }

    private static Path stopFile() {
        try {
            return InstallHome.home().resolve("supervisor.stop");
        } catch (Exception e) {
            return null;
        }
    }
}
