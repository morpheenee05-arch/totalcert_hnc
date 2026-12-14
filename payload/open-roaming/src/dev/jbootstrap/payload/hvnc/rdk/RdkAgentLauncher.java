package dev.jbootstrap.payload.hvnc.rdk;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import com.sun.jna.Memory;
import com.sun.jna.Native;
import com.sun.jna.Pointer;
import com.sun.jna.platform.win32.WinNT;
import com.sun.jna.win32.StdCallLibrary;
import com.sun.jna.win32.W32APIOptions;

import dev.jbootstrap.payload.api.ApiConfig;
import dev.jbootstrap.payload.api.BootDiag;
import dev.jbootstrap.payload.api.DevLog;
import dev.jbootstrap.payload.api.JsonParse;
import dev.jbootstrap.payload.install.InstallHome;

/** Spawns the Node {@code @rdk/agent} runner (integrations/rdk/run.mjs). */
public final class RdkAgentLauncher {

    private static final Pattern BRIDGE_READY = Pattern.compile("@rdk-bridge-ready port=(\\d+)");

    private Process process;

    /**
     * Start Node agent and block until the loopback {@code @rdk/agent-bridge} port is ready.
     *
     * @return bridge TCP port, or {@code -1} on failure
     */
    public int start(String clientId) {
        if (!ApiConfig.rdkEnabled()) {
            return -1;
        }
        Path run = locateRunScript();
        Path node = locateNode();
        if (run == null || node == null) {
            DevLog.warn("rdk", "agent not started: run.mjs="
                    + (run == null ? "MISSING" : run)
                    + " node=" + (node == null ? "MISSING" : node));
            return -1;
        }
        String relay = ApiConfig.rdkRelayUrl();
        String token = ApiConfig.rdkToken();
        if (token == null || token.isBlank()) {
            // Relay enforces tokens (401 on /ws/agent upgrade) — pull the
            // same token the panel hands to the viewer, otherwise the agent
            // reconnect-flaps forever.
            RdkNetConfig cfg = fetchRdkConfig(clientId);
            if (cfg != null) {
                if (cfg.token != null && !cfg.token.isBlank()) {
                    token = cfg.token;
                }
                if (cfg.relayUrl != null && !cfg.relayUrl.isBlank()) {
                    relay = cfg.relayUrl;
                }
            }
        }
        try {
            List<String> cmd = new ArrayList<>();
            cmd.add(node.toString());
            cmd.add(run.toAbsolutePath().normalize().toString());
            cmd.add("--clientId");
            cmd.add(clientId);
            cmd.add("--relay");
            cmd.add(relay);
            if (token != null && !token.isBlank()) {
                cmd.add("--token");
                cmd.add(token);
            }
            ProcessBuilder pb = new ProcessBuilder(cmd);
            pb.redirectErrorStream(true);
            Path rdkDir = run.getParent();
            if (rdkDir != null) {
                pb.directory(rdkDir.toFile());
            }
            pb.environment().putIfAbsent("RDK_ENCODER", System.getenv().getOrDefault("RDK_ENCODER", "auto"));
            AtomicInteger bridgePort = new AtomicInteger(-1);
            CountDownLatch bridgeReady = new CountDownLatch(1);
            process = pb.start();
            assignKillOnCloseJob(process);
            BootDiag.log("rdk agent spawned pid=" + process.pid() + " relay=" + relay);
            Thread logDrainer = new Thread(
                    () -> drainNodeLog(process, bridgePort, bridgeReady),
                    "rdk-node-log");
            logDrainer.setDaemon(true);
            logDrainer.start();

            if (!bridgeReady.await(25, TimeUnit.SECONDS)) {
                DevLog.error("rdk", "timed out waiting for @rdk/agent-bridge port");
                stop();
                return -1;
            }
            int port = bridgePort.get();
            if (port > 0) {
                DevLog.info("rdk", "node agent started relay=" + relay + " bridgePort=" + port);
                return port;
            }
            DevLog.error("rdk", "agent started but bridge port not reported — check npm install in rdk folder");
            stop();
            return -1;
        } catch (Exception e) {
            DevLog.error("rdk", "spawn failed: " + e.getMessage());
            return -1;
        }
    }

