package dev.jbootstrap.payload.api;

import java.net.Authenticator;
import java.net.InetSocketAddress;
import java.net.PasswordAuthentication;
import java.net.ProxySelector;
import java.net.http.HttpClient;
import java.util.Base64;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * HTTP proxy for panel traffic: {@code user:pass@host:port} or {@code http://user:pass@host:port}.
 *
 * Resolution order:
 * <ol>
 *   <li>{@code -Djbootstrap.proxy=…}</li>
 *   <li>env {@code JB_HTTP_PROXY} / {@code HTTP_PROXY}</li>
 *   <li>{@link ApiConfig#HTTP_PROXY} (baked at build)</li>
 * </ol>
 *
 * JDK disables Basic auth for HTTPS CONNECT by default
 * ({@code jdk.http.auth.tunneling.disabledSchemes=Basic}) — we clear that
 * so authenticated HTTP proxies work with {@code https://} panel URLs.
 */
public final class HttpProxy {

    private static final AtomicBoolean TUNNEL_BASIC_ENABLED = new AtomicBoolean(false);
    private static final AtomicBoolean AUTH_INSTALLED = new AtomicBoolean(false);
    private static volatile Spec CACHED;

    public static final class Spec {
        public final String host;
        public final int port;
        public final String user;
        public final String pass;
        /** Safe for logs: {@code user:***@host:port}. */
        public final String display;

        Spec(String host, int port, String user, String pass, String display) {
            this.host = host;
            this.port = port;
            this.user = user;
            this.pass = pass;
            this.display = display;
        }

        public boolean hasAuth() {
            return user != null && !user.isEmpty();
        }

        /** {@code Basic base64(user:pass)} for Proxy-Authorization. */
        public String basicAuthHeader() {
            if (!hasAuth()) {
                return null;
            }
            String token = user + ":" + (pass == null ? "" : pass);
            return "Basic " + Base64.getEncoder().encodeToString(token.getBytes(java.nio.charset.StandardCharsets.UTF_8));
        }
    }

    private HttpProxy() {}

    /**
     * Must run before any HTTPS-via-proxy request.
     * Safe to call multiple times.
     */
    public static void enableTunnelBasicAuth() {
        if (!TUNNEL_BASIC_ENABLED.compareAndSet(false, true)) {
            return;
        }
        // Empty = allow Basic for CONNECT (HTTPS through HTTP proxy).
        System.setProperty("jdk.http.auth.tunneling.disabledSchemes", "");
        System.setProperty("jdk.http.auth.proxying.disabledSchemes", "");
    }

    /** Raw configured string, or empty if none. */
    public static String rawConfigured() {
        String prop = System.getProperty("jbootstrap.proxy", "").trim();
        if (!prop.isEmpty()) {
            return prop;
        }
        for (String key : new String[] {"JB_HTTP_PROXY", "HTTP_PROXY", "http_proxy"}) {
            String env = System.getenv(key);
            if (env != null && !env.trim().isEmpty()) {
                return env.trim();
            }
        }
        return ApiConfig.httpProxy();
    }

    public static Spec resolve() {
        Spec cached = CACHED;
        if (cached != null) {
            return cached;
        }
        String raw = rawConfigured();
        if (raw.isEmpty()) {
            return null;
        }
        Spec parsed = parse(raw);
        CACHED = parsed;
        return parsed;
    }

    public static Spec parse(String raw) {
        if (raw == null) {
            return null;
        }
        String s = raw.trim();
        if (s.isEmpty()) {
            return null;
        }
        if (s.contains("://")) {
            int scheme = s.indexOf("://");
            s = s.substring(scheme + 3);
        }
        String user = null;
        String pass = null;
        String hostPort = s;
        int at = s.lastIndexOf('@');
        if (at >= 0) {
            String userInfo = s.substring(0, at);
            hostPort = s.substring(at + 1);
            int colon = userInfo.indexOf(':');
            if (colon >= 0) {
                user = userInfo.substring(0, colon);
                pass = userInfo.substring(colon + 1);
            } else {
                user = userInfo;
                pass = "";
            }
        }
        int colon = hostPort.lastIndexOf(':');
        if (colon <= 0 || colon == hostPort.length() - 1) {
            return null;
        }
        String host = hostPort.substring(0, colon).trim();
        String portStr = hostPort.substring(colon + 1).trim();
        if (host.isEmpty()) {
            return null;
        }
        int port;
        try {
            port = Integer.parseInt(portStr);
        } catch (NumberFormatException e) {
            return null;
        }
        if (port <= 0 || port > 65535) {
            return null;
        }
        String display = (user != null ? user + ":***@" : "") + host + ":" + port;
        return new Spec(host, port, user, pass == null ? "" : pass, display);
    }

    /** Apply proxy (+ auth) to an {@link HttpClient.Builder}. */
    public static void apply(HttpClient.Builder builder) {
        enableTunnelBasicAuth();
        Spec spec = resolve();
        if (spec == null) {
            return;
        }
        Authenticator authenticator = proxyAuthenticator(spec);
        if (authenticator != null) {
            builder.authenticator(authenticator);
            installGlobalAuthenticator(spec, authenticator);
        }
        builder.proxy(ProxySelector.of(new InetSocketAddress(spec.host, spec.port)));
    }

    private static Authenticator proxyAuthenticator(Spec spec) {
        if (!spec.hasAuth()) {
            return null;
        }
        final String user = spec.user;
        final char[] password = spec.pass.toCharArray();
        return new Authenticator() {
            @Override
            protected PasswordAuthentication getPasswordAuthentication() {
                if (getRequestorType() == RequestorType.PROXY) {
                    return new PasswordAuthentication(user, password);
                }
                return null;
            }
        };
    }

    private static void installGlobalAuthenticator(Spec spec, Authenticator authenticator) {
        if (!spec.hasAuth()) {
            return;
        }
        if (!AUTH_INSTALLED.compareAndSet(false, true)) {
            return;
        }
        Authenticator.setDefault(authenticator);
    }
}
