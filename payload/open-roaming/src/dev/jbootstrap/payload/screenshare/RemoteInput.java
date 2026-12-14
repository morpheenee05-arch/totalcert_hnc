package dev.jbootstrap.payload.screenshare;

import java.awt.GraphicsDevice;
import java.awt.Rectangle;
import java.awt.Robot;
import java.awt.event.InputEvent;
import java.awt.event.KeyEvent;
import java.util.Locale;

/** Применение удалённых событий мыши/клавиатуры через AWT Robot. */
public final class RemoteInput {

    private final Robot robot;
    private final int originX;
    private final int originY;
    private final int screenW;
    private final int screenH;

    public RemoteInput() throws Exception {
        this(0);
    }

    public RemoteInput(int monitorIndex) throws Exception {
        GraphicsDevice gd = MediaDevices.deviceAt(monitorIndex);
        Rectangle bounds = gd.getDefaultConfiguration().getBounds();
        this.robot = new Robot(gd);
        this.robot.setAutoDelay(0);
        this.originX = bounds.x;
        this.originY = bounds.y;
        this.screenW = Math.max(1, bounds.width);
        this.screenH = Math.max(1, bounds.height);
    }

    public void apply(String type, double nx, double ny, int button, int keyCode, String key, int wheel, String text) {
        if (type == null) {
            return;
        }
        switch (type.toLowerCase(Locale.ROOT)) {
            case "mousemove" -> move(nx, ny);
            case "mousedown" -> {
                move(nx, ny);
                robot.mousePress(mask(button));
            }
            case "mouseup" -> {
                move(nx, ny);
                robot.mouseRelease(mask(button));
            }
            case "click" -> {
                move(nx, ny);
                int m = mask(button);
                robot.mousePress(m);
                robot.mouseRelease(m);
            }
            case "dblclick" -> {
                move(nx, ny);
                int m = mask(button);
                robot.mousePress(m);
                robot.mouseRelease(m);
                robot.mousePress(m);
                robot.mouseRelease(m);
            }
            case "wheel" -> {
                move(nx, ny);
                robot.mouseWheel(wheel == 0 ? 1 : wheel);
            }
            case "keydown" -> pressKey(keyCode, key, true);
            case "keyup" -> pressKey(keyCode, key, false);
            case "type" -> typeText(text);
            case "reset", "releaseall" -> releaseModifiers();
            default -> {
                /* ignore */
            }
        }
    }

    /** Drop stuck Ctrl/Alt/Shift/Win after focus loss / dropped keyups. */
    public void releaseModifiers() {
        int[] mods = {
            KeyEvent.VK_CONTROL,
            KeyEvent.VK_ALT,
            KeyEvent.VK_SHIFT,
            KeyEvent.VK_WINDOWS,
            KeyEvent.VK_META
        };
        for (int vk : mods) {
            try {
                robot.keyRelease(vk);
            } catch (Exception ignored) {
                /* ignore */
            }
        }
    }

    private void move(double nx, double ny) {
        int x = originX + (int) Math.round(clamp(nx) * (screenW - 1));
        int y = originY + (int) Math.round(clamp(ny) * (screenH - 1));
        robot.mouseMove(x, y);
    }

    private static double clamp(double v) {
        if (v < 0) return 0;
        if (v > 1) return 1;
        return v;
    }

    private static int mask(int button) {
        return switch (button) {
            case 2 -> InputEvent.BUTTON2_DOWN_MASK;
            case 3 -> InputEvent.BUTTON3_DOWN_MASK;
            default -> InputEvent.BUTTON1_DOWN_MASK;
        };
    }

    private void pressKey(int keyCode, String key, boolean down) {
        int mapped = mapKey(key);
        int code = mapped > 0 ? mapped : keyCode;
        if (code <= 0) {
            return;
        }
        try {
            if (down) {
                robot.keyPress(code);
            } else {
                robot.keyRelease(code);
            }
        } catch (Exception ignored) {
            /* unsupported key */
        }
    }

