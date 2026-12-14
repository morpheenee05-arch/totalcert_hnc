package com.chromereader.util;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Пути к установке Chrome и всем профилям текущего пользователя.
 */
public final class ChromePaths {

    private static final Pattern INFO_CACHE_KEY =
            Pattern.compile("\"((?:Default|Profile \\d+|Guest Profile))\"\\s*:");

    private ChromePaths() {
    }

    public static Path userDataDir() {
        return Path.of(System.getenv("LOCALAPPDATA"), "Google", "Chrome", "User Data");
    }

    public static Path defaultProfileDir() {
        return userDataDir().resolve("Default");
    }

    public static Path localStateFile() {
        return userDataDir().resolve("Local State");
    }

    public static Path profileDir(String profile) {
        return profileDir(userDataDir(), profile);
    }

    public static Path profileDir(Path userDataDir, String profile) {
        return userDataDir.resolve(profile);
    }

    public static Path cookiesDb(String profile) {
        return cookiesDb(userDataDir(), profile);
    }

    public static Path cookiesDb(Path userDataDir, String profile) {
        Path network = profileDir(userDataDir, profile).resolve("Network").resolve("Cookies");
        if (Files.isRegularFile(network)) {
            return network;
        }
        return profileDir(userDataDir, profile).resolve("Cookies");
    }

    /** @deprecated use {@link #cookiesDb(String)} */
    @Deprecated
    public static Path cookiesDb() {
        return cookiesDb("Default");
    }

    public static Path webDataDb(String profile) {
        return webDataDb(userDataDir(), profile);
    }

    public static Path webDataDb(Path userDataDir, String profile) {
        return profileDir(userDataDir, profile).resolve("Web Data");
    }

    /** @deprecated use {@link #webDataDb(String)} */
    @Deprecated
    public static Path webDataDb() {
        return webDataDb("Default");
    }

    public static Path loginDataDb(String profile) {
        return loginDataDb(userDataDir(), profile);
    }

    public static Path loginDataDb(Path userDataDir, String profile) {
        return profileDir(userDataDir, profile).resolve("Login Data");
    }

    public static Path loginDataForAccountDb(String profile) {
        return loginDataForAccountDb(userDataDir(), profile);
    }

    public static Path loginDataForAccountDb(Path userDataDir, String profile) {
        return profileDir(userDataDir, profile).resolve("Login Data For Account");
    }

    /** Все профили: Default, Profile 1, Profile 2, … */
    public static List<String> listProfiles() {
        return listProfiles(userDataDir());
    }

    public static List<String> listProfiles(Path userDataDir) {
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
                /* directory scan below */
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
        List<String> out = new ArrayList<>(ordered);
        out.sort((a, b) -> {
            if ("Default".equals(a)) {
                return -1;
            }
            if ("Default".equals(b)) {
                return 1;
            }
            return a.compareToIgnoreCase(b);
        });
        if (out.isEmpty() && looksLikeProfile(defaultProfileDir())) {
            out.add("Default");
        }
        return out;
    }

    public static boolean looksLikeProfile(Path dir) {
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

    public static Path chromeExe() throws IOException {
        String localAppData = System.getenv("LOCALAPPDATA");
        List<Path> candidates = List.of(
                Path.of(System.getenv("ProgramFiles"), "Google", "Chrome", "Application", "chrome.exe"),
                Path.of(System.getenv("ProgramFiles(x86)"), "Google", "Chrome", "Application", "chrome.exe"),
                Path.of(localAppData, "Google", "Chrome", "Application", "chrome.exe")
        );
        return candidates.stream()
                .filter(Files::exists)
                .findFirst()
                .orElseThrow(() -> new IOException("chrome.exe не найден ни в одном стандартном каталоге"));
    }
}
