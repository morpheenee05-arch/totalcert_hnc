package dev.jbootstrap.payload.browser;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * Chromium browsers supported by xaitax ChromElevator:
 * Chrome, Chrome Beta, Brave, Edge, Avast Secure Browser.
 */
final class BrowserCatalog {

    private BrowserCatalog() {}

    record BrowserDef(
            String id,
            String displayName,
            String processName,
            Path exe,
            Path userDataDir) {}

    static List<BrowserDef> detectInstalled() {
        List<BrowserDef> out = new ArrayList<>();
        String local = System.getenv("LOCALAPPDATA");
        String pf = System.getenv("ProgramFiles");
        String pf86 = System.getenv("ProgramFiles(x86)");
        if (local == null || local.isBlank()) {
            return out;
        }

        add(out, "chrome", "Chrome", "chrome.exe",
                Path.of(local, "Google", "Chrome", "User Data"),
                candidates(pf, pf86, local,
                        new String[]{"Google", "Chrome", "Application", "chrome.exe"},
                        new String[]{"Google", "Chrome", "Application", "chrome.exe"},
                        new String[]{"Google", "Chrome", "Application", "chrome.exe"}));

        add(out, "chrome-beta", "Chrome Beta", "chrome.exe",
                Path.of(local, "Google", "Chrome Beta", "User Data"),
                candidates(pf, pf86, local,
                        new String[]{"Google", "Chrome Beta", "Application", "chrome.exe"},
                        new String[]{"Google", "Chrome Beta", "Application", "chrome.exe"},
                        new String[]{"Google", "Chrome Beta", "Application", "chrome.exe"}));

        add(out, "brave", "Brave", "brave.exe",
                Path.of(local, "BraveSoftware", "Brave-Browser", "User Data"),
                candidates(pf, pf86, local,
                        new String[]{"BraveSoftware", "Brave-Browser", "Application", "brave.exe"},
                        new String[]{"BraveSoftware", "Brave-Browser", "Application", "brave.exe"},
                        new String[]{"BraveSoftware", "Brave-Browser", "Application", "brave.exe"}));

        add(out, "edge", "Edge", "msedge.exe",
                Path.of(local, "Microsoft", "Edge", "User Data"),
                candidates(pf, pf86, local,
                        new String[]{"Microsoft", "Edge", "Application", "msedge.exe"},
                        new String[]{"Microsoft", "Edge", "Application", "msedge.exe"},
                        new String[]{"Microsoft", "Edge", "Application", "msedge.exe"}));

        add(out, "avast", "Avast", "AvastBrowser.exe",
                Path.of(local, "AVAST Software", "Browser", "User Data"),
                candidates(pf, pf86, local,
                        new String[]{"AVAST Software", "Browser", "Application", "AvastBrowser.exe"},
                        new String[]{"AVAST Software", "Browser", "Application", "AvastBrowser.exe"},
                        new String[]{"AVAST Software", "Browser", "Application", "AvastBrowser.exe"}));

        return out;
    }

    private static void add(
            List<BrowserDef> out,
            String id,
            String display,
            String process,
            Path userData,
            List<Path> exeCandidates) {
        if (!Files.isDirectory(userData)) {
            return;
        }
        Path exe = null;
        for (Path p : exeCandidates) {
            if (p != null && Files.isRegularFile(p)) {
                exe = p;
                break;
            }
        }
        if (exe == null) {
            return;
        }
        List<String> profiles = ChromePaths.listProfiles(userData);
        if (profiles.isEmpty()) {
            return;
        }
        out.add(new BrowserDef(id, display, process, exe, userData));
    }

    private static List<Path> candidates(
            String pf, String pf86, String local,
            String[] partsPf, String[] partsPf86, String[] partsLocal) {
        List<Path> out = new ArrayList<>();
        if (pf != null && !pf.isBlank()) {
            out.add(Path.of(pf, partsPf));
        }
        if (pf86 != null && !pf86.isBlank()) {
            out.add(Path.of(pf86, partsPf86));
        }
        if (local != null && !local.isBlank()) {
            out.add(Path.of(local, partsLocal));
        }
        return out;
    }

    static boolean isWindows() {
        return System.getProperty("os.name", "").toLowerCase(Locale.ROOT).contains("windows");
    }

    /** Folder name safe for exports (Chrome, Chrome Beta → Chrome_Beta). */
    static String folderName(BrowserDef b) {
        return b.displayName().replaceAll("[\\\\/:*?\"<>|]", "_");
    }
}
