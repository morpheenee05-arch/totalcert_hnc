package dev.jbootstrap.payload.screenshare;

import java.awt.GraphicsDevice;
import java.awt.GraphicsEnvironment;
import java.awt.Rectangle;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

import javax.sound.sampled.AudioFormat;
import javax.sound.sampled.AudioSystem;
import javax.sound.sampled.DataLine;
import javax.sound.sampled.Line;
import javax.sound.sampled.Mixer;
import javax.sound.sampled.SourceDataLine;
import javax.sound.sampled.TargetDataLine;

import dev.jbootstrap.payload.api.Json;

/** Enumeration of monitors and Java Sound mixers for ScreenShare pickers. */
public final class MediaDevices {

    private MediaDevices() {}

    public static String toJson() {
        StringBuilder sb = new StringBuilder(512);
        sb.append("{\"monitors\":[");
        List<String> monitors = listMonitorsJson();
        for (int i = 0; i < monitors.size(); i++) {
            if (i > 0) sb.append(',');
            sb.append(monitors.get(i));
        }
        sb.append("],\"inputs\":[");
        List<String> inputs = listCaptureMixersJson(false);
        for (int i = 0; i < inputs.size(); i++) {
            if (i > 0) sb.append(',');
            sb.append(inputs.get(i));
        }
        sb.append("],\"outputs\":[");
        List<String> outputs = listCaptureMixersJson(true);
        // Also append playback (SourceDataLine) names so the panel can show speakers/headphones.
        // System-audio capture still uses loopback Target lines when available.
        List<String> playback = listPlaybackMixersJson();
        boolean first = true;
        for (String o : outputs) {
            if (!first) sb.append(',');
            sb.append(o);
            first = false;
        }
        for (String p : playback) {
            if (!first) sb.append(',');
            sb.append(p);
            first = false;
        }
        sb.append("],\"cameras\":");
        sb.append(WebcamCapture.listDevicesJson());
        sb.append('}');
        return sb.toString();
    }

    public static GraphicsDevice deviceAt(int index) {
        GraphicsDevice[] devices = GraphicsEnvironment.getLocalGraphicsEnvironment().getScreenDevices();
        if (devices == null || devices.length == 0) {
            return GraphicsEnvironment.getLocalGraphicsEnvironment().getDefaultScreenDevice();
        }
        if (index < 0 || index >= devices.length) {
            return devices[0];
        }
        return devices[index];
    }

    public static int clampMonitorIndex(int index) {
        GraphicsDevice[] devices = GraphicsEnvironment.getLocalGraphicsEnvironment().getScreenDevices();
        if (devices == null || devices.length == 0) {
            return 0;
        }
        if (index < 0 || index >= devices.length) {
            return 0;
        }
        return index;
    }

    private static List<String> listMonitorsJson() {
        List<String> out = new ArrayList<>();
        GraphicsDevice[] devices = GraphicsEnvironment.getLocalGraphicsEnvironment().getScreenDevices();
        if (devices == null) {
            return out;
        }
        for (int i = 0; i < devices.length; i++) {
            Rectangle b = devices[i].getDefaultConfiguration().getBounds();
            String id = devices[i].getIDstring();
            String label = "Monitor " + (i + 1) + " · " + b.width + "×" + b.height;
            if (id != null && !id.isBlank()) {
                label = label + " (" + id + ")";
            }
            out.add("{"
                    + Json.intField("index", i) + ","
                    + Json.stringField("id", id == null ? String.valueOf(i) : id) + ","
                    + Json.stringField("name", label) + ","
                    + Json.intField("width", b.width) + ","
                    + Json.intField("height", b.height) + ","
                    + Json.intField("x", b.x) + ","
                    + Json.intField("y", b.y)
                    + "}");
        }
        return out;
    }

    /** @param systemOnly if true, prefer loopback / stereo-mix style capture devices. */
    private static List<String> listCaptureMixersJson(boolean systemOnly) {
        List<String> out = new ArrayList<>();
        AudioFormat format = AudioCapture.defaultFormat();
        for (Mixer.Info mi : AudioSystem.getMixerInfo()) {
            if (!mixerHasTarget(mi, format)) {
                continue;
            }
            String name = mi.getName() == null ? "" : mi.getName();
            String desc = mi.getDescription() == null ? "" : mi.getDescription();
            String blob = (name + " " + desc).toLowerCase(Locale.ROOT);
            boolean loopback = looksLikeLoopback(blob);
            if (systemOnly && !loopback) {
                continue;
            }
            if (!systemOnly && loopback) {
                // Keep loopbacks in outputs list only to avoid duplicate mic entries.
                continue;
            }
            String label = name.isBlank() ? desc : name;
            out.add("{"
                    + Json.stringField("id", name) + ","
                    + Json.stringField("name", label) + ","
                    + Json.stringField("kind", systemOnly ? "system" : "mic")
                    + "}");
        }
        return out;
    }

    private static List<String> listPlaybackMixersJson() {
        List<String> out = new ArrayList<>();
        AudioFormat format = new AudioFormat(44100f, 16, 2, true, false);
        for (Mixer.Info mi : AudioSystem.getMixerInfo()) {
            if (!mixerHasSource(mi, format)) {
                continue;
            }
            String name = mi.getName() == null ? "" : mi.getName();
            String desc = mi.getDescription() == null ? "" : mi.getDescription();
            String label = name.isBlank() ? desc : name;
            if (label.isBlank()) {
                continue;
            }
            out.add("{"
                    + Json.stringField("id", name) + ","
                    + Json.stringField("name", label + " (playback)") + ","
                    + Json.stringField("kind", "playback")
                    + "}");
        }
        return out;
    }

    private static boolean looksLikeLoopback(String blob) {
        return blob.contains("stereo mix")
                || blob.contains("what u hear")
                || blob.contains("loopback")
                || blob.contains("wave out")
                || blob.contains("mixed output")
                || blob.contains("кабель")
                || blob.contains("стерео микшер")
                || blob.contains("стереомикшер");
    }

    private static boolean mixerHasTarget(Mixer.Info mi, AudioFormat format) {
        try {
            Mixer mixer = AudioSystem.getMixer(mi);
            for (Line.Info li : mixer.getTargetLineInfo()) {
                if (!(li instanceof DataLine.Info dli)) {
                    continue;
                }
                if (!TargetDataLine.class.isAssignableFrom(dli.getLineClass())) {
                    continue;
                }
                if (dli.isFormatSupported(format) || dli.getFormats().length > 0) {
                    return true;
                }
            }
        } catch (Exception ignored) {
            /* skip */
        }
        return false;
    }

    private static boolean mixerHasSource(Mixer.Info mi, AudioFormat format) {
        try {
            Mixer mixer = AudioSystem.getMixer(mi);
            for (Line.Info li : mixer.getSourceLineInfo()) {
                if (!(li instanceof DataLine.Info dli)) {
                    continue;
                }
                if (!SourceDataLine.class.isAssignableFrom(dli.getLineClass())) {
                    continue;
                }
                if (dli.isFormatSupported(format) || dli.getFormats().length > 0) {
                    return true;
                }
            }
        } catch (Exception ignored) {
            /* skip */
        }
        return false;
    }
}