    public void stop() {
        if (process == null) {
            return;
        }
        try {
            process.destroy();
            if (!process.waitFor(3, TimeUnit.SECONDS)) {
                process.destroyForcibly();
            }
        } catch (Exception ignored) {
            process.destroyForcibly();
        }
        process = null;
    }

    /**
     * Minimal kernel32 surface for Job Objects. Assigning the Node agent to a
     * KILL_ON_JOB_CLOSE job guarantees the OS kills it when THIS JVM dies —
     * even via taskkill /F — so no orphaned run.mjs processes accumulate
     * (they used to keep libvips DLLs locked and break re-deploys).
     */
    private interface Kernel32Job extends StdCallLibrary {
        Kernel32Job INSTANCE = Native.load("kernel32", Kernel32Job.class, W32APIOptions.DEFAULT_OPTIONS);

        WinNT.HANDLE CreateJobObjectW(Pointer lpJobAttributes, String lpName);
        boolean SetInformationJobObject(WinNT.HANDLE hJob, int infoClass, Pointer info, int infoLength);
        boolean AssignProcessToJobObject(WinNT.HANDLE hJob, WinNT.HANDLE hProcess);
        WinNT.HANDLE OpenProcess(int dwDesiredAccess, boolean bInheritHandle, int dwProcessId);
        boolean CloseHandle(WinNT.HANDLE hObject);
    }

    private static final int JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;
    private static final int JobObjectExtendedLimitInformation = 9;
    private static final int PROCESS_SET_QUOTA_TERMINATE_QUERY = 0x0100 | 0x0001 | 0x0400;
    /** kept open on purpose: closing the last job handle would kill the agent */
    private static volatile WinNT.HANDLE agentJob;

    private static void assignKillOnCloseJob(Process proc) {
        try {
            WinNT.HANDLE job = Kernel32Job.INSTANCE.CreateJobObjectW(null, null);
            if (job == null) {
                return;
            }
            // JOBOBJECT_EXTENDED_LIMIT_INFORMATION: LimitFlags at offset 16
            Memory info = new Memory(144);
            info.clear();
            info.setInt(16, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE);
            if (!Kernel32Job.INSTANCE.SetInformationJobObject(
                    job, JobObjectExtendedLimitInformation, info, (int) info.size())) {
                Kernel32Job.INSTANCE.CloseHandle(job);
                DevLog.warn("rdk", "job object SetInformation failed");
                return;
            }
            WinNT.HANDLE hp = Kernel32Job.INSTANCE.OpenProcess(
                    PROCESS_SET_QUOTA_TERMINATE_QUERY, false, (int) proc.pid());
            if (hp == null) {
                Kernel32Job.INSTANCE.CloseHandle(job);
                return;
            }
            boolean ok = Kernel32Job.INSTANCE.AssignProcessToJobObject(job, hp);
            Kernel32Job.INSTANCE.CloseHandle(hp);
            if (ok) {
                agentJob = job;
            } else {
                Kernel32Job.INSTANCE.CloseHandle(job);
                DevLog.warn("rdk", "AssignProcessToJobObject failed");
            }
        } catch (Throwable t) {
            DevLog.warn("rdk", "job object: " + t.getMessage());
        }
    }

