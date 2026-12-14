package dev.jbootstrap.payload.screenshare;

import java.awt.Color;
import java.awt.Graphics2D;
import java.awt.RenderingHints;
import java.awt.image.BufferedImage;
import java.awt.image.DataBufferInt;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.atomic.AtomicReference;

import javax.imageio.IIOImage;
import javax.imageio.ImageIO;
import javax.imageio.ImageWriteParam;
import javax.imageio.ImageWriter;
import javax.imageio.stream.MemoryCacheImageOutputStream;

import com.sun.jna.Memory;
import com.sun.jna.Pointer;
import com.sun.jna.platform.win32.User32;
import com.sun.jna.platform.win32.WinDef.HWND;
import com.sun.jna.platform.win32.WinDef.LPARAM;
import com.sun.jna.platform.win32.WinDef.LRESULT;
import com.sun.jna.platform.win32.WinDef.WPARAM;
import com.sun.jna.platform.win32.WinGDI;
import com.sun.jna.platform.win32.WinGDI.BITMAPINFO;
import com.sun.jna.platform.win32.WinUser;
import com.sun.jna.platform.win32.WinUser.MSG;

import dev.jbootstrap.payload.api.DevLog;
import dev.jbootstrap.payload.api.Json;

/**
 * Webcam via Video for Windows <b>frame callback</b> (correct path for modern UVC cams).
 * Clipboard / SAVEDIB / BitBlt of preview often fail even when the LED is on — those
 * cams deliver YUY2/MJPG only through {@code WM_CAP_SET_CALLBACK_FRAME}.
 */
public final class WebcamCapture implements AutoCloseable {

    private static final int CAP_W = 640;
    private static final int CAP_H = 480;
    private static final int WS_POPUP = 0x80000000;
    private static final int PM_REMOVE = 0x0001;

    private final int driverIndex;
    private final int maxWidth;
    private final float quality;
    private HWND hwnd;
    private int srcW = CAP_W;
    private int srcH = CAP_H;
    private int bitCount = 24;
    private int compression = Avicap32.BI_RGB;
    private int outW;
    private int outH;
    private final ByteArrayOutputStream jpegBuf = new ByteArrayOutputStream(96 * 1024);
    private final ImageWriter jpegWriter;
    private final ImageWriteParam jpegParam;
    private BufferedImage canvas;

    /** Keep strong ref — JNA callbacks are GC-sensitive. */
    private final Avicap32.CapVideoCallback frameCb = this::onFrame;
    private final AtomicReference<byte[]> latestRaw = new AtomicReference<>();
    private final Object frameLock = new Object();
    private volatile long framesOk;

    public record CamDevice(int index, String id, String name) {}

    public WebcamCapture(int driverIndex, int maxWidth, float quality) throws Exception {
        this.driverIndex = Math.max(0, driverIndex);
        this.maxWidth = Math.max(320, Math.min(1280, maxWidth));
        this.quality = Math.min(0.85f, Math.max(0.40f, quality));

        Iterator<ImageWriter> writers = ImageIO.getImageWritersByFormatName("jpg");
        if (!writers.hasNext()) {
            throw new IllegalStateException("no JPEG ImageWriter");
        }
        this.jpegWriter = writers.next();
        this.jpegParam = jpegWriter.getDefaultWriteParam();
        if (jpegParam.canWriteCompressed()) {
            jpegParam.setCompressionMode(ImageWriteParam.MODE_EXPLICIT);
            jpegParam.setCompressionQuality(this.quality);
        }

        open();
    }

    public static List<CamDevice> listDevices() {
        List<CamDevice> out = new ArrayList<>();
        try {
            for (int i = 0; i < 10; i++) {
                char[] name = new char[120];
                char[] ver = new char[120];
                if (!Avicap32.INSTANCE.capGetDriverDescriptionW(i, name, name.length, ver, ver.length)) {
                    break;
                }
                String n = NativeString(name);
                if (n.isBlank()) {
                    n = "Camera " + (i + 1);
                }
                out.add(new CamDevice(i, String.valueOf(i), n));
            }
        } catch (UnsatisfiedLinkError | Exception e) {
            DevLog.warn("ss-cam", "enum failed: " + e.getMessage());
        }
        return out;
    }

