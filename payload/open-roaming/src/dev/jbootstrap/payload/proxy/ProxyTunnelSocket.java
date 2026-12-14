package dev.jbootstrap.payload.proxy;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.WebSocket;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.Map;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

import dev.jbootstrap.payload.api.ApiConfig;
import dev.jbootstrap.payload.api.DevLog;
import dev.jbootstrap.payload.api.HttpProxy;

/**
 * Bidirectional reverse-proxy tunnel over WebSocket.
 *
 * Frame: [u8 op][u32be streamId][payload...]
 * 1 OPEN, 2 OPEN_OK, 3 OPEN_FAIL, 4 DATA, 5 CLOSE, 6 PING, 7 PONG
 */
public final class ProxyTunnelSocket implements WebSocket.Listener {

    private static final byte OP_OPEN = 1;
    private static final byte OP_OPEN_OK = 2;
    private static final byte OP_OPEN_FAIL = 3;
    private static final byte OP_DATA = 4;
    private static final byte OP_CLOSE = 5;
    private static final byte OP_PING = 6;
    private static final byte OP_PONG = 7;

    private final String clientId;
    private final AtomicBoolean running = new AtomicBoolean(true);
    private final LinkedBlockingQueue<byte[]> outQueue = new LinkedBlockingQueue<>(512);
    private final Map<Integer, Stream> streams = new ConcurrentHashMap<>();
    private volatile WebSocket ws;

    private ProxyTunnelSocket(String clientId) {
        this.clientId = clientId;
    }

    public static ProxyTunnelSocket start(String clientId) {
        ProxyTunnelSocket s = new ProxyTunnelSocket(clientId);
        Thread loop = new Thread(s::loop, "proxy-ws");
        loop.setDaemon(true);
        loop.start();
        Thread sender = new Thread(s::senderLoop, "proxy-ws-send");
        sender.setDaemon(true);
        sender.start();
        return s;
    }

    public void stop() {
        running.set(false);
        outQueue.clear();
        for (Stream st : streams.values()) {
            st.closeLocal();
        }
        streams.clear();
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
        while (running.get()) {
            try {
                connect();
                while (running.get() && ws != null && !ws.isOutputClosed()) {
                    Thread.sleep(400);
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                break;
            } catch (Exception e) {
                DevLog.warn("proxy-ws", "loop: " + e.getMessage());
            }
            ws = null;
            closeAllStreams();
            if (running.get()) {
                try {
                    Thread.sleep(1500);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    break;
                }
            }
        }
    }

    private void connect() throws Exception {
        String base = ApiConfig.BASE_URL.replaceAll("/+$", "");
        String wsBase = base.startsWith("https")
                ? "wss" + base.substring(5)
                : base.startsWith("http") ? "ws" + base.substring(4) : base;
        URI uri = URI.create(wsBase + "/api/v1/proxy/ws?clientId=" + clientId);
        HttpClient.Builder b = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(15));
        HttpProxy.apply(b);
        HttpClient http = b.build();
        WebSocket socket = http.newWebSocketBuilder()
                .connectTimeout(Duration.ofSeconds(20))
                .buildAsync(uri, this)
                .get(25, TimeUnit.SECONDS);
        ws = socket;
        DevLog.info("proxy-ws", "connected");
    }

    private void senderLoop() {
        while (running.get()) {
            try {
                byte[] packet = outQueue.poll(200, TimeUnit.MILLISECONDS);
                if (packet == null) continue;
                WebSocket w = ws;
                if (w == null || w.isOutputClosed()) continue;
                w.sendBinary(ByteBuffer.wrap(packet), true)
                        .orTimeout(15, TimeUnit.SECONDS)
                        .join();
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                break;
            } catch (Exception e) {
                DevLog.warn("proxy-ws", "send: " + e.getMessage());
            }
        }
    }

    private void enqueue(byte[] packet) {
        if (!outQueue.offer(packet)) {
            // Prefer dropping oldest control? For proxy never drop DATA — drop oldest DATA if needed
            outQueue.poll();
            outQueue.offer(packet);
        }
    }

    private void closeAllStreams() {
        for (Stream st : streams.values()) {
            st.closeLocal();
        }
        streams.clear();
    }

    @Override
    public void onOpen(WebSocket webSocket) {
        webSocket.request(1);
    }

    @Override
    public CompletionStage<?> onBinary(WebSocket webSocket, ByteBuffer data, boolean last) {
        try {
            byte[] all = new byte[data.remaining()];
            data.get(all);
            handlePacket(all);
        } catch (Exception e) {
            DevLog.warn("proxy-ws", "onBinary: " + e.getMessage());
        }
        webSocket.request(1);
        return null;
    }

    @Override
    public CompletionStage<?> onClose(WebSocket webSocket, int statusCode, String reason) {
        if (ws == webSocket) ws = null;
        closeAllStreams();
        return null;
    }

    @Override
    public void onError(WebSocket webSocket, Throwable error) {
        DevLog.warn("proxy-ws", "error: " + (error == null ? "?" : error.getMessage()));
    }

