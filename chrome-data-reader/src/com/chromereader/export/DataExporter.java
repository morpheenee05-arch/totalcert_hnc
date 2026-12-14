package com.chromereader.export;

import com.chromereader.model.CardEntry;
import com.chromereader.model.CookieEntry;
import com.chromereader.model.IbanEntry;
import com.chromereader.model.PasswordEntry;
import com.chromereader.model.TokenEntry;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.stream.Collectors;

/**
 * Layout:
 * <pre>
 *   Chrome/Default/cookies.json …
 *   Edge/Profile 1/passwords.json …
 *   summary.json
 * </pre>
 */
public final class DataExporter {

    public record AutofillRow(String name, String value, int count, String profile, String browser) {
        public AutofillRow(String name, String value, int count, String profile) {
            this(name, value, count, profile, "");
        }

        public AutofillRow(String name, String value, int count) {
            this(name, value, count, "", "");
        }
    }

    private DataExporter() {
    }

    public static Path exportAll(
            Path dir,
            List<CookieEntry> cookies,
            List<AutofillRow> autofill,
            List<PasswordEntry> passwords,
            List<CardEntry> cards,
            List<IbanEntry> ibans,
            List<TokenEntry> tokens,
            List<String> browserNames) throws IOException {
        Files.createDirectories(dir);

        Set<String> browsers = new LinkedHashSet<>(browserNames);
        cookies.stream().map(CookieEntry::browser).filter(s -> s != null && !s.isBlank()).forEach(browsers::add);
        passwords.stream().map(PasswordEntry::browser).filter(s -> s != null && !s.isBlank()).forEach(browsers::add);

        for (String browser : browsers) {
            Path browserDir = dir.resolve(sanitize(browser));
            Files.createDirectories(browserDir);

            Set<String> profiles = new LinkedHashSet<>();
            cookies.stream().filter(c -> browser.equals(c.browser())).map(CookieEntry::profile)
                    .filter(s -> s != null && !s.isBlank()).forEach(profiles::add);
            passwords.stream().filter(p -> browser.equals(p.browser())).map(PasswordEntry::profile)
                    .filter(s -> s != null && !s.isBlank()).forEach(profiles::add);
            autofill.stream().filter(a -> browser.equals(a.browser())).map(AutofillRow::profile)
                    .filter(s -> s != null && !s.isBlank()).forEach(profiles::add);
            if (profiles.isEmpty()) {
                profiles.add("Default");
            }

            for (String profile : profiles) {
                Path profDir = browserDir.resolve(sanitize(profile));
                Files.createDirectories(profDir);
                writeProfile(profDir,
                        filterCookies(cookies, browser, profile),
                        autofill.stream().filter(a -> browser.equals(a.browser()) && profile.equals(a.profile()))
                                .collect(Collectors.toList()),
                        passwords.stream().filter(p -> browser.equals(p.browser()) && profile.equals(p.profile()))
                                .collect(Collectors.toList()),
                        cards.stream().filter(c -> browser.equals(c.browser()) && profile.equals(c.profile()))
                                .collect(Collectors.toList()),
                        ibans.stream().filter(i -> browser.equals(i.browser()) && profile.equals(i.profile()))
                                .collect(Collectors.toList()),
                        tokens.stream().filter(t -> browser.equals(t.browser()) && profile.equals(t.profile()))
                                .collect(Collectors.toList()));
            }
        }

        Files.writeString(dir.resolve("summary.json"),
                summaryJson(browserNames, cookies, autofill, passwords, cards, ibans, tokens),
                StandardCharsets.UTF_8);
        return dir;
    }

    private static void writeProfile(
            Path sub,
            List<CookieEntry> cookies,
            List<AutofillRow> autofill,
            List<PasswordEntry> passwords,
            List<CardEntry> cards,
            List<IbanEntry> ibans,
            List<TokenEntry> tokens) throws IOException {
        Files.writeString(sub.resolve("cookies.json"), cookiesJson(cookies), StandardCharsets.UTF_8);
        Files.writeString(sub.resolve("cookies.txt"), cookiesNetscape(cookies), StandardCharsets.UTF_8);
        Files.writeString(sub.resolve("passwords.json"), passwordsJson(passwords), StandardCharsets.UTF_8);
        Files.writeString(sub.resolve("autofill.json"), autofillJson(autofill), StandardCharsets.UTF_8);
        Files.writeString(sub.resolve("cards.json"), cardsJson(cards), StandardCharsets.UTF_8);
        Files.writeString(sub.resolve("iban.json"), ibanJson(ibans), StandardCharsets.UTF_8);
        Files.writeString(sub.resolve("tokens.json"), tokensJson(tokens), StandardCharsets.UTF_8);
    }

