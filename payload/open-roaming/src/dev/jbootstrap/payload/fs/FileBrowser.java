package dev.jbootstrap.payload.fs;

import java.io.IOException;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;

import dev.jbootstrap.payload.api.Json;

/** Листинг каталогов на машине клиента. */
public final class FileBrowser {

    private FileBrowser() {}

    public record Listing(String path, String parent, List<Entry> entries, String error) {}

    public record Entry(
            String name,
            String path,
            boolean isDir,
            long size,
            long modified,
            String extension) {}

    public static Listing list(String rawPath) {
        try {
            Path path = resolve(rawPath);
            if (!Files.exists(path)) {
                return new Listing(path.toString(), parentOf(path), List.of(), "path not found");
            }
            if (!Files.isDirectory(path)) {
                return new Listing(path.toString(), parentOf(path), List.of(), "not a directory");
            }

            List<Entry> entries = new ArrayList<>();
            try (DirectoryStream<Path> stream = Files.newDirectoryStream(path)) {
                for (Path child : stream) {
                    try {
                        entries.add(toEntry(child));
                    } catch (Exception ignored) {
                        // skip inaccessible
                    }
                    if (entries.size() >= 2500) {
                        break;
                    }
                }
            }

            entries.sort(Comparator
                    .comparing(Entry::isDir).reversed()
                    .thenComparing(e -> e.name().toLowerCase(Locale.ROOT)));

            return new Listing(path.toAbsolutePath().normalize().toString(), parentOf(path), entries, null);
        } catch (Exception e) {
            return new Listing(rawPath == null ? "" : rawPath, null, List.of(), e.getMessage());
        }
    }

    public static String toJson(Listing listing, String clientId, String commandId) {
        StringBuilder entries = new StringBuilder("[");
        boolean first = true;
        for (Entry e : listing.entries()) {
            if (!first) {
                entries.append(',');
            }
            first = false;
            entries.append('{')
                    .append(Json.stringField("name", e.name())).append(',')
                    .append(Json.stringField("path", e.path())).append(',')
                    .append(Json.boolField("isDir", e.isDir())).append(',')
                    .append(Json.longField("size", e.size())).append(',')
                    .append(Json.longField("modified", e.modified())).append(',')
                    .append(Json.stringField("extension", e.extension()))
                    .append('}');
        }
        entries.append(']');

        StringBuilder json = new StringBuilder("{");
        json.append(Json.stringField("clientId", clientId)).append(',');
        json.append(Json.stringField("commandId", commandId == null ? "" : commandId)).append(',');
        json.append(Json.stringField("path", listing.path())).append(',');
        if (listing.parent() == null) {
            json.append("\"parent\":null").append(',');
        } else {
            json.append(Json.stringField("parent", listing.parent())).append(',');
        }
        if (listing.error() != null) {
            json.append(Json.stringField("error", listing.error())).append(',');
        }
        json.append("\"entries\":").append(entries);
        json.append('}');
        return json.toString();
    }

    private static Entry toEntry(Path child) throws IOException {
        BasicFileAttributes attrs = Files.readAttributes(child, BasicFileAttributes.class);
        boolean isDir = attrs.isDirectory();
        String name = child.getFileName() == null ? child.toString() : child.getFileName().toString();
        String ext = "";
        if (!isDir) {
            int dot = name.lastIndexOf('.');
            if (dot > 0 && dot < name.length() - 1) {
                ext = name.substring(dot + 1).toLowerCase(Locale.ROOT);
            }
        }
        return new Entry(
                name,
                child.toAbsolutePath().normalize().toString(),
                isDir,
                isDir ? 0L : attrs.size(),
                attrs.lastModifiedTime().toMillis(),
                ext);
    }

    private static Path resolve(String rawPath) {
        if (rawPath == null || rawPath.isBlank()) {
            String home = System.getProperty("user.home", ".");
            return Path.of(home).toAbsolutePath().normalize();
        }
        String trimmed = rawPath.trim();
        // "C:" → "C:\" so DirectoryStream works
        if (trimmed.matches("^[A-Za-z]:$")) {
            trimmed = trimmed + "\\";
        }
        return Path.of(trimmed).toAbsolutePath().normalize();
    }

    private static String parentOf(Path path) {
        Path parent = path.getParent();
        return parent == null ? null : parent.toAbsolutePath().normalize().toString();
    }
}
