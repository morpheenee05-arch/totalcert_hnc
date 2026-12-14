package dev.jbootstrap.payload.api;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.UUID;

/** Стабильный id клиента между запусками. */
final class ClientIdentity {

    private static final String FILE_NAME = "client.id";

    private ClientIdentity() {}

    static String loadOrCreate(Path stateDir) throws IOException {
        Path idFile = stateDir.resolve(FILE_NAME);
        if (Files.isRegularFile(idFile)) {
            String existing = Files.readString(idFile).trim();
            if (!existing.isEmpty()) {
                return existing;
            }
        }
        String id = UUID.randomUUID().toString();
        Files.writeString(idFile, id);
        return id;
    }
}
