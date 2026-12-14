package com.chromereader.model;

public record PasswordEntry(
        String url, String username, String password, boolean encrypted, String note,
        String profile, String browser) {

    public PasswordEntry(String url, String username, String password, boolean encrypted, String note) {
        this(url, username, password, encrypted, note, "", "");
    }

    public PasswordEntry(String url, String username, String password, boolean encrypted, String note, String profile) {
        this(url, username, password, encrypted, note, profile, "");
    }
}
