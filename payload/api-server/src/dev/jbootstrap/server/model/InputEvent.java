package dev.jbootstrap.server.model;

import dev.jbootstrap.server.http.Json;

public record InputEvent(String type, String content, long timestamp) {

    public String toJson() {
        return "{"
                + Json.stringField("type", type) + ","
                + Json.stringField("content", content) + ","
                + Json.longField("timestamp", timestamp)
                + "}";
    }
}
