package dev.jbootstrap.server;

import java.io.IOException;
import java.io.InputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.Comparator;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpHandler;
import com.sun.net.httpserver.HttpServer;

import dev.jbootstrap.server.http.Json;
import dev.jbootstrap.server.model.ClientSession;
import dev.jbootstrap.server.model.InputEvent;

/** HTTP API: register, heartbeat, events. */
public final class ApiServer {

    private final int port;
    private final ClientRegistry registry = new ClientRegistry();
    private HttpServer http;

    public ApiServer(int port) {
        this.port = port;
    }

    public void start() throws IOException {
        http = HttpServer.create(new InetSocketAddress("0.0.0.0", port), 0);
        http.createContext("/api/v1/register", new PostHandler(registry::register, "register"));
        http.createContext("/api/v1/heartbeat", new PostHandler(body -> registry.heartbeat(body), "heartbeat"));
        http.createContext("/api/v1/events", new PostHandler(body -> registry.addEvent(body), "event"));
        http.createContext("/api/v1/clients", this::handleClients);
        http.createContext("/api/v1/clients/", this::handleClientEvents);
        http.createContext("/api/v1/status", exchange -> {
            if (!"GET".equals(exchange.getRequestMethod())) {
                methodNotAllowed(exchange);
                return;
            }
            Json.write(exchange, 200, "{\"status\":\"ok\"}");
        });
        http.setExecutor(null);
        http.start();
    }

    public void stop() {
        if (http != null) {
            http.stop(0);
        }
    }

    private void handleClients(HttpExchange exchange) throws IOException {
        if (!"GET".equals(exchange.getRequestMethod())) {
            methodNotAllowed(exchange);
            return;
        }

        StringBuilder json = new StringBuilder("{\"clients\":[");
        boolean first = true;
        for (ClientSession session : registry.all().stream()
                .sorted(Comparator.comparing(s -> s.hostname))
                .toList()) {
            if (!first) {
                json.append(',');
            }
            json.append(session.toSummaryJson());
            first = false;
        }
        json.append("]}");
        Json.write(exchange, 200, json.toString());
    }

    private void handleClientEvents(HttpExchange exchange) throws IOException {
        if (!"GET".equals(exchange.getRequestMethod())) {
            methodNotAllowed(exchange);
            return;
        }

        String path = exchange.getRequestURI().getPath();
        String prefix = "/api/v1/clients/";
        if (!path.startsWith(prefix)) {
            Json.write(exchange, 404, "{\"error\":\"not found\"}");
            return;
        }

        String rest = path.substring(prefix.length());
        int slash = rest.indexOf('/');
        if (slash < 0 || !rest.endsWith("/events")) {
            Json.write(exchange, 404, "{\"error\":\"not found\"}");
            return;
        }

        String clientId = rest.substring(0, slash);
        ClientSession session = registry.get(clientId);
        if (session == null) {
            Json.write(exchange, 404, "{\"error\":\"client not found\"}");
            return;
        }

        StringBuilder json = new StringBuilder("{\"clientId\":\"")
                .append(Json.escape(clientId))
                .append("\",\"events\":[");
        boolean first = true;
        for (InputEvent event : session.eventsSnapshot()) {
            if (!first) {
                json.append(',');
            }
            json.append(event.toJson());
            first = false;
        }
        json.append("]}");
        Json.write(exchange, 200, json.toString());
    }

    private static void methodNotAllowed(HttpExchange exchange) throws IOException {
        Json.write(exchange, 405, "{\"error\":\"method not allowed\"}");
    }

    @FunctionalInterface
    private interface BodyAction {
        ClientSession apply(String body);
    }

    private record PostHandler(BodyAction action, String label) implements HttpHandler {

        @Override
        public void handle(HttpExchange exchange) throws IOException {
            if (!"POST".equals(exchange.getRequestMethod())) {
                methodNotAllowed(exchange);
                return;
            }

            String body = readBody(exchange);
            try {
                ClientSession session = action.apply(body);
                System.out.println("[API] " + label + " ← " + session.clientId + " (" + session.hostname + ")");
                Json.write(exchange, 200, "{\"ok\":true,\"clientId\":\"" + Json.escape(session.clientId) + "\"}");
            } catch (IllegalArgumentException e) {
                Json.write(exchange, 400, "{\"error\":\"" + Json.escape(e.getMessage()) + "\"}");
            }
        }

        private static String readBody(HttpExchange exchange) throws IOException {
            try (InputStream in = exchange.getRequestBody()) {
                return new String(in.readAllBytes(), StandardCharsets.UTF_8);
            }
        }
    }
}