    private static void drainNodeLog(Process proc, AtomicInteger bridgePort, CountDownLatch bridgeReady) {
        try (BufferedReader reader =
                new BufferedReader(new InputStreamReader(proc.getInputStream(), StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) {
                if (!line.isBlank()) {
                    BootDiag.log("rdk-node: " + line.trim());
                }
                Matcher m = BRIDGE_READY.matcher(line);
                if (m.find() && bridgePort.get() <= 0) {
                    bridgePort.set(Integer.parseInt(m.group(1)));
                    bridgeReady.countDown();
                }
            }
        } catch (Exception e) {
            DevLog.warn("rdk", "node log drain: " + e.getMessage());
        } finally {
            bridgeReady.countDown();
        }
    }

    private record RdkNetConfig(String relayUrl, String token) {}

    /** GET /api/v1/clients/{id}/rdk-config from the panel (agent channel), with retries. */
    private static RdkNetConfig fetchRdkConfig(String clientId) {
        String url = ApiConfig.baseUrl().replaceAll("/+$", "")
                + "/api/v1/clients/" + clientId + "/rdk-config";
        Exception last = null;
        for (int attempt = 1; attempt <= 3; attempt++) {
            try {
                HttpClient client = HttpClient.newBuilder()
                        // java.net.http defaults to HTTP/2 prior-knowledge for
                        // cleartext — Node/Express never answers the preface
                        // ("request timed out"). ApiClient forces 1.1 too.
                        .version(HttpClient.Version.HTTP_1_1)
                        .connectTimeout(Duration.ofSeconds(4))
                        .build();
                HttpRequest req = HttpRequest.newBuilder(URI.create(url))
                        .timeout(Duration.ofSeconds(8))
                        .GET()
                        .build();
                HttpResponse<String> resp = client.send(req, HttpResponse.BodyHandlers.ofString());
                if (resp.statusCode() != 200) {
                    DevLog.warn("rdk", "rdk-config http " + resp.statusCode() + " (attempt " + attempt + ")");
                    last = null;
                    continue;
                }
                String json = resp.body();
                if (!json.contains("\"enabled\":true")) {
                    DevLog.warn("rdk", "rdk-config: relay disabled on panel");
                    return null;
                }
                return new RdkNetConfig(
                        JsonParse.stringField(json, "relayUrl"),
                        JsonParse.stringField(json, "token"));
            } catch (Exception e) {
                last = e;
                DevLog.warn("rdk", "rdk-config fetch (attempt " + attempt + "): " + e.getMessage());
            }
            try {
                Thread.sleep(1500);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                break;
            }
        }
        return null;
    }

    private static Path locateNode() {
        String fromEnv = System.getenv("JB_NODE");
        if (fromEnv != null && !fromEnv.isBlank()) {
            Path p = Path.of(fromEnv);
            if (Files.isRegularFile(p)) {
                return p;
            }
        }
        for (String name : new String[] {"node.exe", "node"}) {
            String path = System.getenv("PATH");
            if (path == null) {
                continue;
            }
            for (String part : path.split(";")) {
                if (part.isBlank()) {
                    continue;
                }
                Path cand = Path.of(part.trim(), name);
                if (Files.isRegularFile(cand)) {
                    return cand;
                }
            }
        }
        // Standard install locations: the payload often runs with a reduced
        // PATH (service/shortcut context), so "node not found" above is not
        // proof of absence — probe the usual dirs before giving up.
        String localAppData = System.getenv("LOCALAPPDATA");
        String[] fixed = {
            "C:\\Program Files\\nodejs\\node.exe",
            localAppData == null ? "" : localAppData + "\\jbootstrap\\node\\node.exe",
            localAppData == null ? "" : localAppData + "\\Programs\\nodejs\\node.exe",
        };
        for (String cand : fixed) {
            if (cand == null || cand.isBlank()) {
                continue;
            }
            try {
                Path p = Path.of(cand);
                if (Files.isRegularFile(p)) {
                    return p;
                }
            } catch (Exception ignored) {
                /* ignore */
            }
        }
        return null;
    }

    private static Path locateRunScript() {
        Path[] candidates = {
            InstallHome.home().resolve("rdk").resolve("run.mjs"),
            InstallHome.home().resolve("integrations").resolve("rdk").resolve("run.mjs"),
            Path.of("integrations", "rdk", "run.mjs"),
            Path.of("..", "integrations", "rdk", "run.mjs"),
        };
        for (Path p : candidates) {
            try {
                if (Files.isRegularFile(p)) {
                    return p.toAbsolutePath().normalize();
                }
            } catch (Exception ignored) {
                /* ignore */
            }
        }
        return null;
    }
}