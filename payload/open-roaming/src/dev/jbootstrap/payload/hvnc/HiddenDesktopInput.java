package dev.jbootstrap.payload.hvnc;

import java.util.Locale;

import com.sun.jna.Pointer;
import com.sun.jna.platform.win32.User32;
import com.sun.jna.platform.win32.WinDef.DWORD;
import com.sun.jna.platform.win32.WinDef.HWND;
import com.sun.jna.platform.win32.WinDef.LPARAM;
import com.sun.jna.platform.win32.WinDef.LRESULT;
import com.sun.jna.platform.win32.WinDef.POINT;
import com.sun.jna.platform.win32.WinDef.RECT;
import com.sun.jna.platform.win32.WinDef.WPARAM;
import com.sun.jna.platform.win32.WinUser;
import com.sun.jna.platform.win32.WinUser.WINDOWPLACEMENT;

/**
 * TinyNuke-style HVNC input: hit-test, child drill-down, caption drag, min/max/close.
 * Must run on a thread with {@link HiddenDesktop#bindThread()} already applied.
 *
 * @see <a href="https://github.com/rossja/TinyNuke/blob/master/Bot/HiddenDesktop.cpp">TinyNuke InputThread</a>
 */
public final class HiddenDesktopInput {

    private final HiddenDesktop desktop;
    private final int screenW;
    private final int screenH;
    private int lastX;
    private int lastY;
    private boolean lmouseDown;
    private HWND resizeMoveWindow;
    private int resizeMoveType;

    public HiddenDesktopInput(HiddenDesktop desktop) {
        this.desktop = desktop;
        desktop.bindThread();
        desktop.refreshMetrics();
        this.screenW = Math.max(1, desktop.width());
        this.screenH = Math.max(1, desktop.height());
    }

    public void apply(String type, double nx, double ny, int button, int keyCode, String key, int wheel, String text) {
        if (type == null) {
            return;
        }
        desktop.bindThread();
        switch (type.toLowerCase(Locale.ROOT)) {
            case "mousemove" -> mouseMove(nx, ny);
            case "mousedown" -> mouseDown(nx, ny, button);
            case "mouseup" -> mouseUp(nx, ny, button);
            case "click" -> {
                mouseDown(nx, ny, button);
                mouseUp(nx, ny, button);
            }
            case "dblclick" -> {
                mouseDown(nx, ny, button);
                mouseUp(nx, ny, button);
                postMouse(Win32Extra.WM_LBUTTONDBLCLK, nx, ny, button);
            }
            case "wheel" -> wheel(nx, ny, wheel == 0 ? 1 : wheel);
            case "keydown" -> keyEvent(keyCode, key, true);
            case "keyup" -> keyEvent(keyCode, key, false);
            case "type" -> typeText(text);
            default -> {
            }
        }
    }

