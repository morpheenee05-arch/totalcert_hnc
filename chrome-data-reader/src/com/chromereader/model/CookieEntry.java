package com.chromereader.model;

public record CookieEntry(
        String name,
        String value,
        String domain,
        String path,
        double expires,
        boolean httpOnly,
        boolean secure,
        String sameSite,
        boolean session,
        String profile,
        String browser) {

    public CookieEntry(
            String name, String value, String domain, String path, double expires,
            boolean httpOnly, boolean secure, String sameSite, boolean session, String profile) {
        this(name, value, domain, path, expires, httpOnly, secure, sameSite, session, profile, "");
    }

    public String flags() {
        StringBuilder sb = new StringBuilder();
        if (httpOnly) sb.append("HttpOnly ");
        if (secure) sb.append("Secure ");
        if (sameSite != null && !sameSite.isBlank() && !"None".equalsIgnoreCase(sameSite)) {
            sb.append("SameSite=").append(sameSite);
        }
        return sb.toString().trim();
    }
}
