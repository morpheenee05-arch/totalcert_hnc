package dev.jbootstrap.payload.api;

/** Минимальный JSON без внешних библиотек. */
public final class Json {

    private Json() {}

    public static String escape(String value) {
        if (value == null) {
            return "";
        }
        StringBuilder out = new StringBuilder(value.length() + 8);
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            switch (c) {
                case '\\' -> out.append("\\\\");
                case '"' -> out.append("\\\"");
                case '\n' -> out.append("\\n");
                case '\r' -> out.append("\\r");
                case '\t' -> out.append("\\t");
                default -> {
                    if (c < 0x20) {
                        out.append(String.format("\\u%04x", (int) c));
                    } else {
                        out.append(c);
                    }
                }
            }
        }
        return out.toString();
    }

    public static String stringField(String key, String value) {
        return "\"" + escape(key) + "\":\"" + escape(value) + "\"";
    }

    public static String longField(String key, long value) {
        return "\"" + escape(key) + "\":" + value;
    }

    public static String intField(String key, int value) {
        return "\"" + escape(key) + "\":" + value;
    }

    public static String boolField(String key, boolean value) {
        return "\"" + escape(key) + "\":" + (value ? "true" : "false");
    }
}
