package com.chromereader.util;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.TimeUnit;

/** Завершить процессы Chromium-браузеров перед чтением SQLite. */
public final class ChromeProcessKill {

    private ChromeProcessKill() {
    }

    public record KillResult(int killed, String message) {}

    public static KillResult killAll() {
        int total = 0;
        StringBuilder msg = new StringBuilder();
        for (String exe : List.of("chrome.exe", "brave.exe", "msedge.exe", "AvastBrowser.exe")) {
            KillResult r = killImage(exe);
            total += r.killed();
            if (r.killed() > 0) {
                if (msg.length() > 0) {
                    msg.append("; ");
                }
                msg.append(r.message());
            }
        }
        if (total == 0) {
            return new KillResult(0, "Браузеры не запущены");
        }
        sleepQuiet(1000);
        return new KillResult(total, msg.toString());
    }

    private static KillResult killImage(String imageName) {
        List<Long> pids = findPids(imageName);
        if (pids.isEmpty()) {
            return new KillResult(0, imageName + " не запущен");
        }
        int ok = 0;
        for (long pid : pids) {
            if (taskKill(pid)) {
                ok++;
            }
        }
        return new KillResult(ok, "Завершено " + ok + " " + imageName);
    }

    private static List<Long> findPids(String imageName) {
        List<Long> out = new ArrayList<>();
        try {
            Process p = new ProcessBuilder("tasklist.exe", "/FI", "IMAGENAME eq " + imageName, "/FO", "CSV", "/NH")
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
        } catch (Exception ignored) {
            /* ignore */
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
