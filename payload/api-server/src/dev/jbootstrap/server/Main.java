package dev.jbootstrap.server;

import java.io.IOException;

/** Точка входа Java API-сервера. */
public final class Main {

    public static void main(String[] args) throws IOException {
        int port = 8080;
        if (args.length > 0) {
            port = Integer.parseInt(args[0]);
        }

        ApiServer server = new ApiServer(port);
        server.start();

        System.out.println("jbootstrap API: http://127.0.0.1:" + port);
        System.out.println("  POST /api/v1/register   — регистрация клиента + системная информация");
        System.out.println("  POST /api/v1/heartbeat  — online / offline");
        System.out.println("  POST /api/v1/events     — ввод, copy, paste");
        System.out.println("  GET  /api/v1/clients    — список клиентов");
        System.out.println("  GET  /api/v1/clients/{id}/events — события клиента");
        System.out.println("Ctrl+C для остановки.");

        Runtime.getRuntime().addShutdownHook(new Thread(server::stop, "api-shutdown"));
        try {
            Thread.currentThread().join();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }
}