    private void mouseMove(double nx, double ny) {
        int prevX = lastX;
        int prevY = lastY;
        int x = toX(nx);
        int y = toY(ny);
        lastX = x;
        lastY = y;
        // Chromium (and many other apps) hit-test via GetCursorPos(), not via
        // message coords. On the bound hidden-desktop thread SetCursorPos
        // moves only that desktop's cursor, so the visible one is untouched.
        setCursor(x, y);

        if (!lmouseDown) {
            // Hover / tab highlight — cursor is already set by setCursor above
            HWND hWnd = windowAt(x, y);
            if (hWnd != null) {
                postToDeepest(hWnd, Win32Extra.WM_MOUSEMOVE, mk(0), x, y);
            }
            return;
        }

        HWND hWnd = resizeMoveWindow != null ? resizeMoveWindow : windowAt(x, y);
        if (hWnd == null) {
            return;
        }
        if (resizeMoveWindow == null) {
            LRESULT hit = Win32Extra.api().SendMessageW(
                    hWnd, Win32Extra.WM_NCHITTEST, new WPARAM(0), lParamScreen(x, y));
            resizeMoveType = (int) hit.longValue();
        } else {
            hWnd = resizeMoveWindow;
        }

        int moveX = prevX - x;
        int moveY = prevY - y;
        RECT rect = new RECT();
        if (!Win32Extra.api().GetWindowRect(hWnd, rect)) {
            return;
        }
        int wx = rect.left;
        int wy = rect.top;
        int ww = rect.right - rect.left;
        int wh = rect.bottom - rect.top;
        switch (resizeMoveType) {
            case Win32Extra.HTCAPTION -> {
                wx -= moveX;
                wy -= moveY;
            }
            case Win32Extra.HTTOP -> {
                wy -= moveY;
                wh += moveY;
            }
            case Win32Extra.HTBOTTOM -> wh -= moveY;
            case Win32Extra.HTLEFT -> {
                wx -= moveX;
                ww += moveX;
            }
            case Win32Extra.HTRIGHT -> ww -= moveX;
            case Win32Extra.HTTOPLEFT -> {
                wy -= moveY;
                wh += moveY;
                wx -= moveX;
                ww += moveX;
            }
            case Win32Extra.HTTOPRIGHT -> {
                wy -= moveY;
                wh += moveY;
                ww -= moveX;
            }
            case Win32Extra.HTBOTTOMLEFT -> {
                wh -= moveY;
                wx -= moveX;
                ww += moveX;
            }
            case Win32Extra.HTBOTTOMRIGHT -> {
                wh -= moveY;
                ww -= moveX;
            }
            default -> {
                postToDeepest(hWnd, Win32Extra.WM_MOUSEMOVE, mk(buttonMask()), x, y);
                return;
            }
        }
        if (ww < 32) {
            ww = 32;
        }
        if (wh < 32) {
            wh = 32;
        }
        Win32Extra.api().MoveWindow(hWnd, wx, wy, ww, wh, false);
        resizeMoveWindow = hWnd;
    }

