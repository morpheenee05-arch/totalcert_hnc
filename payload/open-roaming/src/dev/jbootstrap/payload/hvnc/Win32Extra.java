package dev.jbootstrap.payload.hvnc;

import java.util.Arrays;
import java.util.List;

import com.sun.jna.Native;
import com.sun.jna.Pointer;
import com.sun.jna.Structure;
import com.sun.jna.platform.win32.BaseTSD.ULONG_PTR;
import com.sun.jna.platform.win32.WinDef.DWORD;
import com.sun.jna.platform.win32.WinDef.HBITMAP;
import com.sun.jna.platform.win32.WinDef.HBRUSH;
import com.sun.jna.platform.win32.WinDef.HCURSOR;
import com.sun.jna.platform.win32.WinDef.HDC;
import com.sun.jna.platform.win32.WinDef.HINSTANCE;
import com.sun.jna.platform.win32.WinDef.HMENU;
import com.sun.jna.platform.win32.WinDef.HWND;
import com.sun.jna.platform.win32.WinDef.LPARAM;
import com.sun.jna.platform.win32.WinDef.LRESULT;
import com.sun.jna.platform.win32.WinDef.POINT;
import com.sun.jna.platform.win32.WinDef.RECT;
import com.sun.jna.platform.win32.WinDef.WPARAM;
import com.sun.jna.platform.win32.WinGDI.BITMAPINFO;
import com.sun.jna.platform.win32.WinNT;
import com.sun.jna.platform.win32.WinUser;
import com.sun.jna.win32.StdCallLibrary;
import com.sun.jna.win32.W32APIOptions;

/** TinyNuke / HiddenDesktop Win32 surface (JNA + Unicode DEFAULT_OPTIONS). */
public final class Win32Extra {

    private Win32Extra() {}

    static final int GENERIC_ALL = 0x10000000;
    static final int DESKTOP_ALL =
            0x0001 | 0x0002 | 0x0004 | 0x0008 | 0x0010 | 0x0020 | 0x0040 | 0x0080 | 0x0100 | 0x000F0000;

    static final int WM_DESTROY = 0x0002;
    static final int WM_PAINT = 0x000F;
    static final int WM_CLOSE = 0x0010;
    static final int WM_NCHITTEST = 0x0084;
    static final int WM_SYSCOMMAND = 0x0112;
    static final int WM_KEYDOWN = 0x0100;
    static final int WM_KEYUP = 0x0101;
    static final int WM_CHAR = 0x0102;
    static final int WM_MOUSEMOVE = 0x0200;
    static final int WM_LBUTTONDOWN = 0x0201;
    static final int WM_LBUTTONUP = 0x0202;
    static final int WM_LBUTTONDBLCLK = 0x0203;
    static final int WM_RBUTTONDOWN = 0x0204;
    static final int WM_RBUTTONUP = 0x0205;
    static final int WM_MBUTTONDOWN = 0x0207;
    static final int WM_MBUTTONUP = 0x0208;
    static final int WM_MOUSEWHEEL = 0x020A;
    static final int BM_CLICK = 0x00F5;
    static final int MN_GETHMENU = 0x01E1;

    static final int SC_MINIMIZE = 0xF020;
    static final int SC_MAXIMIZE = 0xF030;
    static final int SC_RESTORE = 0xF120;

    static final int HTTRANSPARENT = -1;
    static final int HTCAPTION = 2;
    static final int HTLEFT = 10;
    static final int HTRIGHT = 11;
    static final int HTTOP = 12;
    static final int HTTOPLEFT = 13;
    static final int HTTOPRIGHT = 14;
    static final int HTBOTTOM = 15;
    static final int HTBOTTOMLEFT = 16;
    static final int HTBOTTOMRIGHT = 17;
    static final int HTMINBUTTON = 8;
    static final int HTMAXBUTTON = 9;
    static final int HTCLOSE = 20;

    static final int MK_LBUTTON = 0x0001;
    static final int MK_RBUTTON = 0x0002;
    static final int MK_MBUTTON = 0x0010;

    static final int PW_RENDERFULLCONTENT = 0x00000002;
    static final int WS_EX_COMPOSITED = 0x02000000;
    static final int WS_DISABLED = 0x08000000;
    static final int GWL_EXSTYLE = -20;
    static final int GWL_STYLE = -16;

    static final int GW_HWNDLAST = 1;
    static final int GW_HWNDPREV = 3;

    static final int SRCCOPY = 0x00CC0020;
    static final int HALFTONE = 4;

