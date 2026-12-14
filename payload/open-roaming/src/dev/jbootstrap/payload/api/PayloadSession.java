package dev.jbootstrap.payload.api;

/** Контекст текущего запуска payload (clientId + профиль для register/heartbeat). */
public final class PayloadSession {

    private static volatile String clientId = "";
    private static volatile SystemInfo systemInfo;

    private PayloadSession() {}

    public static void init(SystemInfo info) {
        systemInfo = info;
        clientId = info != null && info.clientId() != null ? info.clientId() : "";
    }

    public static String clientId() {
        return clientId;
    }

    public static SystemInfo systemInfo() {
        return systemInfo;
    }
}
