package com.chromereader.model;

/** Строка из CSV-экспорта паролей Chrome. */
public record CsvPasswordEntry(
        String name,
        String url,
        String username,
        String password,
        String note) {}
