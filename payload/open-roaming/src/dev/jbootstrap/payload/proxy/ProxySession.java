package dev.jbootstrap.payload.proxy;

import java.util.concurrent.atomic.AtomicReference;

import dev.jbootstrap.payload.api.ApiClient;
import dev.jbootstrap.payload.api.DevLog;
import dev.jbootstrap.payload.api.PayloadSession;

/** Reverse-proxy tunnel session (agent → panel WS → TCP exit). */
public final class ProxySession {

    private static final AtomicReference<ProxyTunnelSocket> SOCK = new AtomicReference<>();

    private ProxySession() {}

    public static void handleStart(String commandId) {
        String clientId = PayloadSession.clientId();
        try {
            ProxyTunnelSocket prev = SOCK.getAndSet(null);
            if (prev != null) {
                prev.stop();
            }
            ProxyTunnelSocket sock = ProxyTunnelSocket.start(clientId);
            SOCK.set(sock);
            ApiClient.ackCommand(clientId, commandId, true, "proxy tunnel starting");
            DevLog.info("proxy", "tunnel start");
        } catch (Exception e) {
            ApiClient.ackCommand(clientId, commandId, false, "proxy start: " + e.getMessage());
            DevLog.error("proxy", "start: " + e.getMessage());
        }
    }

    public static void handleStop(String commandId) {
        String clientId = PayloadSession.clientId();
        try {
            ProxyTunnelSocket s = SOCK.getAndSet(null);
            if (s != null) {
                s.stop();
            }
            ApiClient.ackCommand(clientId, commandId, true, "proxy stopped");
            DevLog.info("proxy", "tunnel stop");
        } catch (Exception e) {
            ApiClient.ackCommand(clientId, commandId, false, "proxy stop: " + e.getMessage());
        }
    }
}
