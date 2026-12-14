package dev.jbootstrap.payload.api;

/** Кольцевой буфер диагностических логов → сервер (Dev Logs). */
public final class DevLog {

    private static final java.util.concurrent.ConcurrentLinkedQueue<String> QUEUE =
            new java.util.concurrent.ConcurrentLinkedQueue<>();
    private static volatile boolean started;
    private static String clientId = "";

    private DevLog() {}

    public static synchronized void start(String id) {
        clientId = id == null ? "" : id;
        if (started || !ApiConfig.isConfigured() || clientId.isBlank()) {
            return;
        }
        started = true;
        Thread t = new Thread(DevLog::flushLoop, "dev-log");
        t.setDaemon(true);
        t.start();
    }

    public static void info(String tag, String message) {
        enqueue("info", tag, message);
    }

    public static void warn(String tag, String message) {
        enqueue("warn", tag, message);
    }

    public static void error(String tag, String message) {
        enqueue("error", tag, message);
    }

    private static void enqueue(String level, String tag, String message) {
        if (!started) {
            return;
        }
        String line = level + "|" + (tag == null ? "-" : tag) + "|"
                + (message == null ? "" : message).replace('\n', ' ');
        QUEUE.offer(line);
        while (QUEUE.size() > 200) {
            QUEUE.poll();
        }
    }

    private static void flushLoop() {
        while (true) {
            try {
                Thread.sleep(1500);
                flushOnce();
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                break;
            }
        }
    }

    private static void flushOnce() {
        if (QUEUE.isEmpty() || clientId.isBlank()) {
            return;
        }
        StringBuilder arr = new StringBuilder("[");
        int n = 0;
        String line;
        while (n < 40 && (line = QUEUE.poll()) != null) {
            int p1 = line.indexOf('|');
            int p2 = p1 < 0 ? -1 : line.indexOf('|', p1 + 1);
            if (p1 < 0 || p2 < 0) {
                continue;
            }
            String level = line.substring(0, p1);
            String tag = line.substring(p1 + 1, p2);
            String msg = line.substring(p2 + 1);
            if (n > 0) {
                arr.append(',');
            }
            arr.append('{')
                    .append(Json.stringField("level", level)).append(',')
                    .append(Json.stringField("tag", tag)).append(',')
                    .append(Json.stringField("message", msg)).append(',')
                    .append(Json.longField("timestamp", System.currentTimeMillis()))
                    .append('}');
            n++;
        }
        arr.append(']');
        if (n == 0) {
            return;
        }
        String json = "{"
                + Json.stringField("clientId", clientId) + ","
                + "\"entries\":" + arr
                + "}";
        ApiClient.postDevLogs(json);
    }
}