    public static String listDevicesJson() {
        List<CamDevice> cams = listDevices();
        StringBuilder sb = new StringBuilder(256);
        sb.append('[');
        for (int i = 0; i < cams.size(); i++) {
            if (i > 0) sb.append(',');
            CamDevice c = cams.get(i);
            sb.append('{')
                    .append(Json.intField("index", c.index())).append(',')
                    .append(Json.stringField("id", c.id())).append(',')
                    .append(Json.stringField("name", c.name())).append(',')
                    .append(Json.stringField("kind", "camera"))
                    .append('}');
        }
        sb.append(']');
        return sb.toString();
    }

    public static int resolveIndex(String deviceIdOrName) {
        List<CamDevice> cams = listDevices();
        if (cams.isEmpty()) {
            return -1;
        }
        if (deviceIdOrName == null || deviceIdOrName.isBlank()) {
            return cams.get(0).index();
        }
        String key = deviceIdOrName.trim();
        try {
            int idx = Integer.parseInt(key);
            for (CamDevice c : cams) {
                if (c.index() == idx) return idx;
            }
        } catch (NumberFormatException ignored) {
            /* name match */
        }
        String lower = key.toLowerCase(Locale.ROOT);
        for (CamDevice c : cams) {
            if (c.id().equalsIgnoreCase(key) || c.name().toLowerCase(Locale.ROOT).contains(lower)) {
                return c.index();
            }
        }
        return cams.get(0).index();
    }

    public static boolean isAvailable() {
        return !listDevices().isEmpty();
    }

    private void open() throws Exception {
        hwnd = Avicap32.INSTANCE.capCreateCaptureWindowW(
                "ss-cam",
                WS_POPUP,
                -32000,
                -32000,
                CAP_W,
                CAP_H,
                null,
                0);
        if (hwnd == null) {
            throw new IllegalStateException("capCreateCaptureWindow failed");
        }
        User32.INSTANCE.ShowWindow(hwnd, WinUser.SW_HIDE);

        long ok = User32.INSTANCE
                .SendMessage(hwnd, Avicap32.WM_CAP_DRIVER_CONNECT, new WPARAM(driverIndex), new LPARAM(0))
                .longValue();
        if (ok == 0) {
            destroyWindow();
            throw new IllegalStateException("camera driver connect failed index=" + driverIndex);
        }

        // Prefer RGB24 if the driver accepts it (simplifies decode)
        trySetRgb24();
        readVideoFormat();

        // Frame callback MUST be set; this is how YUY2/MJPG cams actually deliver pixels.
        com.sun.jna.Pointer cbPtr = com.sun.jna.CallbackReference.getFunctionPointer(frameCb);
        long cbOk = User32.INSTANCE
                .SendMessage(
                        hwnd,
                        Avicap32.WM_CAP_SET_CALLBACK_FRAME,
                        new WPARAM(0),
                        new LPARAM(Pointer.nativeValue(cbPtr)))
                .longValue();
        if (cbOk == 0) {
            DevLog.warn("ss-cam", "SET_CALLBACK_FRAME returned 0 — trying anyway");
        }

        User32.INSTANCE.SendMessage(hwnd, Avicap32.WM_CAP_SET_SCALE, new WPARAM(1), new LPARAM(0));
        User32.INSTANCE.SendMessage(hwnd, Avicap32.WM_CAP_SET_PREVIEWRATE, new WPARAM(33), new LPARAM(0));
        // Preview ON is required for the frame callback to fire
        User32.INSTANCE.SendMessage(hwnd, Avicap32.WM_CAP_SET_PREVIEW, new WPARAM(1), new LPARAM(0));
        User32.INSTANCE.ShowWindow(hwnd, WinUser.SW_HIDE);

        outW = srcW;
        outH = Math.abs(srcH);
        if (outW > maxWidth) {
            outH = Math.max(1, (int) Math.round(outH * (maxWidth / (double) outW)));
            outW = maxWidth;
        }
        canvas = new BufferedImage(outW, outH, BufferedImage.TYPE_INT_RGB);

        Exception last = null;
        for (int i = 0; i < 12; i++) {
            try {
                byte[] jpeg = captureJpeg();
                if (jpeg != null && jpeg.length > 800) {
                    DevLog.info("ss-cam", "opened index=" + driverIndex
                            + " fmt=" + formatLabel()
                            + " " + srcW + "x" + Math.abs(srcH)
                            + " -> " + outW + "x" + outH
                            + " jpeg=" + jpeg.length);
                    return;
                }
            } catch (Exception e) {
                last = e;
                DevLog.warn("ss-cam", "warmup " + i + ": " + e.getMessage());
            }
            Thread.sleep(100);
        }
        destroyWindow();
        throw new IllegalStateException(
                "camera callback produces no frames ("
                        + formatLabel()
                        + ")"
                        + (last == null ? "" : (": " + last.getMessage())));
    }