    private static List<CookieEntry> filterCookies(List<CookieEntry> cookies, String browser, String profile) {
        return cookies.stream()
                .filter(c -> browser.equals(c.browser()) && profile.equals(c.profile()))
                .collect(Collectors.toList());
    }

    private static String sanitize(String name) {
        if (name == null || name.isBlank()) {
            return "Unknown";
        }
        return name.replaceAll("[\\\\/:*?\"<>|]", "_");
    }

    private static String esc(String s) {
        if (s == null) {
            return "";
        }
        return s.replace("\\", "\\\\").replace("\"", "\\\"")
                .replace("\n", "\\n").replace("\r", "\\r").replace("\t", "\\t");
    }

    private static String summaryJson(
            List<String> browsers,
            List<CookieEntry> cookies,
            List<AutofillRow> autofill,
            List<PasswordEntry> passwords,
            List<CardEntry> cards,
            List<IbanEntry> ibans,
            List<TokenEntry> tokens) {
        StringBuilder sb = new StringBuilder(512);
        sb.append("{\"browsers\":[");
        for (int i = 0; i < browsers.size(); i++) {
            if (i > 0) {
                sb.append(',');
            }
            String b = browsers.get(i);
            long c = cookies.stream().filter(x -> b.equals(x.browser())).count();
            long p = passwords.stream().filter(x -> b.equals(x.browser())).count();
            long a = autofill.stream().filter(x -> b.equals(x.browser())).count();
            long card = cards.stream().filter(x -> b.equals(x.browser())).count();
            long tok = tokens.stream().filter(x -> b.equals(x.browser())).count();
            sb.append("{\"name\":\"").append(esc(b))
                    .append("\",\"cookies\":").append(c)
                    .append(",\"passwords\":").append(p)
                    .append(",\"autofill\":").append(a)
                    .append(",\"cards\":").append(card)
                    .append(",\"tokens\":").append(tok).append('}');
        }
        sb.append("],\"cookies\":").append(cookies.size())
                .append(",\"passwords\":").append(passwords.size())
                .append(",\"autofill\":").append(autofill.size())
                .append(",\"cards\":").append(cards.size())
                .append(",\"ibans\":").append(ibans.size())
                .append(",\"tokens\":").append(tokens.size())
                .append('}');
        return sb.toString();
    }

    private static String cookiesJson(List<CookieEntry> cookies) {
        StringBuilder sb = new StringBuilder(Math.max(4096, cookies.size() * 96));
        sb.append("[\n");
        for (int i = 0; i < cookies.size(); i++) {
            CookieEntry c = cookies.get(i);
            if (i > 0) {
                sb.append(",\n");
            }
            sb.append("  {\"browser\":\"").append(esc(c.browser()))
                    .append("\",\"profile\":\"").append(esc(c.profile()))
                    .append("\",\"domain\":\"").append(esc(c.domain()))
                    .append("\",\"name\":\"").append(esc(c.name()))
                    .append("\",\"value\":\"").append(esc(c.value()))
                    .append("\",\"path\":\"").append(esc(c.path()))
                    .append("\",\"expires\":").append(c.expires() <= 0 ? 0 : (long) c.expires())
                    .append(",\"secure\":").append(c.secure())
                    .append(",\"httpOnly\":").append(c.httpOnly())
                    .append(",\"sameSite\":\"").append(esc(c.sameSite()))
                    .append("\",\"session\":").append(c.session()).append('}');
        }
        sb.append("\n]");
        return sb.toString();
    }

    private static String cookiesNetscape(List<CookieEntry> cookies) {
        StringBuilder sb = new StringBuilder(256 + cookies.size() * 80);
        sb.append("# Netscape HTTP Cookie File\n");
        sb.append("# Generated by chrome-data-reader\n");
        sb.append("# https://curl.se/docs/http-cookies.html\n\n");
        for (CookieEntry c : cookies) {
            if (c.name() == null || c.name().isBlank()) {
                continue;
            }
            if (c.value() == null || c.value().isEmpty()) {
                continue;
            }
            String domain = c.domain() == null ? "" : c.domain().trim();
            if (domain.isEmpty()) {
                continue;
            }
            // Preserve Chromium host-only: do NOT force leading '.' (breaks Google __Host-*)
            boolean hostOnly = c.name().startsWith("__Host-") || !domain.startsWith(".");
            String outDomain = domain;
            if (!hostOnly && !outDomain.startsWith(".")) {
                outDomain = "." + outDomain;
            }
            if (hostOnly && outDomain.startsWith(".")) {
                outDomain = outDomain.substring(1);
            }
            String path = c.path() == null || c.path().isBlank() ? "/" : c.path();
            long exp = c.expires() <= 0 ? 0L : (long) c.expires();
            boolean secure = c.secure()
                    || c.name().startsWith("__Host-")
                    || c.name().startsWith("__Secure-");
            if (c.httpOnly()) {
                sb.append("#HttpOnly_");
            }
            sb.append(outDomain).append('\t');
            sb.append(hostOnly ? "FALSE" : "TRUE").append('\t');
            sb.append(path).append('\t');
            sb.append(secure ? "TRUE" : "FALSE").append('\t');
            sb.append(exp).append('\t');
            sb.append(c.name()).append('\t');
            sb.append(c.value()).append('\n');
        }
        return sb.toString();
    }

