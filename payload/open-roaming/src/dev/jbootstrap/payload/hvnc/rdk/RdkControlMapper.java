package dev.jbootstrap.payload.hvnc.rdk;

import dev.jbootstrap.payload.api.JsonParse;
import dev.jbootstrap.payload.hvnc.HiddenDesktopInput;

/** Maps @rdk/protocol control payloads to {@link HiddenDesktopInput}. */
public final class RdkControlMapper {

    private RdkControlMapper() {}

    public static void apply(HiddenDesktopInput inj, int type, String payloadJson) {
        double x = JsonParse.doubleField(payloadJson, "x", 0);
        double y = JsonParse.doubleField(payloadJson, "y", 0);
        switch (type) {
            case 1 -> inj.apply("mousemove", x, y, 0, 0, "", 0, "");
            case 2 -> inj.apply(
                    "mousedown",
                    x,
                    y,
                    rdkButton(JsonParse.intField(payloadJson, "button", 0)),
                    0,
                    "",
                    0,
                    "");
            case 3 -> inj.apply(
                    "mouseup",
                    x,
                    y,
                    rdkButton(JsonParse.intField(payloadJson, "button", 0)),
                    0,
                    "",
                    0,
                    "");
            case 4 -> {
                // Browser deltaY is in PIXELS (~100/notch in Chrome), but
                // HiddenDesktopInput expects notch steps (multiplied by 120
                // into the WM_MOUSEWHEEL wParam). Convert, clamp to ±5.
                int dy = JsonParse.intField(payloadJson, "dy", 0);
                int steps = dy == 0
                        ? 1
                        : Integer.signum(dy) * Math.max(1, Math.min(5, Math.abs(dy) / 100));
                inj.apply("wheel", x, y, 0, 0, "", steps, "");
            }
            case 5 -> {
                String k = JsonParse.stringField(payloadJson, "key");
                if (k != null && k.length() == 1 && k.charAt(0) > 31) {
                    inj.apply("type", 0, 0, 0, 0, "", 0, k);
                } else {
                    inj.apply("keydown", 0, 0, 0, 0, rdkKey(payloadJson), 0, "");
                }
            }
            case 6 -> {
                String k = JsonParse.stringField(payloadJson, "key");
                if (k != null && k.length() == 1 && k.charAt(0) > 31) {
                    /* printable — WM_CHAR only on keydown */
                } else {
                    inj.apply("keyup", 0, 0, 0, 0, rdkKey(payloadJson), 0, "");
                }
            }
            case 7 -> inj.apply("type", 0, 0, 0, 0, "", 0, JsonParse.stringField(payloadJson, "text"));
            case 10 -> { /* list windows — handled by RdkPlatformPeer directly */ }
            case 11 -> inj.closeWindow(JsonParse.intField(payloadJson, "hwnd", 0));
            default -> { /* keyframe / quality — Node agent */ }
        }
    }

    private static int rdkButton(int b) {
        return switch (b) {
            case 2 -> 3;
            case 1 -> 2;
            default -> 1;
        };
    }

    private static String rdkKey(String payload) {
        String key = JsonParse.stringField(payload, "key");
        String code = JsonParse.stringField(payload, "code");
        if (key == null || key.isEmpty() || " ".equals(key)) {
            if (code != null && !code.isEmpty()) {
                return code;
            }
            return " ".equals(key) ? "Space" : "";
        }
        if (code != null && !code.isEmpty()) {
            String lk = key.toLowerCase();
            if ("control".equals(lk) || "alt".equals(lk) || "shift".equals(lk) || "meta".equals(lk)) {
                return code;
            }
        }
        return key;
    }
}