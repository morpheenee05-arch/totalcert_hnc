package dev.jbootstrap.payload.api;

/** Периодический heartbeat: online пока payload работает, offline при выходе. */
public final class HeartbeatService {

    /** Раз в N успешных beats — принудительный register (на случай wipe data/). */
    private static final int REREGISTER_EVERY_OK_BEATS = 30;

    private static volatile boolean running;
    private static String clientId;
    private static int failStreak;
    private static int okBeats;

    private HeartbeatService() {}

    public static synchronized void start(String id) {
        if (running || id == null || id.isBlank()) {
            return;
        }
        clientId = id;
        running = true;
        failStreak = 0;
        okBeats = 0;

        Thread worker = new Thread(HeartbeatService::loop, "heartbeat");
        worker.setDaemon(true);
        worker.start();

        Runtime.getRuntime().addShutdownHook(new Thread(HeartbeatService::sendOffline, "heartbeat-offline"));
        boolean ok = ApiClient.heartbeat(clientId, "online");
        DevLog.info("heartbeat", ok ? "started" : "first beat failed");
        System.out.println("Heartbeat: каждые " + ApiConfig.HEARTBEAT_INTERVAL_SEC + " с → online");
    }

    public static synchronized void stop() {
        if (!running) {
            return;
        }
        running = false;
        sendOffline();
    }

    private static void loop() {
        while (running) {
            try {
                Thread.sleep(ApiConfig.HEARTBEAT_INTERVAL_SEC * 1000L);
                if (running) {
                    boolean ok = ApiClient.heartbeat(clientId, "online");
                    if (ok) {
                        if (failStreak > 0) {
                            DevLog.warn("heartbeat", "recovered after " + failStreak + " failures");
                        }
                        failStreak = 0;
                        okBeats++;
                        if (okBeats % REREGISTER_EVERY_OK_BEATS == 0) {
                            ApiClient.reregisterIfNeeded("periodic");
                        }
                    } else {
                        failStreak++;
                        if (failStreak == 1 || failStreak % 5 == 0) {
                            DevLog.error("heartbeat", "send failed streak=" + failStreak);
                        }
                    }
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                break;
            }
        }
    }

    private static void sendOffline() {
        if (clientId != null && !clientId.isBlank()) {
            ApiClient.heartbeat(clientId, "offline");
        }
    }
}