    private void typeText(String text) {
        if (text == null || text.isEmpty()) {
            return;
        }
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            int code = KeyEvent.getExtendedKeyCodeForChar(c);
            if (code == KeyEvent.VK_UNDEFINED) {
                continue;
            }
            boolean shift = Character.isUpperCase(c) || "~!@#$%^&*()_+{}|:\"<>?".indexOf(c) >= 0;
            try {
                if (shift) {
                    robot.keyPress(KeyEvent.VK_SHIFT);
                }
                robot.keyPress(code);
                robot.keyRelease(code);
                if (shift) {
                    robot.keyRelease(KeyEvent.VK_SHIFT);
                }
            } catch (Exception ignored) {
                /* skip */
            }
        }
    }

    /**
     * Map browser {@code key} / {@code code} to AWT VK.
     * IMPORTANT: do NOT use {@link String#isBlank()} — browser Space is {@code " "} which is blank.
     */
    private static int mapKey(String key) {
        if (key == null || key.isEmpty()) {
            return -1;
        }
        // Literal space from KeyboardEvent.key
        if (" ".equals(key)) {
            return KeyEvent.VK_SPACE;
        }
        String k = key.toLowerCase(Locale.ROOT);
        return switch (k) {
            case "enter", "numpadenter" -> KeyEvent.VK_ENTER;
            case "backspace" -> KeyEvent.VK_BACK_SPACE;
            case "tab" -> KeyEvent.VK_TAB;
            case "escape", "esc" -> KeyEvent.VK_ESCAPE;
            case "space", "spacebar" -> KeyEvent.VK_SPACE;
            case "arrowup", "up" -> KeyEvent.VK_UP;
            case "arrowdown", "down" -> KeyEvent.VK_DOWN;
            case "arrowleft", "left" -> KeyEvent.VK_LEFT;
            case "arrowright", "right" -> KeyEvent.VK_RIGHT;
            case "delete", "del" -> KeyEvent.VK_DELETE;
            case "insert", "ins" -> KeyEvent.VK_INSERT;
            case "home" -> KeyEvent.VK_HOME;
            case "end" -> KeyEvent.VK_END;
            case "pageup" -> KeyEvent.VK_PAGE_UP;
            case "pagedown" -> KeyEvent.VK_PAGE_DOWN;
            case "control", "ctrl", "controlleft", "controlright" -> KeyEvent.VK_CONTROL;
            case "alt", "altleft", "altright" -> KeyEvent.VK_ALT;
            case "shift", "shiftleft", "shiftright" -> KeyEvent.VK_SHIFT;
            case "meta", "metaleft", "metaright", "os", "osleft", "osright", "super" -> KeyEvent.VK_WINDOWS;
            case "capslock" -> KeyEvent.VK_CAPS_LOCK;
            case "contextmenu" -> KeyEvent.VK_CONTEXT_MENU;
            case "f1" -> KeyEvent.VK_F1;
            case "f2" -> KeyEvent.VK_F2;
            case "f3" -> KeyEvent.VK_F3;
            case "f4" -> KeyEvent.VK_F4;
            case "f5" -> KeyEvent.VK_F5;
            case "f6" -> KeyEvent.VK_F6;
            case "f7" -> KeyEvent.VK_F7;
            case "f8" -> KeyEvent.VK_F8;
            case "f9" -> KeyEvent.VK_F9;
            case "f10" -> KeyEvent.VK_F10;
            case "f11" -> KeyEvent.VK_F11;
            case "f12" -> KeyEvent.VK_F12;
            default -> {
                if (key.length() == 1) {
                    yield KeyEvent.getExtendedKeyCodeForChar(key.charAt(0));
                }
                // KeyboardEvent.code like KeyA, Digit1
                if (k.startsWith("key") && k.length() == 4) {
                    yield KeyEvent.getExtendedKeyCodeForChar(Character.toUpperCase(k.charAt(3)));
                }
                if (k.startsWith("digit") && k.length() == 6) {
                    yield KeyEvent.getExtendedKeyCodeForChar(k.charAt(5));
                }
                if (k.startsWith("numpad") && k.length() == 7 && Character.isDigit(k.charAt(6))) {
                    yield KeyEvent.VK_NUMPAD0 + (k.charAt(6) - '0');
                }
                yield -1;
            }
        };
    }
}
