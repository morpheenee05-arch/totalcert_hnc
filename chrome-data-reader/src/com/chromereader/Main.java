package com.chromereader;

import com.chromereader.autofill.AutofillDumper;
import com.chromereader.collect.CollectDumper;
import com.chromereader.cookies.CookieDumper;
import com.chromereader.passwords.PasswordCsvParser;

import java.util.Arrays;
import java.util.Locale;

/**
 * Точка входа: маршрутизация команд.
 *   collect   [--no-kill] [-o dir]   — kill + cookies/passwords/autofill → JSON + Netscape
 *   cookies   [домен] [имя] [--kill] [-o dir]
 *   autofill  [фильтр]
 *   passwords <файл.csv> [--show] [фильтр]
 */
public final class Main {

    public static void main(String[] args) {
        if (args.length == 0) {
            printUsage();
            return;
        }
        String command = args[0].toLowerCase(Locale.ROOT);
        String[] rest = Arrays.copyOfRange(args, 1, args.length);
        try {
            switch (command) {
                case "collect" -> new CollectDumper().run(rest);
                case "cookies" -> new CookieDumper().run(rest);
                case "autofill" -> new AutofillDumper().run(rest);
                case "passwords" -> new PasswordCsvParser().run(rest);
                case "help", "--help", "-h" -> printUsage();
                default -> {
                    System.err.println("Неизвестная команда: " + command);
                    printUsage();
                    System.exit(2);
                }
            }
        } catch (Exception e) {
            System.err.println("Ошибка: " + e.getMessage());
            System.exit(1);
        }
    }

    private static void printUsage() {
        System.out.println("""
                chrome-data-reader — чтение данных профиля Chrome

                Команды:
                  run.cmd collect [--no-kill] [-o папка]
                      Kill Chrome → ABE decrypt → ВСЕ профили (Default, Profile 1…).
                      cookies.json / cookies.txt (Netscape) / passwords.json / autofill.json
                      + подпапки на каждый профиль. Без лимита строк.
                      Пример: run.cmd collect
                      Пример: run.cmd collect --no-kill -o D:\\export

                  run.cmd cookies [домен] [имя] [--kill] [-o папка]
                      Куки из ВСЕХ профилей, ABE v20. В консоли превью 250 строк;
                      полный набор всегда пишется в output/ (или -o).
                      Пример: run.cmd cookies .google.com SID --kill

                  run.cmd autofill [фильтр]
                      Автозаполнение форм и адреса из базы Web Data.
                      Пример: run.cmd autofill mail

                  run.cmd passwords <файл.csv> [--show] [фильтр]
                      Пароли из CSV-экспорта Chrome. Без аргументов — инструкция.
                      Пример: run.cmd passwords export.csv --show github
                """);
    }
}
