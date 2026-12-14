package dev.jbootstrap.payload.browser;

import java.nio.charset.StandardCharsets;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Shared Chromium profile path helpers (any browser User Data). */
final class ChromePaths {

    private static final Pattern INFO_CACHE_KEY =
            Pattern.compile("\"((?:Default|Profile \\d+|Guest Profile))\"\\s*:");

    private ChromePaths() {}

    /** @deprecated use {@link BrowserCatalog#detectInstalled()} */
    @Deprecated
    record ChromeInstall(Path exe, Path userDataDir, List<String> profiles) {
        String primaryProfile() {
            return profiles.isEmpty() ? "Default" : profiles.get(0);
        }
    }

    /** @deprecated use {@link BrowserCatalog#detectInstalled()} */
    @Deprecated
    static ChromeInstall detect() {
        List<BrowserCatalog.BrowserDef> all = BrowserCatalog.detectInstalled();
        for (BrowserCatalog.BrowserDef b : all) {
            if ("chrome".equals(b.id())) {
                return new ChromeInstall(b.exe(), b.userDataDir(), listProfiles(b.userDataDir()));
            }
        }
        return null;
    }

    static List<String> listProfiles(Path userDataDir) {
        Set<String> ordered = new LinkedHashSet<>();
        Path localState = userDataDir.resolve("Local State");
        if (Files.isRegularFile(localState)) {
            try {
                String json = Files.readString(localState, StandardCharsets.UTF_8);
                int idx = json.indexOf("\"info_cache\"");
                if (idx >= 0) {
                    String slice = json.substring(idx, Math.min(json.length(), idx + 200_000));
                    Matcher m = INFO_CACHE_KEY.matcher(slice);
                    while (m.find()) {
                        String name = m.group(1);
                        if (looksLikeProfile(userDataDir.resolve(name))) {
                            ordered.add(name);
                        }
                    }
                }
            } catch (Exception ignored) {
                /* directory scan */
            }
        }
        if (looksLikeProfile(userDataDir.resolve("Default"))) {
            ordered.add("Default");
        }
        try (DirectoryStream<Path> ds = Files.newDirectoryStream(userDataDir)) {
            for (Path p : ds) {
                if (!Files.isDirectory(p)) {
                    continue;
                }
                String name = p.getFileName().toString();
                if (isProfileFolderName(name) && looksLikeProfile(p)) {
                    ordered.add(name);
                }
            }
        } catch (Exception ignored) {
            /* ignore */
        }
        // Older Opera layouts keep Login Data / Cookies at the User Data root
        // (no Default/). Treat the root itself as a single profile.
        if (ordered.isEmpty() && looksLikeFlatProfileRoot(userDataDir)) {
            ordered.add("");
        }

        List<String> out = new ArrayList<>(ordered);
        out.sort((a, b) -> {
            if (a == null || a.isBlank()) {
                return -1;
            }
            if (b == null || b.isBlank()) {
                return 1;
            }
            if ("Default".equals(a)) {
                return -1;
            }
            if ("Default".equals(b)) {
                return 1;
            }
            return a.compareToIgnoreCase(b);
        });
        return out;
    }

    static Path profileDir(Path userDataDir, String profile) {
        if (profile == null || profile.isBlank() || ".".equals(profile)) {
            return userDataDir;
        }
        return userDataDir.resolve(profile);
    }

    /** Opera-style flat root: Local State + DBs next to each other. */
    private static boolean looksLikeFlatProfileRoot(Path userDataDir) {
        if (userDataDir == null || !Files.isDirectory(userDataDir)) {
            return false;
        }
        if (!Files.isRegularFile(userDataDir.resolve("Local State"))) {
            return false;
        }
        return looksLikeProfile(userDataDir);
    }

    static boolean looksLikeProfile(Path dir) {
        if (dir == null || !Files.isDirectory(dir)) {
            return false;
        }
        return Files.isRegularFile(dir.resolve("Preferences"))
                || Files.isRegularFile(dir.resolve("Network").resolve("Cookies"))
                || Files.isRegularFile(dir.resolve("Cookies"))
                || Files.isRegularFile(dir.resolve("Login Data"))
                || Files.isRegularFile(dir.resolve("Web Data"));
    }

    private static boolean isProfileFolderName(String name) {
        if (name == null || name.isBlank()) {
            return false;
        }
        if ("Default".equals(name) || "Guest Profile".equals(name)) {
            return true;
        }
        return name.startsWith("Profile ") && name.length() > "Profile ".length();
    }

    static boolean isWindows() {
        return System.getProperty("os.name", "").toLowerCase(Locale.ROOT).contains("windows");
    }
}