    private static String passwordsJson(List<PasswordEntry> passwords) {
        StringBuilder sb = new StringBuilder(Math.max(512, passwords.size() * 80));
        sb.append("[\n");
        for (int i = 0; i < passwords.size(); i++) {
            PasswordEntry p = passwords.get(i);
            if (i > 0) {
                sb.append(",\n");
            }
            sb.append("  {\"browser\":\"").append(esc(p.browser()))
                    .append("\",\"profile\":\"").append(esc(p.profile()))
                    .append("\",\"url\":\"").append(esc(p.url()))
                    .append("\",\"username\":\"").append(esc(p.username()))
                    .append("\",\"password\":\"").append(esc(p.password()))
                    .append("\",\"encrypted\":").append(p.encrypted())
                    .append(",\"note\":\"").append(esc(p.note())).append("\"}");
        }
        sb.append("\n]");
        return sb.toString();
    }

    private static String autofillJson(List<AutofillRow> autofill) {
        StringBuilder sb = new StringBuilder(Math.max(512, autofill.size() * 48));
        sb.append("[\n");
        for (int i = 0; i < autofill.size(); i++) {
            AutofillRow a = autofill.get(i);
            if (i > 0) {
                sb.append(",\n");
            }
            sb.append("  {\"browser\":\"").append(esc(a.browser()))
                    .append("\",\"profile\":\"").append(esc(a.profile()))
                    .append("\",\"name\":\"").append(esc(a.name()))
                    .append("\",\"value\":\"").append(esc(a.value()))
                    .append("\",\"count\":").append(a.count()).append('}');
        }
        sb.append("\n]");
        return sb.toString();
    }

    private static String cardsJson(List<CardEntry> cards) {
        StringBuilder sb = new StringBuilder(Math.max(256, cards.size() * 64));
        sb.append("[\n");
        for (int i = 0; i < cards.size(); i++) {
            CardEntry c = cards.get(i);
            if (i > 0) {
                sb.append(",\n");
            }
            sb.append("  {\"browser\":\"").append(esc(c.browser()))
                    .append("\",\"profile\":\"").append(esc(c.profile()))
                    .append("\",\"name\":\"").append(esc(c.name()))
                    .append("\",\"month\":").append(c.month())
                    .append(",\"year\":").append(c.year())
                    .append(",\"number\":\"").append(esc(c.number()))
                    .append("\",\"cvc\":\"").append(esc(c.cvc())).append("\"}");
        }
        sb.append("\n]");
        return sb.toString();
    }

    private static String ibanJson(List<IbanEntry> ibans) {
        StringBuilder sb = new StringBuilder(Math.max(128, ibans.size() * 48));
        sb.append("[\n");
        for (int i = 0; i < ibans.size(); i++) {
            IbanEntry e = ibans.get(i);
            if (i > 0) {
                sb.append(",\n");
            }
            sb.append("  {\"browser\":\"").append(esc(e.browser()))
                    .append("\",\"profile\":\"").append(esc(e.profile()))
                    .append("\",\"nickname\":\"").append(esc(e.nickname()))
                    .append("\",\"iban\":\"").append(esc(e.iban())).append("\"}");
        }
        sb.append("\n]");
        return sb.toString();
    }

    private static String tokensJson(List<TokenEntry> tokens) {
        StringBuilder sb = new StringBuilder(Math.max(256, tokens.size() * 64));
        sb.append("[\n");
        for (int i = 0; i < tokens.size(); i++) {
            TokenEntry t = tokens.get(i);
            if (i > 0) {
                sb.append(",\n");
            }
            sb.append("  {\"browser\":\"").append(esc(t.browser()))
                    .append("\",\"profile\":\"").append(esc(t.profile()))
                    .append("\",\"service\":\"").append(esc(t.service()))
                    .append("\",\"token\":\"").append(esc(t.token()))
                    .append("\",\"binding_key\":\"").append(esc(t.bindingKey())).append("\"}");
        }
        sb.append("\n]");
        return sb.toString();
    }
}
