package dev.jbootstrap.payload.screenshare;

import com.sun.jna.Native;
import com.sun.jna.Pointer;
import com.sun.jna.platform.win32.WinDef.HWND;
import com.sun.jna.platform.win32.WinNT.HANDLE;
import com.sun.jna.win32.StdCallLibrary;
import com.sun.jna.win32.W32APIOptions;

/** user32 extras not exposed by jna-platform User32. */
interface WinUserExtra extends StdCallLibrary {
    WinUserExtra INSTANCE = Native.load("user32", WinUserExtra.class, W32APIOptions.DEFAULT_OPTIONS);

    boolean OpenClipboard(HWND hWndNewOwner);

    boolean CloseClipboard();

    HANDLE GetClipboardData(int uFormat);
}

/** kernel32 GlobalLock helpers. */
interface WinKernelExtra extends StdCallLibrary {
    WinKernelExtra INSTANCE = Native.load("kernel32", WinKernelExtra.class, W32APIOptions.DEFAULT_OPTIONS);

    Pointer GlobalLock(HANDLE hMem);

    boolean GlobalUnlock(HANDLE hMem);
}
