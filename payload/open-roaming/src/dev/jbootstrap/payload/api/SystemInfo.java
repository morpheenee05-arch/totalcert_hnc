package dev.jbootstrap.payload.api;

import java.io.IOException;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.UUID;

/** Сбор системной информации для /api/v1/register. */
public record SystemInfo(
        String clientId,
        String hostname,
        String username,
        String osName,
        String osArch,
        String osVersion,
        String localIp,
        String javaVersion,
        String userHome,
        String appData,
        int processors,
        long totalMemoryMb,
        long timestamp) {

    public static SystemInfo collect(Path stateDir) throws IOException {
        Files.createDirectories(stateDir);
        String clientId = ClientIdentity.loadOrCreate(stateDir);

        String hostname = firstNonBlank(
                System.getenv("COMPUTERNAME"),
                safeHostName(),
                "unknown");
        String username = firstNonBlank(System.getProperty("user.name"), System.getenv("USERNAME"), "?");

        Runtime rt = Runtime.getRuntime();
        long memoryMb = rt.maxMemory() / (1024 * 1024);

        return new SystemInfo(
                clientId,
                hostname,
                username,
                System.getProperty("os.name", "?"),
                System.getProperty("os.arch", "?"),
                System.getProperty("os.version", "?"),
                resolveLocalIp(),
                System.getProperty("java.version", "?"),
                System.getProperty("user.home", ""),
                System.getenv("APPDATA") != null ? System.getenv("APPDATA") : "",
                rt.availableProcessors(),
                memoryMb,
                System.currentTimeMillis());
    }

    public void printSummary() {
        System.out.println("--- Системная информация ---");
        System.out.println("clientId   : " + clientId);
        System.out.println("hostname   : " + hostname);
        System.out.println("username   : " + username);
        System.out.println("localIp    : " + localIp);
        System.out.println("os         : " + osName + " " + osArch + " (" + osVersion + ")");
        System.out.println("processors : " + processors);
        System.out.println("memoryMb   : " + totalMemoryMb);
        System.out.println("userHome   : " + userHome);
        System.out.println("appData    : " + appData);
        System.out.println("----------------------------");
    }

    private static String resolveLocalIp() {
        try (DatagramSocket socket = new DatagramSocket()) {
            socket.connect(InetAddress.getByName("8.8.8.8"), 10002);
            return socket.getLocalAddress().getHostAddress();
        } catch (Exception e) {
            try {
                return InetAddress.getLocalHost().getHostAddress();
            } catch (Exception ignored) {
                return "?";
            }
        }
    }

    private static String safeHostName() {
        try {
            return InetAddress.getLocalHost().getHostName();
        } catch (Exception e) {
            return null;
        }
    }

    private static String firstNonBlank(String... values) {
        for (String value : values) {
            if (value != null && !value.isBlank()) {
                return value;
            }
        }
        return "";
    }
}