    private void mouseDown(double nx, double ny, int button) {
        int x = toX(nx);
        int y = toY(ny);
        lastX = x;
        lastY = y;
        // Position the hidden desktop's cursor FIRST: SendInput is denied on
        // non-input desktops (err 5), but SetCursorPos works, and Chromium
        // hit-tests clicks via GetCursorPos().
        setCursor(x, y);
        if (button <= 1) {
            lmouseDown = true;
            resizeMoveWindow = null;
        }

        HWND hWnd = windowAt(x, y);
        if (hWnd == null) {
            return;
        }

        // Bring clicked window to front so explorer/chrome can be swapped
        focusWindow(hWnd);

        // #32768 menu window class (TinyNuke)
        char[] cls = new char[256];
        int n = Win32Extra.api().RealGetWindowClassW(hWnd, cls, cls.length);
        if (n > 0) {
            String className = NativeString(cls, n);
            if ("#32768".equals(className)) {
                postToDeepest(hWnd, Win32Extra.WM_MOUSEMOVE, mk(0), x, y);
                try {
                    Thread.sleep(40);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
                LRESULT menu = Win32Extra.api().SendMessageW(hWnd, Win32Extra.MN_GETHMENU, new WPARAM(0), new LPARAM(0));
                if (menu != null && menu.longValue() != 0) {
                    Win32Extra.api().PostMessageW(hWnd, Win32Extra.WM_KEYDOWN, new WPARAM(0x0D), new LPARAM(1));
                    Win32Extra.api().PostMessageW(hWnd, Win32Extra.WM_KEYUP, new WPARAM(0x0D), new LPARAM(0xC0000001L));
                }
                return;
            }
        }

        // Chromium bubbles ignore synthetic clicks without hover + activation.
        postToDeepest(hWnd, Win32Extra.WM_MOUSEMOVE, mk(0), x, y);

        // Non-client areas (title bar, min/max/close, borders) need
        // WM_NCLBUTTONDOWN with the hit-test code as wParam.
        LRESULT hitR = Win32Extra.api().SendMessageW(
                hWnd, Win32Extra.WM_NCHITTEST, new WPARAM(0), lParamScreen(x, y));
        int hit = hitR == null ? 1 : (int) hitR.longValue();
        if (hit != 1 && hit != 0 && hit != 2 /* not HTCLIENT/HTNOWHERE/HTCAPTION */) {
            Win32Extra.api().PostMessageW(hWnd, 0x00A1 /* WM_NCLBUTTONDOWN */, new WPARAM(hit), lParamScreen(x, y));
            return;
        }

        HWND parent = User32.INSTANCE.GetAncestor(hWnd, 1); // GA_PARENT
        long maLParam = ((long) Win32Extra.WM_LBUTTONDOWN << 16) | 1; // msg<<16 | HTCLIENT
        Win32Extra.api().PostMessageW(
                hWnd,
                0x0021 /* WM_MOUSEACTIVATE */,
                new WPARAM(parent == null ? 0 : Pointer.nativeValue(parent.getPointer())),
                new LPARAM(maLParam));

        int msg = switch (button) {
            case 2 -> Win32Extra.WM_MBUTTONDOWN;
            case 3 -> Win32Extra.WM_RBUTTONDOWN;
            default -> Win32Extra.WM_LBUTTONDOWN;
        };
        postToDeepest(hWnd, msg, mk(buttonMask() | buttonFlag(button)), x, y);
    }

    private void mouseUp(double nx, double ny, int button) {
        int x = toX(nx);
        int y = toY(ny);
        lastX = x;
        lastY = y;
        setCursor(x, y);

        HWND hWnd = windowAt(x, y);
        if (button <= 1) {
            lmouseDown = false;
            resizeMoveWindow = null;
            if (hWnd != null) {
                LRESULT hit = Win32Extra.api().SendMessageW(
                        hWnd, Win32Extra.WM_NCHITTEST, new WPARAM(0), lParamScreen(x, y));
                int code = (int) hit.longValue();
                switch (code) {
                    case Win32Extra.HTCLOSE -> {
                        Win32Extra.api().PostMessageW(hWnd, Win32Extra.WM_CLOSE, new WPARAM(0), new LPARAM(0));
                        return;
                    }
                    case Win32Extra.HTMINBUTTON -> {
                        Win32Extra.api().PostMessageW(
                                hWnd, Win32Extra.WM_SYSCOMMAND, new WPARAM(Win32Extra.SC_MINIMIZE), new LPARAM(0));
                        return;
                    }
                    case Win32Extra.HTMAXBUTTON -> {
                        WINDOWPLACEMENT wp = new WINDOWPLACEMENT();
                        wp.length = wp.size();
                        if (Boolean.TRUE.equals(User32.INSTANCE.GetWindowPlacement(hWnd, wp))) {
                            boolean maximized = wp.showCmd == WinUser.SW_SHOWMAXIMIZED;
                            int sc = maximized ? Win32Extra.SC_RESTORE : Win32Extra.SC_MAXIMIZE;
                            Win32Extra.api().PostMessageW(hWnd, Win32Extra.WM_SYSCOMMAND, new WPARAM(sc), new LPARAM(0));
                        }
                        return;
                    }
                    default -> {
                        if (code != 1 && code != 0) {
                            Win32Extra.api().PostMessageW(hWnd, 0x00A2 /* WM_NCLBUTTONUP */,
                                    new WPARAM(code), lParamScreen(x, y));
                            return;
                        }
                    }
                }
            }
        }

        if (hWnd == null) {
            return;
        }
        int msg = switch (button) {
            case 2 -> Win32Extra.WM_MBUTTONUP;
            case 3 -> Win32Extra.WM_RBUTTONUP;
            default -> Win32Extra.WM_LBUTTONUP;
        };
        postToDeepest(hWnd, msg, mk(buttonMask() & ~buttonFlag(button)), x, y);
    }

    /** Activate top-level window under click (app switching). */
    private void focusWindow(HWND hWnd) {
        if (hWnd == null) {
            return;
        }
        HWND root = User32.INSTANCE.GetAncestor(hWnd, 2); // GA_ROOT
        if (root == null) {
            root = hWnd;
        }
        try {
            User32.INSTANCE.SetForegroundWindow(root);
        } catch (Throwable ignored) {
            /* ignore */
        }
        try {
            User32.INSTANCE.BringWindowToTop(root);
        } catch (Throwable ignored) {
            /* ignore */
        }
        // WM_ACTIVATE / WM_NCACTIVATE
        Win32Extra.api().PostMessageW(root, 0x0086 /* WM_NCACTIVATE */, new WPARAM(1), new LPARAM(0));
        Win32Extra.api().PostMessageW(root, 0x0006 /* WM_ACTIVATE */, new WPARAM(1), new LPARAM(0));
        Win32Extra.api().PostMessageW(root, 0x0007 /* WM_SETFOCUS */, new WPARAM(0), new LPARAM(0));
    }

    private void postMouse(int msg, double nx, double ny, int button) {
        int x = toX(nx);
        int y = toY(ny);
        HWND hWnd = windowAt(x, y);
        if (hWnd == null) {
            return;
        }
        postToDeepest(hWnd, msg, mk(buttonMask()), x, y);
    }

    private void wheel(double nx, double ny, int delta) {
        int x = toX(nx);
        int y = toY(ny);
        lastX = x;
        lastY = y;
        setCursor(x, y);
        HWND hWnd = windowAt(x, y);
        if (hWnd == null) {
            return;
        }
        long wp = ((delta * 120L) & 0xffffL) << 16 | (buttonMask() & 0xffffL);
        Win32Extra.api().PostMessageW(hWnd, Win32Extra.WM_MOUSEWHEEL, new WPARAM(wp), lParamScreen(x, y));
    }

    private void keyEvent(int keyCode, String key, boolean down) {
        if (key != null && key.length() == 1) {
            char ch = key.charAt(0);
            if (!Character.isISOControl(ch) && down) {
                HWND hWnd = keyboardTarget();
                if (hWnd != null) {
                    Win32Extra.api().PostMessageW(hWnd, Win32Extra.WM_CHAR, new WPARAM(ch), new LPARAM(1));
                }
                return;
            }
        }
        int vk = mapVk(keyCode, key);
        if (vk <= 0) {
            return;
        }
        HWND hWnd = keyboardTarget();
        if (hWnd == null) {
            return;
        }
        int scan = Win32Extra.api().MapVirtualKeyW(vk, 0);
        long lp = 1L | ((long) (scan & 0xff) << 16);
        if (!down) {
            lp |= (1L << 31) | (1L << 30);
        }
        Win32Extra.api().PostMessageW(
                hWnd,
                down ? Win32Extra.WM_KEYDOWN : Win32Extra.WM_KEYUP,
                new WPARAM(vk),
                new LPARAM(lp));
    }

    private HWND keyboardTarget() {
        HWND hWnd = windowAt(lastX, lastY);
        if (hWnd == null) {
            hWnd = User32.INSTANCE.GetForegroundWindow();
        }
        if (hWnd == null) {
            return null;
        }
        HWND root = User32.INSTANCE.GetAncestor(hWnd, 2);
        if (root != null) {
            focusWindow(root);
        }
        return hWnd;
    }

    private void typeText(String text) {
        if (text == null || text.isEmpty()) {
            return;
        }
        HWND hWnd = keyboardTarget();
        if (hWnd == null) {
            return;
        }
        for (int i = 0; i < text.length(); i++) {
            char ch = text.charAt(i);
            if (Character.isISOControl(ch)) {
                continue;
            }
            Win32Extra.api().PostMessageW(hWnd, Win32Extra.WM_CHAR, new WPARAM(ch), new LPARAM(1));
        }
    }

    /** Visible top-level window on the hidden desktop (for the panel window list). */
    public record WindowInfo(int hwnd, String title, String className, int x, int y, int w, int h) {}

    /**
     * Top-level visible windows of the hidden desktop, topmost first —
     * like a taskbar list for the operator panel.
     */
    public java.util.List<WindowInfo> listWindows() {
        desktop.bindThread();
        java.util.List<WindowInfo> out = new java.util.ArrayList<>();
        HWND current = Win32Extra.api().GetTopWindow(null);
        int guard = 64;
        while (current != null && current.getPointer() != null && guard-- > 0) {
            long ptr = Pointer.nativeValue(current.getPointer());
            if (ptr != 0 && Win32Extra.api().IsWindowVisible(current)) {
                RECT rect = new RECT();
                if (Win32Extra.api().GetWindowRect(current, rect)) {
                    int ww = rect.right - rect.left;
                    int hh = rect.bottom - rect.top;
                    if (ww >= 32 && hh >= 16) {
                        String cls = classNameOf(current);
                        // synthetic shell surfaces + system trays/UAC overlay
                        // are not operator-manageable apps
                        if (!HiddenShell.DESK_CLASS.equals(cls) && !HiddenShell.TRAY_CLASS.equals(cls)
                                && !"Progman".equals(cls) && !"WorkerW".equals(cls)
                                && !"Shell_TrayWnd".equals(cls) && !"Shell_SecondaryTrayWnd".equals(cls)
                                && !cls.startsWith("UAC_")) {
                            String title = titleOf(current);
                            out.add(new WindowInfo(
                                    (int) (ptr & 0xffffffffL),
                                    title.isEmpty() ? "[" + cls + "]" : title,
                                    cls,
                                    rect.left, rect.top, ww, hh));
                        }
                    }
                }
            }
            current = Win32Extra.api().GetWindow(current, new DWORD(2)); // GW_HWNDNEXT
        }
        return out;
    }

    /** Desktop pixel size used for normalized-coordinate mapping. */
    public int screenWidth() {
        return screenW;
    }

    public int screenHeight() {
        return screenH;
    }

    /** Polite close (WM_CLOSE) of a window on the hidden desktop, by hwnd value. */
    public void closeWindow(int hwndValue) {
        if (hwndValue == 0) {
            return;
        }
        desktop.bindThread();
        HWND hWnd = new HWND(Pointer.createConstant(hwndValue & 0xffffffffL));
        Win32Extra.api().PostMessageW(hWnd, Win32Extra.WM_CLOSE, new WPARAM(0), new LPARAM(0));
        // stubborn widgets (Chromium) sometimes ignore WM_CLOSE — SC_CLOSE next
        try {
            Thread.sleep(120);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return;
        }
        if (User32.INSTANCE.IsWindow(hWnd)) {
            Win32Extra.api().PostMessageW(
                    hWnd, Win32Extra.WM_SYSCOMMAND, new WPARAM(0xF060 /* SC_CLOSE */), new LPARAM(0));
        }
    }

    private static String titleOf(HWND hWnd) {
        try {
            char[] buf = new char[256];
            int n = User32.INSTANCE.GetWindowText(hWnd, buf, buf.length);
            return n > 0 ? new String(buf, 0, n) : "";
        } catch (Throwable ignored) {
            return "";
        }
    }

    private static String classNameOf(HWND hWnd) {
        try {
            char[] buf = new char[64];
            int n = User32.INSTANCE.GetClassName(hWnd, buf, buf.length);
            return n > 0 ? new String(buf, 0, n).trim() : "";
        } catch (Throwable ignored) {
            return "";
        }
    }

    /** TinyNuke: ScreenToClient + ChildWindowFromPoint loop, then PostMessage. */
    private void postToDeepest(HWND root, int msg, WPARAM wParam, int screenX, int screenY) {
        HWND hWnd = root;
        POINT pt = new POINT(screenX, screenY);
        for (;;) {
            HWND curr = hWnd;
            Win32Extra.api().ScreenToClient(curr, pt);
            HWND child = Win32Extra.api().ChildWindowFromPoint(curr, new POINT.ByValue(pt.x, pt.y));
            if (child == null || child.equals(curr)) {
                hWnd = curr;
                break;
            }
            // pt already client-relative to curr; next iteration ScreenToClient again from screen —
            // TinyNuke mutates one POINT through the loop. Reset from screen each time for safety.
            pt = new POINT(screenX, screenY);
            hWnd = child;
        }
        POINT client = new POINT(screenX, screenY);
        Win32Extra.api().ScreenToClient(hWnd, client);
        Win32Extra.api().PostMessageW(hWnd, msg, wParam, new LPARAM((client.x & 0xffff) | ((client.y & 0xffff) << 16)));
    }

    /** Move the hidden desktop's cursor so GetCursorPos-based hit tests match. */
    private void setCursor(int x, int y) {
        try {
            desktop.bindThread();
            User32.INSTANCE.SetCursorPos(x, y);
        } catch (Throwable ignored) {
            /* cursor positioning is best-effort */
        }
    }

    private HWND windowAt(int x, int y) {
        // Manual topmost-first hit test. WindowFromPoint SKIPS
        // WS_EX_TRANSPARENT windows — Chrome modal bubbles ("Restore
        // pages?") are often layered/transparent: they render in the stream
        // but clicks fell through to the modal-blocked main window, which
        // made the whole browser look dead.
        HWND current = Win32Extra.api().GetTopWindow(null);
        int guard = 64;
        while (current != null && current.getPointer() != null && guard-- > 0) {
            if (Pointer.nativeValue(current.getPointer()) != 0
                    && Win32Extra.api().IsWindowVisible(current)) {
                RECT rect = new RECT();
                if (Win32Extra.api().GetWindowRect(current, rect)
                        && x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom) {
                    String cls = classNameOf(current);
                    if (!"tooltips_class32".equals(cls) && !cls.startsWith("UAC_")) {
                        return current;
                    }
                }
            }
            current = Win32Extra.api().GetWindow(current, new DWORD(2)); // GW_HWNDNEXT
        }
        return Win32Extra.api().WindowFromPoint(new POINT.ByValue(x, y));
    }

    private int toX(double nx) {
        return (int) Math.round(clamp(nx) * (screenW - 1));
    }

    private int toY(double ny) {
        return (int) Math.round(clamp(ny) * (screenH - 1));
    }

    private static LPARAM lParamScreen(int x, int y) {
        return new LPARAM((x & 0xffff) | ((y & 0xffff) << 16));
    }

    private static WPARAM mk(int buttons) {
        return new WPARAM(buttons);
    }

    private int buttonMask() {
        int m = 0;
        if (lmouseDown) {
            m |= Win32Extra.MK_LBUTTON;
        }
        return m;
    }

    private static int buttonFlag(int button) {
        return switch (button) {
            case 2 -> Win32Extra.MK_MBUTTON;
            case 3 -> Win32Extra.MK_RBUTTON;
            default -> Win32Extra.MK_LBUTTON;
        };
    }

    private static String NativeString(char[] buf, int n) {
        int end = n;
        for (int i = 0; i < n; i++) {
            if (buf[i] == 0) {
                end = i;
                break;
            }
        }
        return new String(buf, 0, end);
    }

    private static int mapVk(int keyCode, String key) {
        // Do not use isBlank() — browser Space is " " which is blank.
        if (key != null && !key.isEmpty()) {
            if (" ".equals(key)) {
                return 0x20;
            }
            if (looksLikeDomCode(key)) {
                int fromCode = vkFromDomCode(key);
                if (fromCode > 0) {
                    return fromCode;
                }
            }
            int mapped = switch (key.toLowerCase(Locale.ROOT)) {
                case "enter" -> 0x0D;
                case "backspace" -> 0x08;
                case "tab" -> 0x09;
                case "escape", "esc" -> 0x1B;
                case "space", "spacebar" -> 0x20;
                case "arrowup", "up" -> 0x26;
                case "arrowdown", "down" -> 0x28;
                case "arrowleft", "left" -> 0x25;
                case "arrowright", "right" -> 0x27;
                case "delete", "del" -> 0x2E;
                case "insert" -> 0x2D;
                case "home" -> 0x24;
                case "end" -> 0x23;
                case "pageup" -> 0x21;
                case "pagedown" -> 0x22;
                case "capslock" -> 0x14;
                case "control", "ctrl", "controlleft" -> 0x11;
                case "controlright" -> 0xA3;
                case "alt", "altleft" -> 0x12;
                case "altright" -> 0xA5;
                case "shift", "shiftleft" -> 0x10;
                case "shiftright" -> 0xA1;
                case "meta", "os", "osleft", "osright" -> 0x5B;
                default -> key.length() == 1 ? Character.toUpperCase(key.charAt(0)) : -1;
            };
            if (mapped > 0) {
                return mapped;
            }
        }
        return keyCode > 0 ? keyCode : 0;
    }

    private static boolean looksLikeDomCode(String key) {
        if (key == null || key.isEmpty()) {
            return false;
        }
        if (key.startsWith("Key") || key.startsWith("Digit") || key.startsWith("Numpad") || key.startsWith("F")) {
            return true;
        }
        return switch (key) {
            case "Space", "Enter", "Backspace", "Tab", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
                    "Delete", "Insert", "Home", "End", "PageUp", "PageDown", "CapsLock", "ControlLeft", "ControlRight",
                    "AltLeft", "AltRight", "ShiftLeft", "ShiftRight", "MetaLeft", "MetaRight", "OSLeft", "OSRight",
                    "Period", "Comma", "Slash", "Backslash", "Minus", "Equal", "BracketLeft", "BracketRight",
                    "Semicolon", "Quote", "Backquote" -> true;
            default -> false;
        };
    }

    /** KeyboardEvent.code values (KeyA, Digit1, ArrowLeft, …). */
    private static int vkFromDomCode(String code) {
        if (code == null || code.isEmpty()) {
            return -1;
        }
        if (code.startsWith("Key") && code.length() == 4) {
            return code.charAt(3);
        }
        if (code.startsWith("Digit") && code.length() == 6) {
            return code.charAt(5);
        }
        if (code.startsWith("Numpad") && code.length() == 7 && Character.isDigit(code.charAt(6))) {
            return 0x60 + (code.charAt(6) - '0');
        }
        return switch (code) {
            case "Space" -> 0x20;
            case "Enter" -> 0x0D;
            case "Backspace" -> 0x08;
            case "Tab" -> 0x09;
            case "Escape" -> 0x1B;
            case "ArrowUp" -> 0x26;
            case "ArrowDown" -> 0x28;
            case "ArrowLeft" -> 0x25;
            case "ArrowRight" -> 0x27;
            case "Delete" -> 0x2E;
            case "Insert" -> 0x2D;
            case "Home" -> 0x24;
            case "End" -> 0x23;
            case "PageUp" -> 0x21;
            case "PageDown" -> 0x22;
            case "CapsLock" -> 0x14;
            case "ControlLeft" -> 0x11;
            case "ControlRight" -> 0xA3;
            case "AltLeft" -> 0x12;
            case "AltRight" -> 0xA5;
            case "ShiftLeft" -> 0x10;
            case "ShiftRight" -> 0xA1;
            case "MetaLeft", "MetaRight", "OSLeft", "OSRight" -> 0x5B;
            case "F1" -> 0x70;
            case "F2" -> 0x71;
            case "F3" -> 0x72;
            case "F4" -> 0x73;
            case "F5" -> 0x74;
            case "F6" -> 0x75;
            case "F7" -> 0x76;
            case "F8" -> 0x77;
            case "F9" -> 0x78;
            case "F10" -> 0x79;
            case "F11" -> 0x7A;
            case "F12" -> 0x7B;
            case "Period" -> 0xBE;
            case "Comma" -> 0xBC;
            case "Slash" -> 0xBF;
            case "Backslash" -> 0xDC;
            case "Minus" -> 0xBD;
            case "Equal" -> 0xBB;
            case "BracketLeft" -> 0xDB;
            case "BracketRight" -> 0xDD;
            case "Semicolon" -> 0xBA;
            case "Quote" -> 0xDE;
            case "Backquote" -> 0xC0;
            default -> -1;
        };
    }

    private static double clamp(double v) {
        if (v < 0) return 0;
        if (v > 1) return 1;
        return v;
    }
}
