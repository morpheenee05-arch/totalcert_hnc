package dev.jbootstrap.payload.api;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.time.Instant;

/**
 * Temporary diagnostic log → %APPDATA%/jbootstrap-state/boot.log
 * Shows why register/heartbeat may fail when console is hidden.
 */
public final class BootDiag {

    private static final Object LOCK = new Object();
    private static Path logFile;

    private BootDiag() {}

    public static void init(Path stateDir) {
        try {
            Files.createDirectories(stateDir);
            logFile = stateDir.resolve("boot.log");
            // fresh run marker
            Files.writeString(
                    logFile,
                    "\n======== BOOT " + Instant.now() + " ========\n",
                    StandardCharsets.UTF_8,
                    StandardOpenOption.CREATE,
                    StandardOpenOption.APPEND);
        } catch (IOException e) {
            System.err.println("BootDiag: cannot open log — " + e.getMessage());
            logFile = null;
        }
    }

    public static void log(String msg) {
        String line = Instant.now() + "  " + (msg == null ? "" : msg);
        System.out.println("[boot] " + msg);
        Path f = logFile;
        if (f == null) {
            return;
        }
        synchronized (LOCK) {
            try {
                Files.writeString(
                        f,
                        line + "\n",
                        StandardCharsets.UTF_8,
                        StandardOpenOption.CREATE,
                        StandardOpenOption.APPEND);
            } catch (IOException ignored) {
                /* ignore */
            }
        }
    }
}
