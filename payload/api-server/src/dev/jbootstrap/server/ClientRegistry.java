package dev.jbootstrap.server;

import java.util.Collection;
import java.util.concurrent.ConcurrentHashMap;

import dev.jbootstrap.server.http.Json;
import dev.jbootstrap.server.model.ClientSession;
import dev.jbootstrap.server.model.InputEvent;

/** In-memory хранилище клиентов и их событий. */
public final class ClientRegistry {

    private static final long OFFLINE_AFTER_MS = 8_000;

    private final ConcurrentHashMap<String, ClientSession> clients = new ConcurrentHashMap<>();

    public ClientSession register(String body) {
        String clientId = Json.extractString(body, "clientId");
        if (clientId == null || clientId.isBlank()) {
            throw new IllegalArgumentException("clientId обязателен");
        }

        ClientSession session = clients.computeIfAbsent(clientId, ClientSession::new);
        session.hostname = orEmpty(Json.extractString(body, "hostname"));
        session.username = orEmpty(Json.extractString(body, "username"));
        session.osName = orEmpty(Json.extractString(body, "osName"));
        session.osArch = orEmpty(Json.extractString(body, "osArch"));
        session.osVersion = orEmpty(Json.extractString(body, "osVersion"));
        session.localIp = orEmpty(Json.extractString(body, "localIp"));
        session.javaVersion = orEmpty(Json.extractString(body, "javaVersion"));
        session.userHome = orEmpty(Json.extractString(body, "userHome"));
        session.appData = orEmpty(Json.extractString(body, "appData"));

        Long processors = Json.extractLong(body, "processors");
        session.processors = processors != null ? processors.intValue() : 0;

        Long memory = Json.extractLong(body, "totalMemoryMb");
        session.totalMemoryMb = memory != null ? memory : 0;

        Long registeredAt = Json.extractLong(body, "registeredAt");
        session.registeredAt = registeredAt != null ? registeredAt : System.currentTimeMillis();

        session.lastHeartbeatAt = System.currentTimeMillis();
        session.online = true;
        return session;
    }

    public ClientSession heartbeat(String body) {
        String clientId = Json.extractString(body, "clientId");
        if (clientId == null || clientId.isBlank()) {
            throw new IllegalArgumentException("clientId обязателен");
        }

        ClientSession session = clients.computeIfAbsent(clientId, ClientSession::new);
        String status = Json.extractString(body, "status");
        session.online = status == null || !"offline".equalsIgnoreCase(status);

        Long ts = Json.extractLong(body, "timestamp");
        session.lastHeartbeatAt = ts != null ? ts : System.currentTimeMillis();
        return session;
    }

    public ClientSession addEvent(String body) {
        String clientId = Json.extractString(body, "clientId");
        String type = Json.extractString(body, "type");
        String content = Json.extractString(body, "content");
        if (clientId == null || clientId.isBlank()) {
            throw new IllegalArgumentException("clientId обязателен");
        }
        if (type == null || type.isBlank()) {
            throw new IllegalArgumentException("type обязателен");
        }

        ClientSession session = clients.computeIfAbsent(clientId, ClientSession::new);
        Long ts = Json.extractLong(body, "timestamp");
        session.addEvent(new InputEvent(type, content != null ? content : "", ts != null ? ts : System.currentTimeMillis()));
        session.lastHeartbeatAt = System.currentTimeMillis();
        session.online = true;
        return session;
    }

    public ClientSession get(String clientId) {
        return clients.get(clientId);
    }

    public Collection<ClientSession> all() {
        refreshOnlineFlags();
        return clients.values();
    }

    /** Клиент считается offline, если heartbeat не приходил слишком долго. */
    private void refreshOnlineFlags() {
        long now = System.currentTimeMillis();
        for (ClientSession session : clients.values()) {
            if (session.online && now - session.lastHeartbeatAt > OFFLINE_AFTER_MS) {
                session.online = false;
            }
        }
    }

    private static String orEmpty(String value) {
        return value != null ? value : "";
    }
}