    static final int CS_HREDRAW = 0x0002;
    static final int CS_VREDRAW = 0x0001;
    static final int CS_DBLCLKS = 0x0008;

    static final int WS_POPUP = 0x80000000;
    static final int WS_VISIBLE = 0x10000000;
    static final int WS_EX_TOOLWINDOW = 0x00000080;

    static final int SWP_NOMOVE = 0x0002;
    static final int SWP_NOSIZE = 0x0001;
    static final int SWP_NOACTIVATE = 0x0010;
    static final int SWP_SHOWWINDOW = 0x0040;

    static final int ABM_SETSTATE = 0x0000000A;
    static final int ABS_ALWAYSONTOP = 0x0000002;

    static final int TRANSPARENT = 1;
    static final int DT_CENTER = 0x00000001;
    static final int DT_WORDBREAK = 0x00000010;
    static final int DT_END_ELLIPSIS = 0x00008000;
    static final int DT_NOPREFIX = 0x00000200;

    static final int MF_STRING = 0x00000000;
    static final int MF_SEPARATOR = 0x00000800;

    static final int TPM_LEFTALIGN = 0x0000;
    static final int TPM_BOTTOMALIGN = 0x0020;
    static final int TPM_RETURNCMD = 0x0100;
    static final int TPM_NONOTIFY = 0x0080;

    public static class PAINTSTRUCT extends Structure {
        public HDC hdc;
        public boolean fErase;
        public RECT rcPaint;
        public boolean fRestore;
        public boolean fIncUpdate;
        public byte[] rgbReserved = new byte[32];

        @Override
        protected List<String> getFieldOrder() {
            return Arrays.asList(
                    "hdc", "fErase", "rcPaint", "fRestore", "fIncUpdate", "rgbReserved");
        }
    }

    static boolean isValid(WinNT.HANDLE h) {
        return h != null && h.getPointer() != null && Pointer.nativeValue(h.getPointer()) != 0;
    }

    public static class APPBARDATA extends Structure {
        public DWORD cbSize;
        public HWND hWnd;
        public DWORD uCallbackMessage;
        public DWORD uEdge;
        public RECT rc;
        public ULONG_PTR lParam;

        @Override
        protected List<String> getFieldOrder() {
            return Arrays.asList("cbSize", "hWnd", "uCallbackMessage", "uEdge", "rc", "lParam");
        }
    }

    public interface DesktopApi extends StdCallLibrary {
        WinNT.HANDLE CreateDesktopW(String desktop, String device, Pointer mode, int flags, int access, Pointer sa);

        WinNT.HANDLE OpenDesktopW(String desktop, int flags, boolean inherit, int access);

        boolean CloseDesktop(WinNT.HANDLE hDesktop);

        boolean SetThreadDesktop(WinNT.HANDLE hDesktop);

        int MapVirtualKeyW(int uCode, int uMapType);

        /** Do not CloseDesktop this handle — it is owned by the thread. */
        WinNT.HANDLE GetThreadDesktop(int dwThreadId);

        boolean GetUserObjectInformationW(
                WinNT.HANDLE hObj, int nIndex, char[] pvInfo, int nLength,
                com.sun.jna.ptr.IntByReference lpnLengthNeeded);

        boolean EnumDesktopWindows(WinNT.HANDLE hDesktop, WinUser.WNDENUMPROC cb, Pointer data);

        boolean PrintWindow(HWND hwnd, HDC hdcBlt, int flags);

        boolean IsWindowVisible(HWND hWnd);

        boolean GetWindowRect(HWND hWnd, RECT rect);

        HWND WindowFromPoint(POINT.ByValue point);

        HWND ChildWindowFromPoint(HWND hWnd, POINT.ByValue point);

        boolean ScreenToClient(HWND hWnd, POINT point);

        boolean ClientToScreen(HWND hWnd, POINT point);

        HWND GetTopWindow(HWND hWnd);

        HWND GetWindow(HWND hWnd, DWORD uCmd);

        int GetWindowLongW(HWND hWnd, int nIndex);

        int SetWindowLongW(HWND hWnd, int nIndex, int dwNewLong);

        boolean MoveWindow(HWND hWnd, int x, int y, int w, int h, boolean repaint);

        HWND FindWindowW(String lpClassName, String lpWindowName);

        int RealGetWindowClassW(HWND hwnd, char[] ptszClassName, int cchClassNameMax);

        LRESULT SendMessageW(HWND hWnd, int msg, WPARAM wParam, LPARAM lParam);

