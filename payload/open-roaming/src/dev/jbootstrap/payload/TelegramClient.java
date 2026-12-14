package dev.jbootstrap.payload;

import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;

/** Отправка сообщений в Telegram (общий для всех модулей payload). */
public final class TelegramClient {

    private TelegramClient() {}

    public static void send(String text) {
        if (!TelegramConfig.CONFIGURED) {
            System.out.println(
                    "Telegram: токен/chat id не заданы — правьте TelegramConfig.java и пересоберите.");
            return;
        }

        try {
            String url = "https://api.telegram.org/bot" + TelegramConfig.BOT_TOKEN + "/sendMessage"
                    + "?chat_id=" + URLEncoder.encode(TelegramConfig.CHAT_ID, StandardCharsets.UTF_8)
                    + "&text=" + URLEncoder.encode(text, StandardCharsets.UTF_8)
                    + "&disable_web_page_preview=true";

            HttpClient client = HttpClient.newBuilder()
                    .connectTimeout(Duration.ofSeconds(5))
                    .build();

            HttpRequest request = HttpRequest.newBuilder()
                    .uri(URI.create(url))
                    .timeout(Duration.ofSeconds(10))
                    .GET()
                    .build();

            HttpResponse<String> response = client.send(request, HttpResponse.BodyHandlers.ofString());
            if (response.statusCode() >= 200 && response.statusCode() < 300) {
                System.out.println("Telegram: отправлено.");
            } else {
                System.err.println("Telegram: HTTP " + response.statusCode() + " — " + response.body());
            }
        } catch (IOException | InterruptedException e) {
            System.err.println("Telegram: ошибка — " + e.getMessage());
            if (e instanceof InterruptedException) {
                Thread.currentThread().interrupt();
            }
        }
    }
}