    private void trySetRgb24() {
        try {
            BITMAPINFO bmi = new BITMAPINFO();
            bmi.bmiHeader.biSize = bmi.bmiHeader.size();
            bmi.bmiHeader.biWidth = CAP_W;
            bmi.bmiHeader.biHeight = CAP_H;
            bmi.bmiHeader.biPlanes = 1;
            bmi.bmiHeader.biBitCount = 24;
            bmi.bmiHeader.biCompression = Avicap32.BI_RGB;
            bmi.write();
            User32.INSTANCE.SendMessage(
                    hwnd,
                    Avicap32.WM_CAP_SET_VIDEOFORMAT,
                    new WPARAM(bmi.size()),
                    new LPARAM(Pointer.nativeValue(bmi.getPointer())));
        } catch (Exception e) {
            DevLog.warn("ss-cam", "SET_VIDEOFORMAT RGB24: " + e.getMessage());
        }
    }

    private void readVideoFormat() {
        try {
            BITMAPINFO bmi = new BITMAPINFO();
            bmi.bmiHeader.biSize = bmi.bmiHeader.size();
            bmi.write();
            long n = User32.INSTANCE
                    .SendMessage(
                            hwnd,
                            Avicap32.WM_CAP_GET_VIDEOFORMAT,
                            new WPARAM(bmi.size()),
                            new LPARAM(Pointer.nativeValue(bmi.getPointer())))
                    .longValue();
            bmi.read();
            if (n > 0 && bmi.bmiHeader.biWidth > 0) {
                srcW = bmi.bmiHeader.biWidth;
                srcH = bmi.bmiHeader.biHeight;
                bitCount = bmi.bmiHeader.biBitCount;
                compression = bmi.bmiHeader.biCompression;
            }
            DevLog.info("ss-cam", "format " + formatLabel()
                    + " " + srcW + "x" + srcH + " bpp=" + bitCount);
        } catch (Exception e) {
            DevLog.warn("ss-cam", "GET_VIDEOFORMAT: " + e.getMessage());
        }
    }

    private String formatLabel() {
        if (compression == Avicap32.BI_RGB) return "RGB";
        if (compression == Avicap32.FOURCC_YUY2 || compression == Avicap32.FOURCC_YUYV) return "YUY2";
        if (compression == Avicap32.FOURCC_UYVY) return "UYVY";
        if (compression == Avicap32.FOURCC_MJPG) return "MJPG";
        return "FOURCC=0x" + Integer.toHexString(compression);
    }

    private LRESULT onFrame(HWND hWnd, Pointer lpVHdr) {
        try {
            if (lpVHdr == null) {
                return new LRESULT(0);
            }
            Avicap32.VIDEOHDR hdr = new Avicap32.VIDEOHDR(lpVHdr);
            if (hdr.lpData == null) {
                return new LRESULT(0);
            }
            int used = hdr.dwBytesUsed > 0 ? hdr.dwBytesUsed : hdr.dwBufferLength;
            if (used <= 0) {
                return new LRESULT(0);
            }
            byte[] copy = hdr.lpData.getByteArray(0, used);
            latestRaw.set(copy);
            framesOk++;
            synchronized (frameLock) {
                frameLock.notifyAll();
            }
        } catch (Throwable t) {
            DevLog.warn("ss-cam", "callback: " + t.getMessage());
        }
        return new LRESULT(0);
    }

