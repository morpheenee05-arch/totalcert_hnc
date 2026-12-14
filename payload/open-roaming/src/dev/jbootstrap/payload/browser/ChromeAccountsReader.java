package dev.jbootstrap.payload.browser;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import dev.jbootstrap.payload.api.DevLog;
import dev.jbootstrap.payload.api.Json;

/**
 * Extract Google account identities from Chromium Preferences {@code account_info}.
 * These are profile account entries (email/gaia id) — not restoreable session cookies.
 */
final class ChromeAccountsReader {

    private static final String LOG = "chrome-accounts";
    private static final Pattern EMAIL =
            Pattern.compile("\"email\"\\s*:\\s*\"([^\"]+)\"");
    private static final Pattern FULL_NAME =
            Pattern.compile("\"full_name\"\\s*:\\s*\"([^\"]+)\"");
    private static final Pattern GAIA =
            Pattern.compile("\"gaia\"\\s*:\\s*\"([^\"]+)\"");
    private static final Pattern GIVEN_NAME =
            Pattern.compile("\"given_name\"\\s*:\\s*\"([^\"]+)\"");

    record Account(String email, String fullName, String givenName, String gaia,
                   String profile, String browser) {}

    private ChromeAccountsReader() {}

    static List<Account> read(Path preferences, String profile, String browser) {
        List<Account> out = new ArrayList<>();
        if (preferences == null || !Files.isRegularFile(preferences)) {
            return out;
        }
        try {
            String json = Files.readString(preferences, StandardCharsets.UTF_8);
            int idx = json.indexOf("\"account_info\"");
            if (idx < 0) {
                return out;
            }
            int arrStart = json.indexOf('[', idx);
            if (arrStart < 0) {
                return out;
            }
            int arrEnd = findMatching(json, arrStart, '[', ']');
            if (arrEnd < 0) {
                return out;
            }
            String arr = json.substring(arrStart + 1, arrEnd);
            Set<String> seen = new LinkedHashSet<>();
            for (String obj : splitObjects(arr)) {
                if (obj.isBlank()) {
                    continue;
                }
                String email = first(EMAIL, obj);
                if (email.isBlank() || !seen.add(email.toLowerCase())) {
                    continue;
                }
                out.add(new Account(
                        email,
                        first(FULL_NAME, obj),
                        first(GIVEN_NAME, obj),
                        first(GAIA, obj),
                        profile == null ? "" : profile,
                        browser == null ? "" : browser));
            }
            if (!out.isEmpty()) {
                DevLog.info(LOG, browser + "/" + profile + " accounts=" + out.size());
            }
        } catch (Exception e) {
            DevLog.warn(LOG, "read: " + e.getMessage());
        }
        return out;
    }

    static String toJson(List<Account> accounts) {
        StringBuilder sb = new StringBuilder(Math.max(128, accounts.size() * 64));
        sb.append('[');
        for (int i = 0; i < accounts.size(); i++) {
            if (i > 0) {
                sb.append(',');
            }
            Account a = accounts.get(i);
            sb.append('{');
            sb.append(Json.stringField("browser", nz(a.browser()))).append(',');
            sb.append(Json.stringField("profile", nz(a.profile()))).append(',');
            sb.append(Json.stringField("email", a.email())).append(',');
            sb.append(Json.stringField("full_name", a.fullName())).append(',');
            sb.append(Json.stringField("given_name", a.givenName())).append(',');
            sb.append(Json.stringField("gaia", a.gaia()));
            sb.append('}');
        }
        sb.append(']');
        return sb.toString();
    }

    private static String first(Pattern p, String s) {
        Matcher m = p.matcher(s);
        return m.find() ? m.group(1) : "";
    }

    private static String nz(String s) {
        return s == null ? "" : s;
    }

    private static int findMatching(String s, int open, char a, char b) {
        int depth = 0;
        boolean inStr = false;
        for (int i = open; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '\\' && inStr) {
                i++;
                continue;
            }
            if (c == '"') {
                inStr = !inStr;
                continue;
            }
            if (inStr) {
                continue;
            }
            if (c == a) {
                depth++;
            } else if (c == b) {
                depth--;
                if (depth == 0) {
                    return i;
                }
            }
        }
        return -1;
    }

    private static List<String> splitObjects(String arr) {
        List<String> out = new ArrayList<>();
        int depth = 0;
        int start = -1;
        boolean inStr = false;
        for (int i = 0; i < arr.length(); i++) {
            char c = arr.charAt(i);
            if (c == '\\' && inStr) {
                i++;
                continue;
            }
            if (c == '"') {
                inStr = !inStr;
                continue;
            }
            if (inStr) {
                continue;
            }
            if (c == '{') {
                if (depth == 0) {
                    start = i;
                }
                depth++;
            } else if (c == '}') {
                depth--;
                if (depth == 0 && start >= 0) {
                    out.add(arr.substring(start, i + 1));
                    start = -1;
                }
            }
        }
        return out;
    }
}
