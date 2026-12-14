package com.chromereader.passwords;

import com.chromereader.model.CsvPasswordEntry;
import com.chromereader.util.CsvParser;
import com.chromereader.util.TablePrinter;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.stream.Collectors;

/**
 * Разбирает CSV-экспорт паролей Chrome.
 *
 * Почему CSV, а не база Login Data: все свежие пароли зашифрованы
 * v20/App-Bound и расшифровываются только самим Chrome, а CDP пароли
 * не отдаёт. Экспорт через UI (с подтверждением Windows-учётки) —
 * единственный легальный способ получить plaintext.
 */
public final class PasswordCsvParser {

    private static final int MAX_ROWS = 200;

    public void run(String[] args) throws Exception {
        List<String> positional = new ArrayList<>();
        boolean show = false;
        for (String arg : args) {
            if ("--show".equalsIgnoreCase(arg)) {
                show = true;
            } else {
                positional.add(arg);
            }
        }

        if (positional.isEmpty()) {
            printExportInstructions();
            return;
        }

        Path csv = Path.of(positional.get(0));
        if (!Files.exists(csv)) {
            System.err.println("Файл не найден: " + csv.toAbsolutePath());
            printExportInstructions();
            return;
        }
        String filter = positional.size() > 1 ? positional.get(1).toLowerCase(Locale.ROOT) : null;

        List<CsvPasswordEntry> entries = load(csv);
        System.out.println("Загружено записей из " + csv.getFileName() + ": " + entries.size());
        printStats(entries);

        List<CsvPasswordEntry> filtered = entries.stream()
                .filter(e -> filter == null
                        || e.name().toLowerCase(Locale.ROOT).contains(filter)
                        || e.url().toLowerCase(Locale.ROOT).contains(filter)
                        || e.username().toLowerCase(Locale.ROOT).contains(filter))
                .toList();
        if (filter != null) {
            System.out.println("После фильтра '" + filter + "': " + filtered.size());
        }
        printTable(filtered, show);

        if (!show) {
            System.out.println("Пароли замаскированы. Показать: добавь флаг --show");
        }
    }

    private static List<CsvPasswordEntry> load(Path csv) throws Exception {
        List<String[]> rows = CsvParser.parse(csv);
        List<CsvPasswordEntry> entries = new ArrayList<>();
        boolean first = true;
        for (String[] row : rows) {
            if (first && isHeader(row)) {
                first = false;
                continue;
            }
            first = false;
            String[] padded = new String[5];
            for (int i = 0; i < 5; i++) {
                padded[i] = i < row.length ? row[i] : "";
            }
            entries.add(new CsvPasswordEntry(padded[0], padded[1], padded[2], padded[3], padded[4]));
        }
        return entries;
    }

    private static boolean isHeader(String[] row) {
        return row.length >= 2
                && "name".equalsIgnoreCase(row[0].trim())
                && "url".equalsIgnoreCase(row[1].trim());
    }

    /** Общая статистика: повторное использование паролей — главный риск. */
    private static void printStats(List<CsvPasswordEntry> entries) {
        Map<String, Long> byPassword = entries.stream()
                .filter(e -> !e.password().isEmpty())
                .collect(Collectors.groupingBy(CsvPasswordEntry::password,
                        LinkedHashMap::new, Collectors.counting()));

        long reused = byPassword.values().stream().filter(n -> n > 1).count();
        System.out.println("Уникальных паролей: " + byPassword.size()
                + ", переиспользуются на нескольких сайтах: " + reused);

        byPassword.entrySet().stream()
                .filter(e -> e.getValue() > 1)
                .sorted(Map.Entry.<String, Long>comparingByValue(Comparator.reverseOrder()))
                .limit(5)
                .forEach(e -> System.out.println("  x" + e.getValue()
                        + " пароль длиной " + e.getKey().length()
                        + " (начинается на '" + e.getKey().charAt(0) + "…')"));
    }

    private static void printTable(List<CsvPasswordEntry> entries, boolean show) {
        List<List<String>> rows = new ArrayList<>();
        int shown = 0;
        for (CsvPasswordEntry e : entries) {
            if (shown++ >= MAX_ROWS) {
                break;
            }
            rows.add(List.of(
                    e.name(),
                    e.username(),
                    show ? e.password() : mask(e.password()),
                    e.url()
            ));
        }
        TablePrinter.print(List.of("SITE", "USERNAME", show ? "PASSWORD" : "PASSWORD (скрыт)", "URL"), rows);
        if (entries.size() > MAX_ROWS) {
            System.out.println("... показаны первые " + MAX_ROWS + " из " + entries.size());
        }
    }

    private static String mask(String password) {
        if (password.isEmpty()) {
            return "(пусто)";
        }
        return "******** (длина " + password.length() + ")";
    }

    private static void printExportInstructions() {
        System.out.println("""
                Как получить CSV с паролями из Chrome:
                  1. Открой chrome://password-manager/settings
                  2. Нажми "Экспорт паролей" -> "Скачать файл .csv"
                  3. Подтверди учётной записью Windows (PIN/пароль/Hello)
                  4. Запусти: run.cmd passwords <путь\\к\\csv> [--show] [фильтр]
                """);
    }
}