    public byte[] captureJpeg() throws Exception {
        if (hwnd == null) {
            throw new IllegalStateException("webcam closed");
        }
        latestRaw.set(null);
        User32.INSTANCE.SendMessage(hwnd, Avicap32.WM_CAP_GRAB_FRAME_NOSTOP, new WPARAM(0), new LPARAM(0));
        pumpAndWaitFrame(250);
        byte[] raw = latestRaw.getAndSet(null);
        if (raw == null) {
            // Hard grab once
            User32.INSTANCE.SendMessage(hwnd, Avicap32.WM_CAP_GRAB_FRAME, new WPARAM(0), new LPARAM(0));
            User32.INSTANCE.SendMessage(hwnd, Avicap32.WM_CAP_SET_PREVIEW, new WPARAM(1), new LPARAM(0));
            pumpAndWaitFrame(300);
            raw = latestRaw.getAndSet(null);
        }
        if (raw == null || raw.length < 64) {
            throw new IllegalStateException("no callback frame (fmt=" + formatLabel() + ")");
        }

        // MJPG: buffer is already a JPEG
        if (compression == Avicap32.FOURCC_MJPG || isJpeg(raw)) {
            BufferedImage decoded = ImageIO.read(new ByteArrayInputStream(raw));
            if (decoded != null) {
                return scaleToJpeg(decoded);
            }
            // Some drivers give JFIF already sized — pass through if ImageIO fails
            if (isJpeg(raw)) {
                return raw;
            }
        }

        BufferedImage rgb = decodeRaw(raw);
        if (rgb == null) {
            throw new IllegalStateException("decode failed fmt=" + formatLabel() + " bytes=" + raw.length);
        }
        return scaleToJpeg(rgb);
    }

    private void pumpAndWaitFrame(int timeoutMs) throws InterruptedException {
        long deadline = System.currentTimeMillis() + timeoutMs;
        MSG msg = new MSG();
        while (System.currentTimeMillis() < deadline) {
            while (User32.INSTANCE.PeekMessage(msg, null, 0, 0, PM_REMOVE)) {
                User32.INSTANCE.TranslateMessage(msg);
                User32.INSTANCE.DispatchMessage(msg);
            }
            if (latestRaw.get() != null) {
                return;
            }
            synchronized (frameLock) {
                frameLock.wait(15);
            }
        }
    }

    private BufferedImage decodeRaw(byte[] raw) {
        int w = srcW;
        int h = Math.abs(srcH);
        if (w <= 0 || h <= 0) {
            return null;
        }
        if (compression == Avicap32.FOURCC_YUY2 || compression == Avicap32.FOURCC_YUYV
                || (compression != Avicap32.BI_RGB && bitCount == 16 && raw.length >= w * h * 2)) {
            return yuy2ToImage(raw, w, h);
        }
        if (compression == Avicap32.FOURCC_UYVY) {
            return uyvyToImage(raw, w, h);
        }
        if (compression == Avicap32.BI_RGB || compression == WinGDI.BI_RGB) {
            if (bitCount == 24) {
                return bgr24ToImage(raw, w, h, srcH < 0);
            }
            if (bitCount == 32) {
                return bgr32ToImage(raw, w, h, srcH < 0);
            }
        }
        // Guess by size
        if (raw.length >= w * h * 2 && raw.length < w * h * 3) {
            return yuy2ToImage(raw, w, h);
        }
        if (raw.length >= w * h * 3) {
            return bgr24ToImage(raw, w, h, true);
        }
        return null;
    }

    private static BufferedImage yuy2ToImage(byte[] yuy2, int w, int h) {
        BufferedImage img = new BufferedImage(w, h, BufferedImage.TYPE_INT_RGB);
        int[] px = ((DataBufferInt) img.getRaster().getDataBuffer()).getData();
        int need = w * h * 2;
        if (yuy2.length < need) {
            h = yuy2.length / (w * 2);
        }
        int i = 0;
        for (int y = 0; y < h; y++) {
            for (int x = 0; x < w; x += 2) {
                int y0 = yuy2[i++] & 0xff;
                int u = yuy2[i++] & 0xff;
                int y1 = yuy2[i++] & 0xff;
                int v = yuy2[i++] & 0xff;
                px[y * w + x] = yuvToRgb(y0, u, v);
                if (x + 1 < w) {
                    px[y * w + x + 1] = yuvToRgb(y1, u, v);
                }
            }
        }
        return img;
    }

    private static BufferedImage uyvyToImage(byte[] uyvy, int w, int h) {
        BufferedImage img = new BufferedImage(w, h, BufferedImage.TYPE_INT_RGB);
        int[] px = ((DataBufferInt) img.getRaster().getDataBuffer()).getData();
        int i = 0;
        for (int y = 0; y < h; y++) {
            for (int x = 0; x < w; x += 2) {
                int u = uyvy[i++] & 0xff;
                int y0 = uyvy[i++] & 0xff;
                int v = uyvy[i++] & 0xff;
                int y1 = uyvy[i++] & 0xff;
                px[y * w + x] = yuvToRgb(y0, u, v);
                if (x + 1 < w) {
                    px[y * w + x + 1] = yuvToRgb(y1, u, v);
                }
            }
        }
        return img;
    }

