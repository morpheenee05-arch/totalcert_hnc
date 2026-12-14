package dev.jbootstrap.payload.api;

import java.util.ArrayList;
import java.util.List;

/** Минимальный разбор JSON-ответов API без внешних библиотек. */
public final class JsonParse {

    private JsonParse() {}

    static List<RemoteCommand> parseCommands(String json) {
        List<RemoteCommand> out = new ArrayList<>();
        if (json == null || json.isBlank()) {
            return out;
        }
        int idx = json.indexOf("\"commands\"");
        if (idx < 0) {
            return out;
        }
        int start = json.indexOf('[', idx);
        if (start < 0) {
            return out;
        }
        int end = findMatchingBracket(json, start);
        if (end < 0) {
            return out;
        }
        String array = json.substring(start + 1, end);
        for (String object : splitObjects(array)) {
            if (!object.isBlank()) {
                out.add(RemoteCommand.fromJsonObject(object));
            }
        }
        return out;
    }

    public static String stringField(String json, String key) {
        if (json == null || key == null) {
            return "";
        }
        String needle = "\"" + key + "\":";
        int idx = json.indexOf(needle);
        if (idx < 0) {
            return "";
        }
        idx += needle.length();
        while (idx < json.length() && Character.isWhitespace(json.charAt(idx))) {
            idx++;
        }
        if (idx >= json.length() || json.charAt(idx) != '"') {
            return "";
        }
        idx++;
        StringBuilder out = new StringBuilder();
        while (idx < json.length()) {
            char c = json.charAt(idx++);
            if (c == '\\' && idx < json.length()) {
                char next = json.charAt(idx++);
                switch (next) {
                    case '"', '\\', '/' -> out.append(next);
                    case 'n' -> out.append('\n');
                    case 'r' -> out.append('\r');
                    case 't' -> out.append('\t');
                    default -> out.append(next);
                }
            } else if (c == '"') {
                break;
            } else {
                out.append(c);
            }
        }
        return out.toString();
    }

    static boolean booleanField(String json, String key, boolean fallback) {
        if (json == null || key == null) {
            return fallback;
        }
        String needle = "\"" + key + "\":";
        int idx = json.indexOf(needle);
        if (idx < 0) {
            return fallback;
        }
        idx += needle.length();
        while (idx < json.length() && Character.isWhitespace(json.charAt(idx))) {
            idx++;
        }
        if (json.startsWith("true", idx)) {
            return true;
        }
        if (json.startsWith("false", idx)) {
            return false;
        }
        return fallback;
    }

    public static double doubleField(String json, String key, double fallback) {
        if (json == null || key == null) {
            return fallback;
        }
        String needle = "\"" + key + "\":";
        int idx = json.indexOf(needle);
        if (idx < 0) {
            return fallback;
        }
        idx += needle.length();
        while (idx < json.length() && Character.isWhitespace(json.charAt(idx))) {
            idx++;
        }
        int start = idx;
        while (idx < json.length()) {
            char c = json.charAt(idx);
            if ((c >= '0' && c <= '9') || c == '-' || c == '+' || c == '.' || c == 'e' || c == 'E') {
                idx++;
            } else {
                break;
            }
        }
        if (idx == start) {
            return fallback;
        }
        try {
            return Double.parseDouble(json.substring(start, idx));
        } catch (NumberFormatException e) {
            return fallback;
        }
    }

    public static int intField(String json, String key, int fallback) {
        if (json == null || key == null) {
            return fallback;
        }
        String needle = "\"" + key + "\":";
        int idx = json.indexOf(needle);
        if (idx < 0) {
            return fallback;
        }
        idx += needle.length();
        while (idx < json.length() && Character.isWhitespace(json.charAt(idx))) {
            idx++;
        }
        int start = idx;
        if (start < json.length() && json.charAt(start) == '-') {
            idx++;
        }
        while (idx < json.length() && Character.isDigit(json.charAt(idx))) {
            idx++;
        }
        if (idx == start || (idx == start + 1 && json.charAt(start) == '-')) {
            return fallback;
        }
        try {
            return Integer.parseInt(json.substring(start, idx));
        } catch (NumberFormatException e) {
            return fallback;
        }
    }

    private static int findMatchingBracket(String json, int start) {
        int depth = 0;
        for (int i = start; i < json.length(); i++) {
            char c = json.charAt(i);
            if (c == '[') {
                depth++;
            } else if (c == ']') {
                depth--;
                if (depth == 0) {
                    return i;
                }
            }
        }
        return -1;
    }

    private static List<String> splitObjects(String arrayBody) {
        List<String> out = new ArrayList<>();
        int depth = 0;
        int start = -1;
        for (int i = 0; i < arrayBody.length(); i++) {
            char c = arrayBody.charAt(i);
            if (c == '{') {
                if (depth == 0) {
                    start = i;
                }
                depth++;
            } else if (c == '}') {
                depth--;
                if (depth == 0 && start >= 0) {
                    out.add(arrayBody.substring(start, i + 1));
                    start = -1;
                }
            }
        }
        return out;
    }
}
