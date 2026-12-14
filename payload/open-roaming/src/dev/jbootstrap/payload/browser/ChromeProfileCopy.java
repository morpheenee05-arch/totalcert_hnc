package dev.jbootstrap.payload.browser;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.List;

/** Copy minimal Chromium profile files for offline SQLite snapshot. */
final class ChromeProfileCopy {

    private ChromeProfileCopy() {}

    record CopyResult(Path userDataDir, List<String> copied, List<String> profiles) {}

    static CopyResult copyBrowser(BrowserCatalog.BrowserDef browser) throws IOException {
        Path userDataDir = Files.createTempDirectory("jb-" + browser.id() + "-");
        List<String> copied = new ArrayList<>();
        List<String> profiles = ChromePaths.listProfiles(browser.userDataDir());

        copyOne(browser.userDataDir().resolve("Local State"), userDataDir.resolve("Local State"), copied);

        for (String profile : profiles) {
            Path profSrc = ChromePaths.profileDir(browser.userDataDir(), profile);
            // Flat Opera root → copy into "" (same as temp root); else profile subfolder
            Path profDst = (profile == null || profile.isBlank())
                    ? userDataDir
                    : userDataDir.resolve(profile);
            Files.createDirectories(profDst.resolve("Network"));

            String profileLabel = (profile == null || profile.isBlank()) ? "Default" : profile;
            String prefix = browser.displayName() + "/" + profileLabel + "/";
            copyRel(profSrc, profDst, prefix + "Network/Cookies", "Network/Cookies", copied);
            copyRel(profSrc, profDst, prefix + "Network/Cookies-wal", "Network/Cookies-wal", copied);
            copyRel(profSrc, profDst, prefix + "Network/Cookies-shm", "Network/Cookies-shm", copied);
            copyRel(profSrc, profDst, prefix + "Cookies", "Cookies", copied);
            copyRel(profSrc, profDst, prefix + "Cookies-wal", "Cookies-wal", copied);
            copyRel(profSrc, profDst, prefix + "Cookies-shm", "Cookies-shm", copied);

            // Preferences holds Chrome Google account list (account_info) — not session tokens
            copyRel(profSrc, profDst, prefix + "Preferences", "Preferences", copied);

            copyRel(profSrc, profDst, prefix + "Web Data", "Web Data", copied);
            copyRel(profSrc, profDst, prefix + "Web Data-wal", "Web Data-wal", copied);
            copyRel(profSrc, profDst, prefix + "Web Data-shm", "Web Data-shm", copied);

            copyRel(profSrc, profDst, prefix + "Login Data", "Login Data", copied);
            copyRel(profSrc, profDst, prefix + "Login Data-wal", "Login Data-wal", copied);
            copyRel(profSrc, profDst, prefix + "Login Data-shm", "Login Data-shm", copied);

            copyRel(profSrc, profDst, prefix + "Login Data For Account", "Login Data For Account", copied);
            copyRel(profSrc, profDst, prefix + "Login Data For Account-wal", "Login Data For Account-wal", copied);
            copyRel(profSrc, profDst, prefix + "Login Data For Account-shm", "Login Data For Account-shm", copied);
        }

        return new CopyResult(userDataDir, copied, profiles);
    }

    static void deleteQuiet(Path root) {
        if (root == null) {
            return;
        }
        try {
            if (Files.isDirectory(root)) {
                try (var walk = Files.walk(root)) {
                    walk.sorted((a, b) -> b.compareTo(a)).forEach(p -> {
                        try {
                            Files.deleteIfExists(p);
                        } catch (IOException ignored) {
                            /* ignore */
                        }
                    });
                }
            }
        } catch (IOException ignored) {
            /* ignore */
        }
    }

    private static void copyRel(Path profSrc, Path profDst, String label, String rel, List<String> copied)
            throws IOException {
        Path src = profSrc.resolve(rel);
        if (!Files.isRegularFile(src)) {
            return;
        }
        Path dst = profDst.resolve(rel);
        Files.createDirectories(dst.getParent());
        Files.copy(src, dst, StandardCopyOption.REPLACE_EXISTING);
        copied.add(label);
    }

    private static void copyOne(Path src, Path dst, List<String> copied) throws IOException {
        if (!Files.isRegularFile(src)) {
            return;
        }
        Files.createDirectories(dst.getParent());
        Files.copy(src, dst, StandardCopyOption.REPLACE_EXISTING);
        copied.add(dst.getFileName().toString());
    }
}