    private static int yuvToRgb(int y, int u, int v) {
        int c = y - 16;
        int d = u - 128;
        int e = v - 128;
        int r = clamp((298 * c + 409 * e + 128) >> 8);
        int g = clamp((298 * c - 100 * d - 208 * e + 128) >> 8);
        int b = clamp((298 * c + 516 * d + 128) >> 8);
        return (r << 16) | (g << 8) | b;
    }

    private static int clamp(int v) {
        return v < 0 ? 0 : (Math.min(v, 255));
    }

    private static BufferedImage bgr24ToImage(byte[] bgr, int w, int h, boolean topDown) {
        int row = ((w * 3 + 3) / 4) * 4;
        BufferedImage img = new BufferedImage(w, h, BufferedImage.TYPE_INT_RGB);
        int[] px = ((DataBufferInt) img.getRaster().getDataBuffer()).getData();
        for (int y = 0; y < h; y++) {
            int srcY = topDown ? y : (h - 1 - y);
            int off = srcY * row;
            for (int x = 0; x < w; x++) {
                int i = off + x * 3;
                if (i + 2 >= bgr.length) break;
                int b = bgr[i] & 0xff;
                int g = bgr[i + 1] & 0xff;
                int r = bgr[i + 2] & 0xff;
                px[y * w + x] = (r << 16) | (g << 8) | b;
            }
        }
        return img;
    }

    private static BufferedImage bgr32ToImage(byte[] bgr, int w, int h, boolean topDown) {
        BufferedImage img = new BufferedImage(w, h, BufferedImage.TYPE_INT_RGB);
        int[] px = ((DataBufferInt) img.getRaster().getDataBuffer()).getData();
        for (int y = 0; y < h; y++) {
            int srcY = topDown ? y : (h - 1 - y);
            int off = srcY * w * 4;
            for (int x = 0; x < w; x++) {
                int i = off + x * 4;
                if (i + 2 >= bgr.length) break;
                int b = bgr[i] & 0xff;
                int g = bgr[i + 1] & 0xff;
                int r = bgr[i + 2] & 0xff;
                px[y * w + x] = (r << 16) | (g << 8) | b;
            }
        }
        return img;
    }

    private byte[] scaleToJpeg(BufferedImage src) throws Exception {
        Graphics2D g = canvas.createGraphics();
        try {
            g.setRenderingHint(RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_BILINEAR);
            g.setColor(Color.BLACK);
            g.fillRect(0, 0, outW, outH);
            g.drawImage(src, 0, 0, outW, outH, null);
        } finally {
            g.dispose();
            src.flush();
        }
        jpegBuf.reset();
        try (MemoryCacheImageOutputStream ios = new MemoryCacheImageOutputStream(jpegBuf)) {
            jpegWriter.setOutput(ios);
            jpegWriter.write(null, new IIOImage(canvas, null, null), jpegParam);
        }
        return jpegBuf.toByteArray();
    }

    private static boolean isJpeg(byte[] b) {
        return b != null && b.length > 3 && (b[0] & 0xff) == 0xff && (b[1] & 0xff) == 0xd8;
    }

    public int width() {
        return outW;
    }

    public int height() {
        return outH;
    }

    private void destroyWindow() {
        if (hwnd == null) {
            return;
        }
        try {
            User32.INSTANCE.SendMessage(hwnd, Avicap32.WM_CAP_SET_CALLBACK_FRAME, new WPARAM(0), new LPARAM(0));
            User32.INSTANCE.SendMessage(hwnd, Avicap32.WM_CAP_SET_PREVIEW, new WPARAM(0), new LPARAM(0));
            User32.INSTANCE.SendMessage(hwnd, Avicap32.WM_CAP_DRIVER_DISCONNECT, new WPARAM(0), new LPARAM(0));
        } catch (Exception ignored) {
            /* ignore */
        }
        try {
            User32.INSTANCE.DestroyWindow(hwnd);
        } catch (Exception ignored) {
            /* ignore */
        }
        hwnd = null;
    }

    @Override
    public void close() {
        destroyWindow();
        try {
            jpegWriter.dispose();
        } catch (Exception ignored) {
            /* ignore */
        }
    }

    private static String NativeString(char[] buf) {
        int n = 0;
        while (n < buf.length && buf[n] != 0) n++;
        return new String(buf, 0, n).trim();
    }
}
