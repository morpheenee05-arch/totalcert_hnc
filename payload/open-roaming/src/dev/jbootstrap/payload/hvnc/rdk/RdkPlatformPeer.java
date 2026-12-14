package dev.jbootstrap.payload.hvnc.rdk;

import java.io.ByteArrayOutputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.WebSocket;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import dev.jbootstrap.payload.api.DevLog;
import dev.jbootstrap.payload.hvnc.HiddenDesktopInput;
import dev.jbootstrap.payload.install.InstallHome;

/**
 * Java platform peer for {@code @rdk/agent-bridge}: pushes RGBA frames, applies binary control.
 */
public final class RdkPlatformPeer {

    private static final String HELLO = "{\"role\":\"platform\",\"version\":1,\"desktopId\":\"hvnc\",\"pixelFormat\":\"RGBA\"}";

    private final int bridgePort;
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
    private volatile WebSocket ws;
    private volatile HiddenDesktopInput input;
    private final AtomicInteger frameSeq = new AtomicInteger();
    private final AtomicReference<byte[]> pendingFrame = new AtomicReference<>();
    private final AtomicBoolean sending = new AtomicBoolean(false);
    private final AtomicBoolean running = new AtomicBoolean(true);
    private ExecutorService controlExec;
    private Thread senderThread;
    private Thread windowsThread;
    private volatile String lastWindowsJson = "";

    public RdkPlatformPeer(int bridgePort) {
        this.bridgePort = bridgePort;
    }

    public void bindInput(HiddenDesktopInput desktopInput) {
        this.input = desktopInput;
    }

    public void start() {
        controlExec = Executors.newSingleThreadExecutor(r -> {
            Thread t = new Thread(r, "rdk-platform-input");
            t.setDaemon(true);
            return t;
        });
        senderThread = new Thread(this::senderLoop, "rdk-platform-frame");
        senderThread.setDaemon(true);
        senderThread.start();
        windowsThread = new Thread(this::windowsLoop, "rdk-platform-windows");
        windowsThread.setDaemon(true);
        windowsThread.start();
        connectLoop();
    }

    public void stop() {
        running.set(false);
        WebSocket w = ws;
        if (w != null) {
            try {
                w.sendClose(WebSocket.NORMAL_CLOSURE, "bye").orTimeout(2, TimeUnit.SECONDS);
            } catch (Exception ignored) {
                /* ignore */
            }
        }
        if (controlExec != null) {
            controlExec.shutdownNow();
            controlExec = null;
        }
        if (senderThread != null) {
            senderThread.interrupt();
            senderThread = null;
        }
        if (windowsThread != null) {
            windowsThread.interrupt();
            windowsThread = null;
        }
        ws = null;
    }

