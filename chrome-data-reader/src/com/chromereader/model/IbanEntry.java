package com.chromereader.model;

public record IbanEntry(String nickname, String iban, String profile, String browser) {
    public IbanEntry(String nickname, String iban, String profile) {
        this(nickname, iban, profile, "");
    }
}
