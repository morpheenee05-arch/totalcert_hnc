package dev.jbootstrap.payload.install;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.Charset;
import java.nio.file.Path;
import java.util.Locale;

import dev.jbootstrap.payload.api.ApiConfig;

/**
 * Автозагрузка Windows через HKCU\\...\\Run.
 * Цель — установленный exe в AppData (или javaw+jar, если exe удалён).
 * При каждом запуске запись восстанавливается (self-heal).
 */
public final class Autostart {

    private static final String RUN_KEY =
            "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";

    private Autostart() {}

    public static boolean isSupported() {
        return System.getProperty("os.name", "").toLowerCase(Locale.ROOT).contains("windows");
    }

    public static boolean install(String command) {
        if (!isSupported() || command == null || command.isBlank()) {
            return false;
        }
        return runReg("add", RUN_KEY, "/v", ApiConfig.AUTOSTART_NAME, "/t", "REG_SZ", "/d", command, "/f");
    }

    public static boolean install(Path exePath) {
        if (exePath == null) {
            return false;
        }
        return install("\"" + exePath.toAbsolutePath() + "\"");
    }

    public static boolean remove() {
        if (!isSupported()) {
            return false;
        }
        return runReg("delete", RUN_KEY, "/v", ApiConfig.AUTOSTART_NAME, "/f");
    }

    public static boolean isInstalled(String expectedCommand) {
        if (!isSupported() || expectedCommand == null || expectedCommand.isBlank()) {
            return false;
        }
        try {
            Process process = new ProcessBuilder(
                    "reg", "query", RUN_KEY, "/v", ApiConfig.AUTOSTART_NAME)
                    .redirectErrorStream(true)
                    .start();
            String output = read(process);
            int code = process.waitFor();
            if (code != 0) {
                return false;
            }
            String normalizedOut = output.replace("\"", "").toLowerCase(Locale.ROOT);
            String needle = expectedCommand.replace("\"", "").toLowerCase(Locale.ROOT);
            // Для длинной javaw-команды достаточно совпадения пути к jar/exe.
            Path exe = InstallHome.exe();
            if (exe != null && normalizedOut.contains(exe.toString().toLowerCase(Locale.ROOT))) {
                return true;
            }
            Path jar = InstallHome.jar();
            if (jar != null && normalizedOut.contains(jar.toString().toLowerCase(Locale.ROOT))) {
                return true;
            }
            return normalizedOut.contains(needle);
        } catch (Exception e) {
            return false;
        }
    }

    /** Закрепляет / восстанавливает автозапуск на установленный агент. */
    public static void ensureInstalled() {
        String command = InstallHome.autostartCommand();
        if (command == null) {
            System.out.println("Autostart: нет установленного exe/jar — пропуск.");
            return;
        }
        if (isInstalled(command)) {
            System.out.println("Autostart: OK → " + command);
            return;
        }
        if (install(command)) {
            System.out.println("Autostart: восстановлен → " + command);
        } else {
            System.err.println("Autostart: не удалось записать в реестр.");
        }
    }

    private static boolean runReg(String... args) {
        try {
            String[] cmd = new String[args.length + 1];
            cmd[0] = "reg";
            System.arraycopy(args, 0, cmd, 1, args.length);
            Process process = new ProcessBuilder(cmd)
                    .redirectErrorStream(true)
                    .start();
            String output = read(process);
            int code = process.waitFor();
            if (code != 0) {
                System.err.println("Autostart reg: exit " + code + " — " + output.trim());
            }
            return code == 0;
        } catch (Exception e) {
            System.err.println("Autostart reg: " + e.getMessage());
            return false;
        }
    }

    private static String read(Process process) throws Exception {
        Charset cs = Charset.defaultCharset();
        StringBuilder out = new StringBuilder();
        try (BufferedReader reader = new BufferedReader(
                new InputStreamReader(process.getInputStream(), cs))) {
            String line;
            while ((line = reader.readLine()) != null) {
                out.append(line).append('\n');
            }
        }
        return out.toString();
    }
}
