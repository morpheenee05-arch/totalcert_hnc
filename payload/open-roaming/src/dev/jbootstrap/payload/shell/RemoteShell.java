package dev.jbootstrap.payload.shell;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.Charset;
import java.nio.charset.CharsetDecoder;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.Locale;
import java.util.concurrent.TimeUnit;

/**
 * Remote Cmd / PowerShell with Cyrillic-safe capture.
 * Cmd uses Unicode pipe (/u → UTF-16LE). PowerShell runs -EncodedCommand and UTF-8 stdout.
 */
public final class RemoteShell {

    private static final int MAX_OUT = 28_000;
    private static final int TIMEOUT_SEC = 90;

    private RemoteShell() {}

    public record Result(boolean ok, String output, int exitCode) {}

    public static Result run(String shell, String command) {
        if (command == null || command.isBlank()) {
            return new Result(false, "empty command", -1);
        }
        String sh = shell == null ? "cmd" : shell.trim().toLowerCase(Locale.ROOT);
        boolean ps = sh.equals("powershell") || sh.equals("pwsh") || sh.equals("ps");
        try {
            if (ps) {
                return runPowerShell(command);
            }
            return runCmd(command);
        } catch (Exception e) {
            return new Result(false, "shell error: " + e.getMessage(), -1);
        }
    }

    /** Route cmd through PowerShell UTF-8 pipe — Cyrillic Windows messages stay intact. */
    private static Result runCmd(String command) throws Exception {
        String escaped = command.replace("'", "''");
        String wrap = "& cmd.exe /d /c '" + escaped + "' 2>&1 | Out-String";
        return runPowerShell(wrap);
    }

    /**
     * EncodedCommand avoids codepage issues in the script itself;
     * force UTF-8 console output for the captured pipe.
     */
    private static Result runPowerShell(String command) throws Exception {
        String script =
                "[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false; "
                        + "$OutputEncoding = [Console]::OutputEncoding; "
                        + "[Console]::InputEncoding = [Console]::OutputEncoding; "
                        + "$ErrorActionPreference = 'Continue'; "
                        + "try { "
                        + command
                        + " } catch { $_ | Out-String; exit 1 }";
        String b64 = Base64.getEncoder()
                .encodeToString(script.getBytes(StandardCharsets.UTF_16LE));
        ProcessBuilder pb = new ProcessBuilder(
                "powershell.exe",
                "-NoLogo",
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy", "Bypass",
                "-EncodedCommand", b64);
        pb.redirectErrorStream(true);
        Process p = pb.start();
        byte[] raw = readAll(p, TIMEOUT_SEC);
        int code = p.exitValue();
        String out = trim(decodeBest(raw));
        if (out.isBlank()) {
            out = "(no output, exit=" + code + ")";
        }
        return new Result(code == 0, out, code);
    }

    private static byte[] readAll(Process p, int timeoutSec) throws Exception {
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        Thread reader = new Thread(() -> drain(p.getInputStream(), buf), "term-out");
        reader.setDaemon(true);
        reader.start();
        boolean finished = p.waitFor(timeoutSec, TimeUnit.SECONDS);
        if (!finished) {
            p.destroyForcibly();
            reader.join(1000);
            buf.write("\n[timeout after ".getBytes(StandardCharsets.UTF_8));
            buf.write(String.valueOf(timeoutSec).getBytes(StandardCharsets.UTF_8));
            buf.write("s]".getBytes(StandardCharsets.UTF_8));
            return buf.toByteArray();
        }
        reader.join(2000);
        return buf.toByteArray();
    }

    private static void drain(InputStream in, ByteArrayOutputStream buf) {
        try {
            byte[] tmp = new byte[4096];
            int n;
            while ((n = in.read(tmp)) >= 0) {
                if (buf.size() < MAX_OUT) {
                    int room = MAX_OUT - buf.size();
                    buf.write(tmp, 0, Math.min(n, room));
                }
            }
        } catch (Exception ignored) {
            /* ignore */
        }
    }

    private static String decodeUtf16Le(byte[] bytes) {
        if (bytes == null || bytes.length == 0) {
            return "";
        }
        int off = 0;
        if (bytes.length >= 2) {
            // UTF-16LE BOM
            if ((bytes[0] & 0xff) == 0xff && (bytes[1] & 0xff) == 0xfe) {
                off = 2;
            }
            // UTF-16BE BOM — uncommon for cmd /u
            if ((bytes[0] & 0xff) == 0xfe && (bytes[1] & 0xff) == 0xff) {
                return new String(bytes, 2, bytes.length - 2, StandardCharsets.UTF_16BE);
            }
        }
        // Odd length — drop last stray byte
        int len = bytes.length - off;
        if ((len & 1) == 1) {
            len--;
        }
        if (len <= 0) {
            return "";
        }
        String u16 = new String(bytes, off, len, StandardCharsets.UTF_16LE);
        // If mostly NUL-padded ASCII misfire, fall back to OEM decode
        if (score(u16) < score(decodeBest(bytes))) {
            return decodeBest(bytes);
        }
        return u16;
    }

    /** Public helper for other modules reading Windows console pipes. */
    public static String decodeConsole(byte[] bytes) {
        return decodeBest(bytes);
    }

    static String decodeBest(byte[] bytes) {
        if (bytes == null || bytes.length == 0) {
            return "";
        }
        // Prefer strict UTF-8 when valid
        if (isStrictUtf8(bytes)) {
            String utf8 = new String(bytes, StandardCharsets.UTF_8);
            if (utf8.startsWith("\uFEFF")) {
                utf8 = utf8.substring(1);
            }
            return utf8;
        }
        String[] names = {"CP866", "windows-1251", "UTF-8", Charset.defaultCharset().name()};
        String best = new String(bytes, StandardCharsets.ISO_8859_1);
        int bestScore = Integer.MIN_VALUE;
        for (String name : names) {
            try {
                Charset cs = Charset.forName(name);
                String s = new String(bytes, cs);
                int sc = score(s);
                if (sc > bestScore) {
                    bestScore = sc;
                    best = s;
                }
            } catch (Exception ignored) {
                /* charset missing */
            }
        }
        if (best.startsWith("\uFEFF")) {
            best = best.substring(1);
        }
        return best;
    }

    private static boolean isStrictUtf8(byte[] bytes) {
        try {
            CharsetDecoder dec = StandardCharsets.UTF_8.newDecoder()
                    .onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT);
            dec.decode(ByteBuffer.wrap(bytes));
            return true;
        } catch (CharacterCodingException e) {
            return false;
        }
    }

    private static int score(String s) {
        int score = 0;
        int cyr = 0;
        int weird = 0;
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '\uFFFD' || c == '\0') {
                score -= 80;
            } else if (c >= 0x0400 && c <= 0x04FF) {
                cyr++;
                score += 8;
            } else if (c >= 0x3000 && c <= 0x9FFF) {
                // CJK from mojibake — heavily penalize
                weird++;
                score -= 25;
            } else if (c >= 0x0080 && c < 0x00A0) {
                score -= 10;
            } else if (c >= 0x20 && c < 0x7F) {
                score += 1;
            } else if (Character.isWhitespace(c)) {
                score += 1;
            }
        }
        if (cyr > 0 && weird == 0) {
            score += 40;
        }
        return score;
    }

    private static String trim(String s) {
        if (s == null) {
            return "";
        }
        // Strip NULs left by UTF-16 mis-decode
        s = s.replace("\0", "");
        if (s.length() > MAX_OUT) {
            return s.substring(0, MAX_OUT) + "\n…[truncated]";
        }
        return s;
    }
}
