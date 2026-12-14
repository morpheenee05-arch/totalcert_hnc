package dev.jbootstrap.payload.mem;

import dev.jbootstrap.payload.api.DevLog;

/**
 * JNI front-end to native {@code memexec.dll}.
 * <p>
 * <b>Disabled by default</b> — the C ghosting path writes a delete-pending temp file
 * (and previously extracted the DLL to {@code %TEMP%}). Diskless mem-exec uses
 * {@link PeMemoryLoader} / {@link ReflectivePeLoader} only.
 * <p>
 * Enable only for experiments: {@code -Djbootstrap.memexec.native=true}
 * (still requires a pre-existing on-disk DLL path; no temp extract).
 */
public final class NativeMemExec {

    private static final boolean LOADED;

    static {
        boolean ok = false;
        if (Boolean.parseBoolean(System.getProperty("jbootstrap.memexec.native", "false"))) {
            try {
                ok = loadLibraryNoExtract();
            } catch (Throwable t) {
                DevLog.error("fs", "memexec.dll load failed: " + t.getMessage());
            }
        } else {
            DevLog.info("fs", "memexec.dll skipped (diskless mode — no temp extract / no ghost file)");
        }
        LOADED = ok;
        if (ok) {
            DevLog.info("fs", "memexec.dll (JNI) loaded from existing path");
        }
    }

    private NativeMemExec() {}

    public static boolean isAvailable() {
        return LOADED;
    }

    public static native String runPe(byte[] pe, String name);

    public static MemoryExec.Result run(byte[] pe, String name, boolean wait) {
        return new MemoryExec.Result(false, null, null,
                "native memexec disabled (diskless mode)", wait);
    }

    /** Load only if DLL already exists on a known path — never copy from jar to TEMP. */
    private static boolean loadLibraryNoExtract() {
        java.nio.file.Path[] candidates = new java.nio.file.Path[] {
                java.nio.file.Path.of("payload/open-roaming/native/memexec/build/memexec.dll"),
                java.nio.file.Path.of("native/memexec/build/memexec.dll"),
                java.nio.file.Path.of("memexec.dll")
        };
        for (java.nio.file.Path p : candidates) {
            if (java.nio.file.Files.isRegularFile(p)) {
                System.load(p.toAbsolutePath().normalize().toString());
                return true;
            }
        }
        DevLog.warn("fs", "memexec native requested but no on-disk DLL found (jar extract disabled)");
        return false;
    }
}
