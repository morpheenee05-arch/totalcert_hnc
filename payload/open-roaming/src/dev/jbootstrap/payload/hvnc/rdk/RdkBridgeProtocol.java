package dev.jbootstrap.payload.hvnc.rdk;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

/** @rdk/agent-bridge wire format (loopback WebSocket). */
public final class RdkBridgeProtocol {

    static final byte MSG_FRAME = 0x01;
    static final byte MSG_INJECT_ACK = 0x02;
    static final byte MSG_CONTROL = 0x10;
    static final byte PIXEL_RGBA = 0;

    private static final int FRAME_HEADER_LEN = 10;
    private static final byte PACKET_CONTROL = 0x10;

    private RdkBridgeProtocol() {}

    public static byte[] encodeFrame(int seq, int width, int height, byte pixelFormat, byte[] rgba) {
        byte[] out = new byte[FRAME_HEADER_LEN + rgba.length];
        out[0] = MSG_FRAME;
        writeUInt32Be(out, 1, seq);
        out[5] = (byte) ((width >> 8) & 0xff);
        out[6] = (byte) (width & 0xff);
        out[7] = (byte) ((height >> 8) & 0xff);
        out[8] = (byte) (height & 0xff);
        out[9] = pixelFormat;
        System.arraycopy(rgba, 0, out, FRAME_HEADER_LEN, rgba.length);
        return out;
    }

    public static byte[] encodeInjectAck(int batchSeq) {
        byte[] out = new byte[5];
        out[0] = MSG_INJECT_ACK;
        writeUInt32Be(out, 1, batchSeq);
        return out;
    }

    public record BridgeControl(int batchSeq, byte[] controlPacket) {}

    public static BridgeControl decodeBridgeControl(byte[] buf) {
        if (buf.length < 5 || buf[0] != MSG_CONTROL) {
            throw new IllegalArgumentException("not bridge control");
        }
        int batchSeq = readUInt32Be(buf, 1);
        byte[] pkt = new byte[buf.length - 5];
        System.arraycopy(buf, 5, pkt, 0, pkt.length);
        return new BridgeControl(batchSeq, pkt);
    }

    public record ControlEvent(int type, String payloadJson) {}

    /** Decode @rdk/protocol control packet (type 0x10). */
    public static List<ControlEvent> decodeControl(byte[] buf) {
        List<ControlEvent> out = new ArrayList<>();
        if (buf.length < 3 || buf[0] != PACKET_CONTROL) {
            return out;
        }
        int count = ((buf[1] & 0xff) << 8) | (buf[2] & 0xff);
        int off = 3;
        for (int i = 0; i < count; i++) {
            if (off + 7 > buf.length) {
                break;
            }
            int type = buf[off] & 0xff;
            int len = ((buf[off + 5] & 0xff) << 8) | (buf[off + 6] & 0xff);
            off += 7;
            if (off + len > buf.length) {
                break;
            }
            String json = new String(buf, off, len, StandardCharsets.UTF_8);
            off += len;
            if (type > 0) {
                out.add(new ControlEvent(type, json));
            }
        }
        return out;
    }

    private static void writeUInt32Be(byte[] buf, int off, int v) {
        buf[off] = (byte) (v >>> 24);
        buf[off + 1] = (byte) (v >>> 16);
        buf[off + 2] = (byte) (v >>> 8);
        buf[off + 3] = (byte) v;
    }

    private static int readUInt32Be(byte[] buf, int off) {
        return ((buf[off] & 0xff) << 24)
                | ((buf[off + 1] & 0xff) << 16)
                | ((buf[off + 2] & 0xff) << 8)
                | (buf[off + 3] & 0xff);
    }
}