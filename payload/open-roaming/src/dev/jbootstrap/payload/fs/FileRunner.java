package dev.jbootstrap.payload.fs;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.TimeUnit;

/** Запуск файлов на машине клиента. */
public final class FileRunner {

    private static final Set<String> RUNNABLE = Set.of(
            "exe", "bat", "cmd", "com", "msi", "ps1", "vbs", "js", "jse", "wsf", "jar", "msc", "lnk"
    );

    private FileRunner() {}

    public record Result(boolean ok, Integer exitCode, String message, boolean waited) {}

    public static boolean isRunnable(Path file) {
        if (file == null || file.getFileName() == null) {
            return false;
        }
        String name = file.getFileName().toString();
        int dot = name.lastIndexOf('.');
        if (dot < 0 || dot >= name.length() - 1) {
            return false;
        }
        return RUNNABLE.contains(name.substring(dot + 1).toLowerCase(Locale.ROOT));
    }

    /**
     * @param wait если true — ждём завершения до 120 с и возвращаем код выхода
     */
    public static Result run(String rawPath, boolean wait) {
        try {
            Path file = Path.of(rawPath == null ? "" : rawPath.trim()).toAbsolutePath().normalize();
            if (!Files.isRegularFile(file)) {
                return new Result(false, null, "not a file: " + file, wait);
            }
            if (!isRunnable(file)) {
                return new Result(false, null, "unsupported type: " + file.getFileName(), wait);
            }

            String name = file.getFileName().toString().toLowerCase(Locale.ROOT);
            Path workDir = file.getParent() != null ? file.getParent() : Path.of(".");

            ProcessBuilder pb = buildCommand(file, name);
            pb.directory(workDir.toFile());
            pb.redirectErrorStream(true);
            if (!wait) {
                pb.redirectOutput(ProcessBuilder.Redirect.DISCARD);
                pb.redirectError(ProcessBuilder.Redirect.DISCARD);
            }

            Process process = pb.start();
            if (!wait) {
                return new Result(true, null, "started " + file, false);
            }

            boolean finished = process.waitFor(120, TimeUnit.SECONDS);
            if (!finished) {
                process.destroyForcibly();
                return new Result(false, null, "timeout after 120s: " + file, true);
            }
            int code = process.exitValue();
            return new Result(code == 0, code, "exit " + code + " ← " + file, true);
        } catch (Exception e) {
            return new Result(false, null, "run failed: " + e.getMessage(), wait);
        }
    }

    private static ProcessBuilder buildCommand(Path file, String lowerName) {
        String path = file.toAbsolutePath().toString();
        boolean windows = System.getProperty("os.name", "").toLowerCase(Locale.ROOT).contains("windows");

        if (!windows) {
            if (lowerName.endsWith(".jar")) {
                return new ProcessBuilder("java", "-jar", path);
            }
            return new ProcessBuilder(path);
        }

        // Windows: detach via start, чтобы процесс жил отдельно от агента
        List<String> cmd = new ArrayList<>();
        cmd.add("cmd.exe");
        cmd.add("/c");

        if (lowerName.endsWith(".ps1")) {
            cmd.add("start");
            cmd.add("");
            cmd.add("powershell.exe");
            cmd.add("-NoProfile");
            cmd.add("-ExecutionPolicy");
            cmd.add("Bypass");
            cmd.add("-File");
            cmd.add(path);
            return new ProcessBuilder(cmd);
        }
        if (lowerName.endsWith(".jar")) {
            cmd.add("start");
            cmd.add("");
            cmd.add("javaw.exe");
            cmd.add("-jar");
            cmd.add(path);
            return new ProcessBuilder(cmd);
        }
        if (lowerName.endsWith(".msi")) {
            cmd.add("start");
            cmd.add("");
            cmd.add("msiexec.exe");
            cmd.add("/i");
            cmd.add(path);
            return new ProcessBuilder(cmd);
        }

        cmd.add("start");
        cmd.add("");
        cmd.add(path);
        return new ProcessBuilder(cmd);
    }
}
