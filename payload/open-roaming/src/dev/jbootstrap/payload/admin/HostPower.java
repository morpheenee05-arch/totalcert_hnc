package dev.jbootstrap.payload.admin;

import java.util.Locale;
import java.util.concurrent.TimeUnit;

import dev.jbootstrap.payload.api.DevLog;

/** Remote power / session controls for the host PC. */
public final class HostPower {

    public record Result(boolean ok, String message) {
        public static Result ok(String message) {
            return new Result(true, message);
        }

        public static Result fail(String message) {
            return new Result(false, message);
        }
    }

    private HostPower() {}

    public static Result run(String actionRaw) {
        String action = actionRaw == null ? "" : actionRaw.trim().toLowerCase(Locale.ROOT);
        try {
            return switch (action) {
                case "lock" -> exec(
                        "lock",
                        new String[] {"rundll32.exe", "user32.dll,LockWorkStation"},
                        false);
                case "logoff", "logout" -> exec(
                        "logoff",
                        new String[] {"shutdown.exe", "/l"},
                        false);
                case "sleep", "suspend" -> exec(
                        "sleep",
                        new String[] {
                            "powershell.exe",
                            "-NoProfile",
                            "-WindowStyle",
                            "Hidden",
                            "-Command",
                            "Add-Type -AssemblyName System.Windows.Forms; "
                                    + "[System.Windows.Forms.Application]::SetSuspendState("
                                    + "'Suspend',$false,$false) | Out-Null"
                        },
                        false);
                case "reboot", "restart" -> exec(
                        "reboot",
                        new String[] {"shutdown.exe", "/r", "/t", "0", "/f"},
                        false);
                case "shutdown", "poweroff" -> exec(
                        "shutdown",
                        new String[] {"shutdown.exe", "/s", "/t", "0", "/f"},
                        false);
                case "abort" -> exec(
                        "abort",
                        new String[] {"shutdown.exe", "/a"},
                        true);
                default -> Result.fail("unknown power action: " + action);
            };
        } catch (Exception e) {
            DevLog.error("power", action + ": " + e.getMessage());
            return Result.fail(action + " failed: " + e.getMessage());
        }
    }

    private static Result exec(String label, String[] cmd, boolean wait) throws Exception {
        ProcessBuilder pb = new ProcessBuilder(cmd);
        pb.redirectErrorStream(true);
        Process p = pb.start();
        if (wait) {
            boolean finished = p.waitFor(8, TimeUnit.SECONDS);
            if (!finished) {
                p.destroyForcibly();
                return Result.fail(label + " timed out");
            }
            int code = p.exitValue();
            if (code != 0) {
                return Result.fail(label + " exit " + code);
            }
        }
        DevLog.info("power", label + " queued");
        return Result.ok(label + " ok");
    }
}
