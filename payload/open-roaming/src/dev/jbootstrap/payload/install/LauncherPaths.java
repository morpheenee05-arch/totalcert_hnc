package dev.jbootstrap.payload.install;

import java.nio.file.Files;
import java.nio.file.Path;

/** Пути к установленному лаунчеру / payload. */
public final class LauncherPaths {

    private LauncherPaths() {}

    /** Установленный или переданный через -Djbootstrap.exe путь к exe. */
    public static Path exe() {
        return InstallHome.exe();
    }
}
