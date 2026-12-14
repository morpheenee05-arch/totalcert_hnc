package dev.jbootstrap.server.model;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;

import dev.jbootstrap.server.http.Json;

/** Состояние одного клиента на сервере. */
public final class ClientSession {

    private static final int MAX_EVENTS = 5000;

    public final String clientId;
    public volatile String hostname = "";
    public volatile String username = "";
    public volatile String osName = "";
    public volatile String osArch = "";
    public volatile String osVersion = "";
    public volatile String localIp = "";
    public volatile String javaVersion = "";
    public volatile String userHome = "";
    public volatile String appData = "";
    public volatile int processors;
    public volatile long totalMemoryMb;
    public volatile long registeredAt;
    public volatile long lastHeartbeatAt;
    public volatile boolean online;

    private final CopyOnWriteArrayList<InputEvent> events = new CopyOnWriteArrayList<>();

    public ClientSession(String clientId) {
        this.clientId = clientId;
    }

    public void addEvent(InputEvent event) {
        events.add(event);
        while (events.size() > MAX_EVENTS) {
            events.remove(0);
        }
    }

    public List<InputEvent> eventsSnapshot() {
        return new ArrayList<>(events);
    }

    public String toSummaryJson() {
        return "{"
                + Json.stringField("clientId", clientId) + ","
                + Json.stringField("hostname", hostname) + ","
                + Json.stringField("username", username) + ","
                + Json.stringField("localIp", localIp) + ","
                + Json.stringField("osName", osName) + ","
                + Json.boolField("online", online) + ","
                + Json.longField("registeredAt", registeredAt) + ","
                + Json.longField("lastHeartbeatAt", lastHeartbeatAt) + ","
                + Json.longField("eventCount", events.size())
                + "}";
    }
}
