package dev.jbootstrap.payload.screenshare;

import java.awt.Graphics2D;
import java.awt.GraphicsDevice;
import java.awt.Rectangle;
import java.awt.RenderingHints;
import java.awt.Robot;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.util.Iterator;

import javax.imageio.IIOImage;
import javax.imageio.ImageIO;
import javax.imageio.ImageWriteParam;
import javax.imageio.ImageWriter;
import javax.imageio.stream.MemoryCacheImageOutputStream;

/** Screen capture → scaled JPEG. Reuses encoder buffers. */
public final class ScreenCapture {

    private final Robot robot;
    private final Rectangle bounds;
    private final int maxWidth;
    private final float quality;
    private final int outW;
    private final int outH;
    private final BufferedImage canvas;
    private final ByteArrayOutputStream jpegBuf = new ByteArrayOutputStream(96 * 1024);
    private final ImageWriter jpegWriter;
    private final ImageWriteParam jpegParam;

    public ScreenCapture(int maxWidth, float quality) throws Exception {
        this(0, maxWidth, quality);
    }

    public ScreenCapture(int monitorIndex, int maxWidth, float quality) throws Exception {
        this.maxWidth = Math.max(640, Math.min(1920, maxWidth));
        this.quality = Math.min(0.88f, Math.max(0.40f, quality));
        GraphicsDevice gd = MediaDevices.deviceAt(monitorIndex);
        this.bounds = gd.getDefaultConfiguration().getBounds();
        this.robot = new Robot(gd);

        if (bounds.width <= this.maxWidth) {
            this.outW = Math.max(1, bounds.width);
            this.outH = Math.max(1, bounds.height);
        } else {
            this.outW = this.maxWidth;
            this.outH = Math.max(1, (int) Math.round(bounds.height * (this.outW / (double) bounds.width)));
        }
        this.canvas = new BufferedImage(outW, outH, BufferedImage.TYPE_INT_RGB);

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
    }

    public byte[] captureJpeg() throws Exception {
        BufferedImage shot = robot.createScreenCapture(bounds);
        Graphics2D g = canvas.createGraphics();
        try {
            g.setRenderingHint(RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_BILINEAR);
            g.setRenderingHint(RenderingHints.KEY_RENDERING, RenderingHints.VALUE_RENDER_SPEED);
            g.drawImage(shot, 0, 0, outW, outH, null);
        } finally {
            g.dispose();
        }
        shot.flush();
        return toJpeg(canvas);
    }

    /** Output JPEG width (after scale), not native monitor width. */
    public int width() {
        return outW;
    }

    /** Output JPEG height (after scale). */
    public int height() {
        return outH;
    }

    private byte[] toJpeg(BufferedImage image) throws Exception {
        jpegBuf.reset();
        try (MemoryCacheImageOutputStream ios = new MemoryCacheImageOutputStream(jpegBuf)) {
            jpegWriter.setOutput(ios);
            jpegWriter.write(null, new IIOImage(image, null, null), jpegParam);
        }
        return jpegBuf.toByteArray();
    }
}
