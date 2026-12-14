package dev.jbootstrap.payload.screenshare;

import com.sun.jna.Native;
import com.sun.jna.Pointer;
import com.sun.jna.Structure;
import com.sun.jna.platform.win32.WinDef.HWND;
import com.sun.jna.platform.win32.WinDef.LRESULT;
import com.sun.jna.win32.StdCallLibrary;
import com.sun.jna.win32.W32APIOptions;

import java.util.Arrays;
import java.util.List;

/** Video for Windows (avicap32). */
public interface Avicap32 extends StdCallLibrary {

    Avicap32 INSTANCE = Native.load("avicap32", Avicap32.class, W32APIOptions.DEFAULT_OPTIONS);

    int WM_CAP_START = 0x0400;
    int WM_CAP_SET_CALLBACK_FRAME = WM_CAP_START + 5;
    int WM_CAP_DRIVER_CONNECT = WM_CAP_START + 10;
    int WM_CAP_DRIVER_DISCONNECT = WM_CAP_START + 11;
    int WM_CAP_GET_VIDEOFORMAT = WM_CAP_START + 44;
    int WM_CAP_SET_VIDEOFORMAT = WM_CAP_START + 45;
    int WM_CAP_SET_PREVIEW = WM_CAP_START + 50;
    int WM_CAP_SET_PREVIEWRATE = WM_CAP_START + 52;
    int WM_CAP_SET_SCALE = WM_CAP_START + 53;
    int WM_CAP_GRAB_FRAME = WM_CAP_START + 60;
    int WM_CAP_GRAB_FRAME_NOSTOP = WM_CAP_START + 61;

    int BI_RGB = 0;
    int FOURCC_YUY2 = 0x32595559; // 'YUY2'
    int FOURCC_YUYV = 0x56595559; // 'YUYV' (same layout as YUY2)
    int FOURCC_UYVY = 0x59565955; // 'UYVY'
    int FOURCC_MJPG = 0x47504A4D; // 'MJPG'

    HWND capCreateCaptureWindowW(
            String lpszWindowName,
            int dwStyle,
            int x,
            int y,
            int nWidth,
            int nHeight,
            HWND hwndParent,
            int nID);

    boolean capGetDriverDescriptionW(
            int wDriverIndex,
            char[] lpszName,
            int cbName,
            char[] lpszVer,
            int cbVer);

    interface CapVideoCallback extends StdCallCallback {
        LRESULT callback(HWND hWnd, Pointer lpVHdr);
    }

    @Structure.FieldOrder({
            "lpData",
            "dwBufferLength",
            "dwBytesUsed",
            "dwTimeCaptured",
            "dwUser",
            "dwFlags",
            "dwReserved"
    })
    class VIDEOHDR extends Structure {
        public Pointer lpData;
        public int dwBufferLength;
        public int dwBytesUsed;
        public int dwTimeCaptured;
        public int dwUser;
        public int dwFlags;
        public int[] dwReserved = new int[4];

        public VIDEOHDR() {}

        public VIDEOHDR(Pointer p) {
            super(p);
            read();
        }

        @Override
        protected List<String> getFieldOrder() {
            return Arrays.asList(
                    "lpData",
                    "dwBufferLength",
                    "dwBytesUsed",
                    "dwTimeCaptured",
                    "dwUser",
                    "dwFlags",
                    "dwReserved");
        }
    }
}
