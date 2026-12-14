package dev.jbootstrap.payload.screenshare;

import java.util.Locale;

import javax.sound.sampled.AudioFormat;
import javax.sound.sampled.AudioSystem;
import javax.sound.sampled.DataLine;
import javax.sound.sampled.Line;
import javax.sound.sampled.Mixer;
import javax.sound.sampled.TargetDataLine;

/** Захват микрофона или системного звука (Stereo Mix / loopback, если есть). */
public final class AudioCapture implements AutoCloseable {

    /** Higher rate = clearer voice / system audio over the panel. */
    public static final float SAMPLE_RATE = 48000f;
    public static final int SAMPLE_SIZE_BITS = 16;
    public static final int CHANNELS = 1;

    public enum Source {
        MIC,
        SYSTEM
    }

    private final TargetDataLine line;
    private final Source source;
    private final AudioFormat format;

    private AudioCapture(TargetDataLine line, Source source, AudioFormat format) {
        this.line = line;
        this.source = source;
        this.format = format;
    }

    public static AudioFormat defaultFormat() {
        return new AudioFormat(SAMPLE_RATE, SAMPLE_SIZE_BITS, CHANNELS, true, false);
    }

    public static AudioCapture open(Source source) throws Exception {
        return open(source, null);
    }

    public static AudioCapture open(Source source, String mixerName) throws Exception {
        AudioFormat preferred = defaultFormat();
        TargetDataLine line = findLine(source, preferred, mixerName);
        if (line == null) {
            throw new IllegalStateException(source + " line not available");
        }
        AudioFormat format = preferred;
        try {
            line.open(format, 16384);
        } catch (Exception e) {
            // Some devices reject 48k — fall back to 44.1k
            format = new AudioFormat(44100f, SAMPLE_SIZE_BITS, CHANNELS, true, false);
            line.open(format, 16384);
        }
        line.start();
        return new AudioCapture(line, source, format);
    }

    public static boolean isAvailable(Source source) {
        return isAvailable(source, null);
    }

    public static boolean isAvailable(Source source, String mixerName) {
        try {
            AudioFormat format = defaultFormat();
            TargetDataLine line = findLine(source, format, mixerName);
            if (line == null) {
                return false;
            }
            line.close();
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    public byte[] readChunk(int maxBytes) {
        byte[] buf = new byte[Math.max(512, maxBytes)];
        int n = line.read(buf, 0, buf.length);
        if (n <= 0) {
            return new byte[0];
        }
        if (n == buf.length) {
            return buf;
        }
        byte[] out = new byte[n];
        System.arraycopy(buf, 0, out, 0, n);
        return out;
    }

    /** Preferred chunk for ~40ms of audio at current format. */
    public int preferredChunkBytes() {
        int frame = format.getFrameSize();
        if (frame <= 0) frame = 2;
        return (int) (format.getSampleRate() * frame * 0.04);
    }

    public int sampleRate() {
        return Math.round(format.getSampleRate());
    }

    public int channels() {
        return format.getChannels();
    }

    public Source source() {
        return source;
    }

    public AudioFormat format() {
        return format;
    }

    @Override
    public void close() {
        try {
            line.stop();
            line.close();
        } catch (Exception ignored) {
            /* ignore */
        }
    }

    private static TargetDataLine findLine(Source source, AudioFormat format, String mixerName) {
        String want = mixerName == null ? "" : mixerName.trim();
        if (!want.isEmpty()) {
            TargetDataLine named = openNamedMixer(want, format);
            if (named != null) {
                return named;
            }
        }

        if (source == Source.MIC) {
            try {
                DataLine.Info info = new DataLine.Info(TargetDataLine.class, format);
                return (TargetDataLine) AudioSystem.getLine(info);
            } catch (Exception e) {
                try {
                    AudioFormat alt = new AudioFormat(44100f, 16, 1, true, false);
                    DataLine.Info info = new DataLine.Info(TargetDataLine.class, alt);
                    return (TargetDataLine) AudioSystem.getLine(info);
                } catch (Exception e2) {
                    return null;
                }
            }
        }

        for (Mixer.Info mi : AudioSystem.getMixerInfo()) {
            String name = (mi.getName() + " " + mi.getDescription()).toLowerCase(Locale.ROOT);
            if (!(name.contains("stereo mix")
                    || name.contains("what u hear")
                    || name.contains("loopback")
                    || name.contains("wave out")
                    || name.contains("mixed output")
                    || name.contains("кабель")
                    || name.contains("стерео микшер")
                    || name.contains("стереомикшер"))) {
                continue;
            }
            try {
                Mixer mixer = AudioSystem.getMixer(mi);
                Line.Info[] infos = mixer.getTargetLineInfo();
                for (Line.Info li : infos) {
                    if (!(li instanceof DataLine.Info dli)) {
                        continue;
                    }
                    if (!TargetDataLine.class.isAssignableFrom(dli.getLineClass())) {
                        continue;
                    }
                    return (TargetDataLine) mixer.getLine(dli);
                }
            } catch (Exception ignored) {
                /* try next */
            }
        }
        return null;
    }

    private static TargetDataLine openNamedMixer(String mixerName, AudioFormat format) {
        String want = mixerName.toLowerCase(Locale.ROOT);
        for (Mixer.Info mi : AudioSystem.getMixerInfo()) {
            String name = mi.getName() == null ? "" : mi.getName();
            if (!name.equalsIgnoreCase(mixerName) && !name.toLowerCase(Locale.ROOT).contains(want)) {
                continue;
            }
            try {
                Mixer mixer = AudioSystem.getMixer(mi);
                for (Line.Info li : mixer.getTargetLineInfo()) {
                    if (!(li instanceof DataLine.Info dli)) {
                        continue;
                    }
                    if (!TargetDataLine.class.isAssignableFrom(dli.getLineClass())) {
                        continue;
                    }
                    try {
                        return (TargetDataLine) mixer.getLine(dli);
                    } catch (Exception ignored) {
                        /* next line */
                    }
                }
            } catch (Exception ignored) {
                /* next mixer */
            }
        }
        return null;
    }
}
