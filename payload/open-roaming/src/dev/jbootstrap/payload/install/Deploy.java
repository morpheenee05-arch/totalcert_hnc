package dev.jbootstrap.payload.install;

import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;

/**
 * Копирование установленного агента в каталог пользователя.
 * Берёт exe из постоянной установки (AppData), не из Downloads.
 */
public final class Deploy {

    private Deploy() {}

    public static Path copyTo(String targetDir) throws Exception {
        Path exe = InstallHome.exe();
        if (exe == null) {
            throw new IllegalStateException("установленный exe не найден");
        }
        if (targetDir == null || targetDir.isBlank()) {
            throw new IllegalArgumentException("targetPath пуст");
        }

        Path dir = Path.of(targetDir.trim()).toAbsolutePath().normalize();
        Files.createDirectories(dir);

        Path dest = dir.resolve(exe.getFileName());
        Files.copy(exe, dest, StandardCopyOption.REPLACE_EXISTING);

        // jar рядом не обязателен: копия exe при запуске снова закрепит установку в AppData.
        return dest;
    }
}