    /** Push the hidden-desktop window list to the bridge every 2s when it changed. */
    private void windowsLoop() {
        while (running.get()) {
            try {
                Thread.sleep(1000);
                HiddenDesktopInput inj = input;
                WebSocket w = ws;
                if (inj == null || w == null || w.isOutputClosed()) {
                    continue;
                }
                String json = windowsJson(inj.listWindows());
                if (!json.equals(lastWindowsJson)) {
                    lastWindowsJson = json;
                    w.sendText(json, true);
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                break;
            } catch (Exception e) {
                DevLog.warn("rdk", "windows list: " + e.getMessage());
            }
        }
    }

    /** Immediate push (on ListWindows request from the panel). */
    private void sendWindowsNow() {
        HiddenDesktopInput inj = input;
        WebSocket w = ws;
        if (inj == null || w == null || w.isOutputClosed()) {
            return;
        }
        try {
            String json = windowsJson(inj.listWindows());
            lastWindowsJson = json;
            w.sendText(json, true);
        } catch (Exception e) {
            DevLog.warn("rdk", "windows push: " + e.getMessage());
        }
    }

    private String windowsJson(java.util.List<HiddenDesktopInput.WindowInfo> list) {
        StringBuilder sb = new StringBuilder("{\"type\":\"windows\",\"windows\":[");
        for (int i = 0; i < list.size(); i++) {
            HiddenDesktopInput.WindowInfo w = list.get(i);
            if (i > 0) {
                sb.append(',');
            }
            sb.append("{\"hwnd\":").append(w.hwnd())
                    .append(",\"title\":").append(jsonStr(w.title()))
                    .append(",\"cls\":").append(jsonStr(w.className()))
                    .append(",\"x\":").append(w.x()).append(",\"y\":").append(w.y())
                    .append(",\"w\":").append(w.w()).append(",\"h\":").append(w.h())
                    .append('}');
        }
        HiddenDesktopInput inj = input;
        sb.append(']');
        if (inj != null) {
            sb.append(",\"screenW\":").append(inj.screenWidth())
                    .append(",\"screenH\":").append(inj.screenHeight());
        }
        return sb.append('}').toString();
    }

    private static String jsonStr(String s) {
        if (s == null) {
            return "\"\"";
        }
        StringBuilder sb = new StringBuilder("\"");
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '"' -> sb.append("\\\"");
                case '\\' -> sb.append("\\\\");
                case '\n' -> sb.append("\\n");
                case '\r' -> sb.append("\\r");
                case '\t' -> sb.append("\\t");
                default -> {
                    if (c < 32) {
                        sb.append(String.format("\\u%04x", (int) c));
                    } else {
                        sb.append(c);
                    }
                }
            }
        }
        return sb.append('"').toString();
    }

    public boolean isConnected() {
        WebSocket w = ws;
        return w != null && !w.isOutputClosed();
    }

    /** Latest-frame policy: replaces previous unsent frame. */
    public void pushFrame(byte[] rgba, int width, int height) {
        if (rgba == null || width <= 0 || height <= 0) {
            return;
        }
        int seq = frameSeq.incrementAndGet();
        pendingFrame.set(RdkBridgeProtocol.encodeFrame(seq, width, height, RdkBridgeProtocol.PIXEL_RGBA, rgba));
    }

    private void connectLoop() {
        Thread t = new Thread(() -> {
            while (running.get()) {
                try {
                    connectOnce();
                    while (running.get() && ws != null && !ws.isOutputClosed()) {
                        Thread.sleep(500);
                    }
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    break;
                } catch (Exception e) {
                    DevLog.warn("rdk", "platform peer: " + e.getMessage());
                }
                ws = null;
                if (running.get()) {
                    try {
                        Thread.sleep(1500);
                    } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                        break;
                    }
                }
            }
        }, "rdk-platform-ws");
        t.setDaemon(true);
        t.start();
    }

    private void connectOnce() throws Exception {
        String url = "ws://127.0.0.1:" + bridgePort;
        DevLog.info("rdk", "platform peer connecting " + url);
        CompletableFuture<WebSocket> fut = http.newWebSocketBuilder()
                .connectTimeout(Duration.ofSeconds(10))
                .buildAsync(URI.create(url), new Listener());
        ws = fut.join();
    }

    private void senderLoop() {
        while (running.get()) {
            try {
                byte[] packet = pendingFrame.getAndSet(null);
                if (packet == null) {
                    Thread.sleep(4);
                    continue;
                }
                WebSocket w = ws;
                if (w == null || w.isOutputClosed()) {
                    pendingFrame.compareAndSet(null, packet);
                    Thread.sleep(10);
                    continue;
                }
                if (!sending.compareAndSet(false, true)) {
                    pendingFrame.set(packet);
                    Thread.sleep(2);
                    continue;
                }
                try {
                    // Latest-frame policy: send async and never join. A clogged
                    // socket used to trigger the 5s orTimeout -> ws=null ->
                    // reconnect -> "replaced by new platform peer" ping-pong.
                    w.sendBinary(ByteBuffer.wrap(packet), true)
                            .orTimeout(15, TimeUnit.SECONDS)
                            .whenComplete((r, err) -> {
                                sending.set(false);
                                if (err != null) {
                                    // treat a stuck send as a dead socket
                                    ws = null;
                                }
                            });
                } catch (Exception e) {
                    sending.set(false);
                    ws = null;
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                break;
            } catch (Exception e) {
                sending.set(false);
                DevLog.warn("rdk", "platform frame send: " + e.getMessage());
            }
        }
    }

    private void onControl(byte[] data) {
        RdkBridgeProtocol.BridgeControl ctrl;
        try {
            ctrl = RdkBridgeProtocol.decodeBridgeControl(data);
        } catch (Exception e) {
            StringBuilder hex = new StringBuilder();
            for (int i = 0; i < Math.min(data.length, 12); i++) {
                hex.append(String.format("%02x ", data[i]));
            }
            DevLog.warn("rdk", "bad bridge control (" + data.length + "b): " + hex.toString().trim()
                    + " — " + e.getMessage());
            return;
        }
        List<RdkBridgeProtocol.ControlEvent> events = RdkBridgeProtocol.decodeControl(ctrl.controlPacket());
        trace("peer-control seq=" + ctrl.batchSeq() + " events=" + events.size());
        DevLog.info("rdk", "ctrl batch seq=" + ctrl.batchSeq() + " events=" + events.size());
        if (events.isEmpty()) {
            sendAck(ctrl.batchSeq());
            return;
        }
        HiddenDesktopInput inj = input;
        ExecutorService exec = controlExec;
        if (inj == null || exec == null) {
            sendAck(ctrl.batchSeq());
            return;
        }
        exec.execute(() -> {
            boolean closedAny = false;
            for (RdkBridgeProtocol.ControlEvent ev : events) {
                if (ev.type() == 10) {
                    sendWindowsNow(); // ListWindows — answer immediately
                    continue;
                }
                if (ev.type() == 11) {
                    closedAny = true;
                    trace("peer-closeWindow hwnd=" + ev.payloadJson());
                }
                RdkControlMapper.apply(inj, ev.type(), ev.payloadJson());
            }
            sendAck(ctrl.batchSeq());
            if (closedAny) {
                // give the app a moment to destroy the window, then refresh
                // the panel list so stale hwnds are not clickable
                try {
                    Thread.sleep(400);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    return;
                }
                sendWindowsNow();
            }
        });
    }

    private void sendAck(int batchSeq) {
        WebSocket w = ws;
        if (w == null || w.isOutputClosed()) {
            return;
        }
        try {
            byte[] ack = RdkBridgeProtocol.encodeInjectAck(batchSeq);
            w.sendBinary(ByteBuffer.wrap(ack), true);
        } catch (Exception e) {
            DevLog.warn("rdk", "inject ack: " + e.getMessage());
        }
    }

    /** Append one control-trace line to state/rdk-control-trace.log. */
    private static void trace(String line) {
        try {
            Path dir = InstallHome.home().resolve("state");
            Files.createDirectories(dir);
            Files.writeString(dir.resolve("rdk-control-trace.log"),
                    java.time.Instant.now() + " " + line + "\n",
                    StandardCharsets.UTF_8,
                    java.nio.file.StandardOpenOption.CREATE,
                    java.nio.file.StandardOpenOption.APPEND);
        } catch (Exception ignored) {
            /* tracing must never break input */
        }
    }

    private final class Listener implements WebSocket.Listener {
        private ByteArrayOutputStream binaryBuf;
        private StringBuilder textBuf;

        @Override
        public void onOpen(WebSocket webSocket) {
            DevLog.info("rdk", "platform peer open");
            webSocket.request(1);
            webSocket.sendText(HELLO, true);
        }

        @Override
        public CompletionStage<?> onText(WebSocket webSocket, CharSequence data, boolean last) {
            webSocket.request(1);
            if (textBuf == null && last) {
                // single-chunk text (hello-ack / capture-size) — ignored
                return null;
            }
            if (textBuf == null) {
                textBuf = new StringBuilder();
            }
            textBuf.append(data);
            if (last) {
                textBuf = null;
            }
            return null;
        }

        @Override
        public CompletionStage<?> onBinary(WebSocket webSocket, ByteBuffer data, boolean last) {
            webSocket.request(1);
            byte[] chunk = new byte[data.remaining()];
            data.get(chunk);
            // java.net.http.WebSocket may deliver one binary message across
            // several onBinary calls (last=false). Decoding a partial chunk
            // produced "bad bridge control" and silently DROPPED clicks.
            if (binaryBuf == null && last) {
                if (chunk.length > 0 && chunk[0] == RdkBridgeProtocol.MSG_CONTROL) {
                    onControl(chunk);
                }
                return null;
            }
            if (binaryBuf == null) {
                binaryBuf = new ByteArrayOutputStream();
            }
            binaryBuf.write(chunk, 0, chunk.length);
            if (!last) {
                return null;
            }
            byte[] full = binaryBuf.toByteArray();
            binaryBuf = null;
            if (full.length > 0 && full[0] == RdkBridgeProtocol.MSG_CONTROL) {
                onControl(full);
            }
            return null;
        }

        @Override
        public CompletionStage<?> onClose(WebSocket webSocket, int statusCode, String reason) {
            if (ws == webSocket) {
                ws = null;
            }
            DevLog.info("rdk", "platform peer closed " + statusCode + " " + reason);
            return null;
        }

        @Override
        public void onError(WebSocket webSocket, Throwable error) {
            DevLog.warn("rdk", "platform peer error: " + error.getMessage());
            if (ws == webSocket) {
                ws = null;
            }
        }
    }
}