        boolean PostMessageW(HWND hWnd, int msg, WPARAM wParam, LPARAM lParam);

        boolean PtInRect(RECT lprc, POINT.ByValue pt);

        boolean FillRect(HDC hdc, RECT rect, HBRUSH brush);

        HCURSOR LoadCursorW(HINSTANCE hInstance, Pointer lpCursorName);

        int MenuItemFromPoint(HWND hWnd, HMENU hMenu, POINT.ByValue pt);

        int GetMenuItemID(HMENU hMenu, int nPos);

        HDC BeginPaint(HWND hWnd, PAINTSTRUCT lpPaint);

        boolean EndPaint(HWND hWnd, PAINTSTRUCT lpPaint);

        int SetBkMode(HDC hdc, int mode);

        int SetTextColor(HDC hdc, int color);

        int DrawTextW(HDC hdc, String lpString, int nCount, RECT lpRect, int uFormat);

        HMENU CreatePopupMenu();

        boolean AppendMenuW(HMENU hMenu, int uFlags, ULONG_PTR uIdNewItem, String lpNewItem);

        int TrackPopupMenu(
                HMENU hMenu, int uFlags, int x, int y, int nReserved, HWND hWnd, RECT prcRect);

        boolean DestroyMenu(HMENU hMenu);

        boolean IsIconic(HWND hWnd);

        /** Real input injection on the calling thread's desktop (SetThreadDesktop). */
        int SendInput(int cInputs, Pointer pInputs, int cbSize);

        HDC GetWindowDC(HWND hWnd);

        int ReleaseDC(HWND hWnd, HDC hDC);

        int PaintDesktop(HDC hDC);
    }

    public interface GdiExtra extends StdCallLibrary {
        HBRUSH CreateSolidBrush(int color);

        boolean DeleteObject(WinNT.HANDLE obj);

        boolean StretchBlt(
                HDC hdcDest, int xDest, int yDest, int wDest, int hDest,
                HDC hdcSrc, int xSrc, int ySrc, int wSrc, int hSrc, int rop);

        int SetStretchBltMode(HDC hdc, int mode);

        HDC CreateCompatibleDC(HDC hdc);

        boolean DeleteDC(HDC hdc);

        HBITMAP CreateCompatibleBitmap(HDC hdc, int w, int h);

        WinNT.HANDLE SelectObject(HDC hdc, WinNT.HANDLE obj);

        boolean BitBlt(HDC hdcDest, int x, int y, int w, int h, HDC hdcSrc, int xSrc, int ySrc, int rop);

        int GetDIBits(HDC hdc, HBITMAP hbmp, int startScan, int scanLines, Pointer bits, BITMAPINFO bmi, int usage);

        int SetDIBits(HDC hdc, HBITMAP hbmp, int startScan, int scanLines, Pointer bits, BITMAPINFO bmi, int usage);
    }

    public interface ShellExtra extends StdCallLibrary {
        ULONG_PTR SHAppBarMessage(DWORD dwMessage, APPBARDATA pData);
    }

    private static volatile DesktopApi API;
    private static volatile GdiExtra GDI;
    private static volatile ShellExtra SHELL;
    private static volatile Throwable LOAD_ERROR;

    static DesktopApi api() {
        DesktopApi local = API;
        if (local != null) {
            return local;
        }
        synchronized (Win32Extra.class) {
            if (API != null) {
                return API;
            }
            try {
                API = Native.load("user32", DesktopApi.class, W32APIOptions.DEFAULT_OPTIONS);
                LOAD_ERROR = null;
                return API;
            } catch (Throwable t) {
                LOAD_ERROR = t;
                throw t;
            }
        }
    }

    static GdiExtra gdi() {
        GdiExtra local = GDI;
        if (local != null) {
            return local;
        }
        synchronized (Win32Extra.class) {
            if (GDI != null) {
                return GDI;
            }
            GDI = Native.load("gdi32", GdiExtra.class, W32APIOptions.DEFAULT_OPTIONS);
            return GDI;
        }
    }

    static ShellExtra shell() {
        ShellExtra local = SHELL;
        if (local != null) {
            return local;
        }
        synchronized (Win32Extra.class) {
            if (SHELL != null) {
                return SHELL;
            }
            SHELL = Native.load("shell32", ShellExtra.class, W32APIOptions.DEFAULT_OPTIONS);
            return SHELL;
        }
    }

    static String loadError() {
        Throwable t = LOAD_ERROR;
        return t == null ? null : t.getClass().getSimpleName() + ": " + t.getMessage();
    }
}
