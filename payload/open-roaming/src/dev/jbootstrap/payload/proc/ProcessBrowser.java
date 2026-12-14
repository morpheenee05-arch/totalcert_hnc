package dev.jbootstrap.payload.proc;

import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.Optional;

import dev.jbootstrap.payload.api.Json;
import dev.jbootstrap.payload.shell.RemoteShell;

/** Snapshot of running processes (pid/ppid tree). */
public final class ProcessBrowser {

    private ProcessBrowser() {}

    public record Entry(long pid, long ppid, String name, String path, long memoryMb) {}

    public record Snapshot(List<Entry> processes, String error) {}

    public static Snapshot list() {
        List<Entry> out = new ArrayList<>();
        try {
            ProcessHandle.allProcesses()
                    .forEach(ph -> {
                        try {
                            long pid = ph.pid();
                            long ppid = ph.parent().map(ProcessHandle::pid).orElse(0L);
                            ProcessHandle.Info info = ph.info();
                            String command = info.command().orElse("");
                            String name = nameFrom(command, info);
                            if (name.isBlank()) {
                                name = "pid-" + pid;
                            }
                            out.add(new Entry(pid, ppid, name, command, 0));
                        } catch (Exception ignored) {
                            /* process may have exited */
                        }
                    });
            out.sort(Comparator.comparing(Entry::name, String.CASE_INSENSITIVE_ORDER)
                    .thenComparingLong(Entry::pid));
            enrichMemory(out);
            return new Snapshot(out, null);
        } catch (Exception e) {
            return new Snapshot(List.of(), e.getMessage());
        }
    }

    private static String nameFrom(String command, ProcessHandle.Info info) {
        if (command != null && !command.isBlank()) {
            try {
                Path p = Path.of(command);
                Path file = p.getFileName();
                if (file != null) {
                    return file.toString();
                }
            } catch (Exception ignored) {
                /* fall through */
            }
            int slash = Math.max(command.lastIndexOf('\\'), command.lastIndexOf('/'));
            return slash >= 0 ? command.substring(slash + 1) : command;
        }
        Optional<String[]> args = info.arguments();
        if (args.isPresent() && args.get().length > 0) {
            return args.get()[0];
        }
        return "";
    }

    /** Best-effort WorkingSet via PowerShell (non-fatal). */
    private static void enrichMemory(List<Entry> list) {
        if (list.isEmpty()) {
            return;
        }
        String os = System.getProperty("os.name", "").toLowerCase(Locale.ROOT);
        if (!os.contains("windows")) {
            return;
        }
        try {
            Process p = new ProcessBuilder(
                    "powershell.exe",
                    "-NoProfile",
                    "-Command",
                    "Get-Process | Select-Object Id,WorkingSet64 | ConvertTo-Csv -NoTypeInformation")
                    .redirectErrorStream(true)
                    .start();
            String csv = RemoteShell.decodeConsole(p.getInputStream().readAllBytes());
            p.waitFor(8, java.util.concurrent.TimeUnit.SECONDS);
            java.util.Map<Long, Long> mem = new java.util.HashMap<>();
            for (String line : csv.split("\r?\n")) {
                line = line.trim();
                if (line.isEmpty() || line.startsWith("\"Id\"")) {
                    continue;
                }
                // "1234","567890"
                String[] parts = line.replace("\"", "").split(",");
                if (parts.length < 2) {
                    continue;
                }
                try {
                    long id = Long.parseLong(parts[0].trim());
                    long ws = Long.parseLong(parts[1].trim());
                    mem.put(id, Math.max(0, ws / (1024 * 1024)));
                } catch (NumberFormatException ignored) {
                    /* skip */
                }
            }
            for (int i = 0; i < list.size(); i++) {
                Entry e = list.get(i);
                Long mb = mem.get(e.pid());
                if (mb != null) {
                    list.set(i, new Entry(e.pid(), e.ppid(), e.name(), e.path(), mb));
                }
            }
        } catch (Exception ignored) {
            /* memory optional */
        }
    }

    public static String toJson(Snapshot snap, String clientId, String commandId) {
        StringBuilder arr = new StringBuilder("[");
        List<Entry> procs = snap.processes();
        for (int i = 0; i < procs.size(); i++) {
            Entry e = procs.get(i);
            if (i > 0) {
                arr.append(',');
            }
            arr.append('{')
                    .append(Json.longField("pid", e.pid())).append(',')
                    .append(Json.longField("ppid", e.ppid())).append(',')
                    .append(Json.stringField("name", e.name())).append(',')
                    .append(Json.stringField("path", e.path() == null ? "" : e.path())).append(',')
                    .append(Json.longField("memoryMb", e.memoryMb()))
                    .append('}');
        }
        arr.append(']');
        return "{"
                + Json.stringField("clientId", clientId) + ","
                + Json.stringField("commandId", commandId == null ? "" : commandId) + ","
                + Json.longField("updatedAt", System.currentTimeMillis()) + ","
                + Json.stringField("error", snap.error() == null ? "" : snap.error()) + ","
                + "\"processes\":" + arr
                + "}";
    }

    public static KillResult kill(long pid, boolean force) {
        if (pid <= 0) {
            return new KillResult(false, "invalid pid");
        }
        try {
            Optional<ProcessHandle> opt = ProcessHandle.of(pid);
            if (opt.isEmpty()) {
                return new KillResult(false, "process " + pid + " not found");
            }
            ProcessHandle ph = opt.get();
            String name = nameFrom(ph.info().command().orElse(""), ph.info());
            boolean ok = force ? ph.destroyForcibly() : ph.destroy();
            if (!ok && !force) {
                ok = ph.destroyForcibly();
                force = true;
            }
            // Windows fallback
            if (!ok && System.getProperty("os.name", "").toLowerCase(Locale.ROOT).contains("windows")) {
                java.util.List<String> args = new java.util.ArrayList<>();
                args.add("taskkill.exe");
                if (force) {
                    args.add("/F");
                }
                args.add("/T");
                args.add("/PID");
                args.add(String.valueOf(pid));
                Process t = new ProcessBuilder(args).redirectErrorStream(true).start();
                t.waitFor(5, java.util.concurrent.TimeUnit.SECONDS);
                ok = ProcessHandle.of(pid).map(h -> !h.isAlive()).orElse(true);
                if (!ok) {
                    Process t2 = new ProcessBuilder("taskkill.exe", "/F", "/T", "/PID", String.valueOf(pid))
                            .redirectErrorStream(true)
                            .start();
                    t2.waitFor(5, java.util.concurrent.TimeUnit.SECONDS);
                    ok = ProcessHandle.of(pid).map(h -> !h.isAlive()).orElse(true);
                    force = true;
                }
            }
            String how = force ? "force-killed" : "stopped";
            return ok
                    ? new KillResult(true, how + " " + name + " (" + pid + ")")
                    : new KillResult(false, "failed to kill " + name + " (" + pid + ")");
        } catch (Exception e) {
            return new KillResult(false, "kill error: " + e.getMessage());
        }
    }

    public record KillResult(boolean ok, String message) {}
}
