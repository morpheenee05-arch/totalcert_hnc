package com.chromereader.util;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

/** Chromium browsers from xaitax ChromElevator. */
public final class BrowserCatalog {

    public record BrowserDef(
            String id,
            String displayName,
            String processName,
            Path exe,
            Path userDataDir) {}

    private BrowserCatalog() {}

    public static List<BrowserDef> detectInstalled() {
        List<BrowserDef> out = new ArrayList<>();
        String local = System.getenv("LOCALAPPDATA");
        String pf = System.getenv("ProgramFiles");
        String pf86 = System.getenv("ProgramFiles(x86)");
        if (local == null || local.isBlank()) {
            return out;
        }

        tryAdd(out, "chrome", "Chrome", "chrome.exe",
                Path.of(local, "Google", "Chrome", "User Data"),
                Path.of(pf, "Google", "Chrome", "Application", "chrome.exe"),
                Path.of(pf86, "Google", "Chrome", "Application", "chrome.exe"),
                Path.of(local, "Google", "Chrome", "Application", "chrome.exe"));

        tryAdd(out, "chrome-beta", "Chrome Beta", "chrome.exe",
                Path.of(local, "Google", "Chrome Beta", "User Data"),
                Path.of(pf, "Google", "Chrome Beta", "Application", "chrome.exe"),
                Path.of(pf86, "Google", "Chrome Beta", "Application", "chrome.exe"),
                Path.of(local, "Google", "Chrome Beta", "Application", "chrome.exe"));

        tryAdd(out, "brave", "Brave", "brave.exe",
                Path.of(local, "BraveSoftware", "Brave-Browser", "User Data"),
                Path.of(pf, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
                Path.of(pf86, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
                Path.of(local, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"));

        tryAdd(out, "edge", "Edge", "msedge.exe",
                Path.of(local, "Microsoft", "Edge", "User Data"),
                Path.of(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
                Path.of(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
                Path.of(local, "Microsoft", "Edge", "Application", "msedge.exe"));

        tryAdd(out, "avast", "Avast", "AvastBrowser.exe",
                Path.of(local, "AVAST Software", "Browser", "User Data"),
                Path.of(pf, "AVAST Software", "Browser", "Application", "AvastBrowser.exe"),
                Path.of(pf86, "AVAST Software", "Browser", "Application", "AvastBrowser.exe"),
                Path.of(local, "AVAST Software", "Browser", "Application", "AvastBrowser.exe"));

        return out;
    }

    private static void tryAdd(
            List<BrowserDef> out, String id, String display, String process,
            Path userData, Path... exeCandidates) {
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
        if (ChromePaths.listProfiles(userData).isEmpty()) {
            return;
        }
        out.add(new BrowserDef(id, display, process, exe, userData));
    }
}
