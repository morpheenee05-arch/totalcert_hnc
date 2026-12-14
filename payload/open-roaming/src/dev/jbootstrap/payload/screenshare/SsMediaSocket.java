package dev.jbootstrap.payload.screenshare;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.WebSocket;
import java.nio.ByteBuffer;
import java.time.Duration;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;

import dev.jbootstrap.payload.api.ApiConfig;
import dev.jbootstrap.payload.api.DevLog;
import dev.jbootstrap.payload.api.HttpProxy;

/**
 * WebSocket media uplink for ScreenShare (video JPEG + PCM audio).
 * Single-flight send queue — JDK WebSocket allows only one pending send.
 */
public final class SsMediaSocket {

    private static final AtomicReference<SsMediaSocket> INST = new AtomicReference<>();

    private final String clientId;
    private final HttpClient http = buildHttp();

    private static HttpClient buildHttp() {
        HttpClient.Builder b = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10));
        HttpProxy.apply(b);
        return b.build();
    }
    private volatile WebSocket ws;
    private volatile boolean running;
    /** Small queue; enqueue drops oldest so we always send the freshest video. */
    private final LinkedBlockingQueue<byte[]> outQueue = new LinkedBlockingQueue<>(6);
    private final AtomicLong sentOk = new AtomicLong();
    private final AtomicLong sentFail = new AtomicLong();

    private SsMediaSocket(String clientId) {
        this.clientId = clientId;
    }

    public static SsMediaSocket start(String clientId) {
        SsMediaSocket old = INST.getAndSet(null);
        if (old != null) {
            old.stop();
        }
        SsMediaSocket s = new SsMediaSocket(clientId);
        INST.set(s);
        s.running = true;
        Thread connect = new Thread(s::loop, "ss-ws");
        connect.setDaemon(true);
        connect.start();
        Thread sender = new Thread(s::senderLoop, "ss-ws-send");
        sender.setDaemon(true);
        sender.start();
        return s;
    }

    public static void stopGlobal() {
        SsMediaSocket s = INST.getAndSet(null);
        if (s != null) {
            s.stop();
        }
    }

    public static SsMediaSocket current() {
        return INST.get();
    }

    public boolean isOpen() {
        WebSocket w = ws;
        return w != null && !w.isOutputClosed();
    }

    /** Packets waiting to send — capture can back off when this is high. */
    public int queueDepth() {
        return outQueue.size();
    }

    public void stop() {
        running = false;
        outQueue.clear();
        WebSocket w = ws;
        ws = null;
        if (w != null) {
            try {
                w.sendClose(WebSocket.NORMAL_CLOSURE, "bye").orTimeout(2, TimeUnit.SECONDS);
            } catch (Exception ignored) {
                /* ignore */
            }
        }
    }

    private void loop() {
        // Cloudflare / TLS edge rejects WS upgrades — screenshare already uploads
        // frames via HTTP. Do not spam handshake errors on https panels.
        if (httpsPanel()) {
            DevLog.info("ss-ws", "skip WebSocket (https panel) — using HTTP media upload");
            while (running) {
                try {
                    Thread.sleep(60_000);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    break;
                }
            }
            return;
        }
        while (running) {
            try {
                connect();
                while (running && ws != null && !ws.isOutputClosed()) {
                    Thread.sleep(500);
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                break;
            } catch (Exception e) {
                DevLog.warn("ss-ws", "connect/loop: " + e.getMessage());
            }
            ws = null;
            if (running) {
                try {
                    Thread.sleep(1500);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    break;
                }
            }
        }
    }

    private static boolean httpsPanel() {
        String base = ApiConfig.baseUrl();
        return base != null && base.trim().toLowerCase().startsWith("https://");
    }

    /** Dedicated sender: one pending JDK send at a time, awaits completion. */
    private void senderLoop() {
        while (running) {
            try {
                byte[] packet = outQueue.poll(200, TimeUnit.MILLISECONDS);
                if (packet == null) {
                    continue;
                }
                WebSocket w = ws;
                if (w == null || w.isOutputClosed()) {
                    sentFail.incrementAndGet();
                    continue;
                }
                try {
                    w.sendBinary(ByteBuffer.wrap(packet), true)
                            .orTimeout(8, TimeUnit.SECONDS)
                            .join();
                    long n = sentOk.incrementAndGet();
                    if (n == 1 || n % 60 == 0) {
                        DevLog.info("ss-ws", "sent packets=" + n + " fail=" + sentFail.get()
                                + " lastType=" + (packet.length > 0 ? packet[0] : -1)
                                + " bytes=" + packet.length);
                    }
                } catch (Exception e) {
                    sentFail.incrementAndGet();
                    Throwable c = e.getCause() != null ? e.getCause() : e;
                    DevLog.warn("ss-ws", "send fail: " + c.getMessage());
                    try {
                        w.sendClose(WebSocket.NORMAL_CLOSURE, "send-fail");
                    } catch (Exception ignored) {
                        /* ignore */
                    }
                    if (ws == w) {
                        ws = null;
                    }
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                break;
            }
        }
    }

    private void connect() throws Exception {
        if (!ApiConfig.isConfigured()) {
            return;
        }
        String base = ApiConfig.baseUrl().replaceAll("/+$", "");
        String wsUrl = base.replaceFirst("^http", "ws") + "/api/v1/ss/ws?clientId="
                + java.net.URLEncoder.encode(clientId, java.nio.charset.StandardCharsets.UTF_8);
        DevLog.info("ss-ws", "connecting " + wsUrl);
        CompletableFuture<WebSocket> fut = http.newWebSocketBuilder()
                .connectTimeout(Duration.ofSeconds(15))
                .buildAsync(URI.create(wsUrl), new WebSocket.Listener() {
                    @Override
                    public void onOpen(WebSocket webSocket) {
                        DevLog.info("ss-ws", "open");
                        webSocket.request(1);
                    }

                    @Override
                    public CompletionStage<?> onText(WebSocket webSocket, CharSequence data, boolean last) {
                        webSocket.request(1);
                        return null;
                    }

                    @Override
                    public CompletionStage<?> onBinary(WebSocket webSocket, ByteBuffer data, boolean last) {
                        webSocket.request(1);
                        return null;
                    }

                    @Override
                    public CompletionStage<?> onClose(WebSocket webSocket, int statusCode, String reason) {
                        DevLog.warn("ss-ws", "closed " + statusCode + " " + reason);
                        if (ws == webSocket) {
                            ws = null;
                        }
                        return null;
                    }

                    @Override
                    public void onError(WebSocket webSocket, Throwable error) {
                        DevLog.error("ss-ws", "error: " + error.getMessage());
                        if (ws == webSocket) {
                            ws = null;
                        }
                    }
                });
        ws = fut.get(20, TimeUnit.SECONDS);
        DevLog.info("ss-ws", "connected, queue=" + outQueue.size());
    }

    public boolean sendVideo(byte[] jpeg, int width, int height) {
        return sendVideoPacket((byte) 1, jpeg, width, height);
    }

    /** Webcam frames — type 4 so the panel can show PiP without replacing screen. */
    public boolean sendWebcam(byte[] jpeg, int width, int height) {
        return sendVideoPacket((byte) 4, jpeg, width, height);
    }

    private boolean sendVideoPacket(byte type, byte[] jpeg, int width, int height) {
        if (jpeg == null || !isOpen()) {
            return false;
        }
        byte[] packet = new byte[1 + 4 + jpeg.length];
        packet[0] = type;
        packet[1] = (byte) ((width >> 8) & 0xff);
        packet[2] = (byte) (width & 0xff);
        packet[3] = (byte) ((height >> 8) & 0xff);
        packet[4] = (byte) (height & 0xff);
        System.arraycopy(jpeg, 0, packet, 5, jpeg.length);
        return enqueue(packet);
    }

    public boolean sendAudio(byte[] pcm, int sampleRate, int channels) {
        if (pcm == null || pcm.length == 0 || !isOpen()) {
            return false;
        }
        byte[] packet = new byte[1 + 2 + 1 + pcm.length];
        packet[0] = 2;
        packet[1] = (byte) ((sampleRate >> 8) & 0xff);
        packet[2] = (byte) (sampleRate & 0xff);
        packet[3] = (byte) (channels & 0xff);
        System.arraycopy(pcm, 0, packet, 4, pcm.length);
        return enqueue(packet);
    }

    private boolean enqueue(byte[] packet) {
        if (outQueue.offer(packet)) {
            return true;
        }
        // Prefer dropping stale video/webcam over audio backlog when full
        byte want = packet.length > 0 ? packet[0] : 0;
        if (want == 1 || want == 4) {
            byte[] oldest = outQueue.peek();
            while (oldest != null && (oldest[0] == 1 || oldest[0] == 4 || oldest[0] == 2)) {
                outQueue.poll();
                if (outQueue.offer(packet)) {
                    return true;
                }
                oldest = outQueue.peek();
            }
        }
        outQueue.poll();
        return outQueue.offer(packet);
    }
}
