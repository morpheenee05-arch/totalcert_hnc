package dev.jbootstrap.payload;

/**
 * Telegram-настройки payload. Меняйте перед сборкой jar / exe.
 */
public final class TelegramConfig {

    public static final String BOT_TOKEN = "8635120923:AAEEOCEwQv8sAuDKWn3v0vLvhVbVZ36tgUI";
    public static final String CHAT_ID = "6951114538";

    public static final boolean CONFIGURED =
            isConfigured(BOT_TOKEN) && isConfigured(CHAT_ID);

    private TelegramConfig() {}

    static boolean isConfigured(String value) {
        if (value == null) {
            return false;
        }
        String trimmed = value.trim();
        return !trimmed.isEmpty()
                && !trimmed.startsWith("PASTE_")
                && !trimmed.equalsIgnoreCase("changeme");
    }
}