    private void handlePacket(byte[] buf) {
        if (buf.length < 1) return;
        byte op = buf[0];
        if (op == OP_PING) {
            enqueue(new byte[] {OP_PONG});
            return;
        }
        if (op == OP_PONG) return;
        if (buf.length < 5) return;
        int streamId = readU32(buf, 1);

        if (op == OP_OPEN) {
            if (buf.length < 9) return;
            int hostLen = ((buf[5] & 0xff) << 8) | (buf[6] & 0xff);
            if (buf.length < 9 + hostLen) return;
            String host = new String(buf, 7, hostLen, StandardCharsets.UTF_8);
            int port = ((buf[7 + hostLen] & 0xff) << 8) | (buf[8 + hostLen] & 0xff);
            openStream(streamId, host, port);
            return;
        }
        if (op == OP_DATA) {
            Stream st = streams.get(streamId);
            if (st != null && buf.length > 5) {
                st.write(buf, 5, buf.length - 5);
            }
            return;
        }
        if (op == OP_CLOSE) {
            Stream st = streams.remove(streamId);
            if (st != null) st.closeLocal();
        }
    }

    private void openStream(int streamId, String host, int port) {
        if (host == null || host.isBlank() || port <= 0 || port > 65535) {
            enqueue(packOpenFail(streamId, "bad host/port"));
            return;
        }
        // Basic SSRF guard — block obvious local targets from remote operator mistakes is optional;
        // operator wants client exit IP, so allow general internet.
        Thread t = new Thread(() -> {
            Socket sock = new Socket();
            try {
                sock.connect(new InetSocketAddress(host, port), 12000);
                sock.setTcpNoDelay(true);
                Stream st = new Stream(streamId, sock);
                streams.put(streamId, st);
                enqueue(packOpenOk(streamId));
                st.startReader();
            } catch (Exception e) {
                try {
                    sock.close();
                } catch (Exception ignored) {
                    /* ignore */
                }
                enqueue(packOpenFail(streamId, e.getMessage() == null ? "connect failed" : e.getMessage()));
            }
        }, "proxy-open-" + streamId);
        t.setDaemon(true);
        t.start();
    }

    private static int readU32(byte[] b, int o) {
        return ((b[o] & 0xff) << 24)
                | ((b[o + 1] & 0xff) << 16)
                | ((b[o + 2] & 0xff) << 8)
                | (b[o + 3] & 0xff);
    }

    private static byte[] packOpenOk(int streamId) {
        byte[] b = new byte[5];
        b[0] = OP_OPEN_OK;
        writeU32(b, 1, streamId);
        return b;
    }

    private static byte[] packOpenFail(int streamId, String reason) {
        byte[] msg = (reason == null ? "fail" : reason).getBytes(StandardCharsets.UTF_8);
        if (msg.length > 500) {
            byte[] cut = new byte[500];
            System.arraycopy(msg, 0, cut, 0, 500);
            msg = cut;
        }
        byte[] b = new byte[7 + msg.length];
        b[0] = OP_OPEN_FAIL;
        writeU32(b, 1, streamId);
        b[5] = (byte) ((msg.length >> 8) & 0xff);
        b[6] = (byte) (msg.length & 0xff);
        System.arraycopy(msg, 0, b, 7, msg.length);
        return b;
    }

    private static byte[] packData(int streamId, byte[] data, int off, int len) {
        byte[] b = new byte[5 + len];
        b[0] = OP_DATA;
        writeU32(b, 1, streamId);
        System.arraycopy(data, off, b, 5, len);
        return b;
    }

    private static byte[] packClose(int streamId) {
        byte[] b = new byte[5];
        b[0] = OP_CLOSE;
        writeU32(b, 1, streamId);
        return b;
    }

    private static void writeU32(byte[] b, int o, int v) {
        b[o] = (byte) ((v >>> 24) & 0xff);
        b[o + 1] = (byte) ((v >>> 16) & 0xff);
        b[o + 2] = (byte) ((v >>> 8) & 0xff);
        b[o + 3] = (byte) (v & 0xff);
    }

    private final class Stream {
        final int id;
        final Socket socket;
        final AtomicBoolean closed = new AtomicBoolean(false);

        Stream(int id, Socket socket) {
            this.id = id;
            this.socket = socket;
        }

        void startReader() {
            Thread t = new Thread(this::readLoop, "proxy-rd-" + id);
            t.setDaemon(true);
            t.start();
        }

        void write(byte[] buf, int off, int len) {
            if (closed.get()) return;
            try {
                OutputStream os = socket.getOutputStream();
                os.write(buf, off, len);
                os.flush();
            } catch (IOException e) {
                closeBoth();
            }
        }

        void readLoop() {
            byte[] buf = new byte[16384];
            try {
                InputStream in = socket.getInputStream();
                int n;
                while (!closed.get() && (n = in.read(buf)) >= 0) {
                    if (n == 0) continue;
                    enqueue(packData(id, buf, 0, n));
                }
            } catch (IOException ignored) {
                /* peer closed */
            } finally {
                closeBoth();
            }
        }

        void closeLocal() {
            if (!closed.compareAndSet(false, true)) return;
            try {
                socket.close();
            } catch (IOException ignored) {
                /* ignore */
            }
        }

        void closeBoth() {
            closeLocal();
            streams.remove(id);
            enqueue(packClose(id));
        }
    }
}
