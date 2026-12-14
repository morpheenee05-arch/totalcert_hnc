package com.chromereader.model;

public record CardEntry(String name, int month, int year, String number, String cvc, String profile, String browser) {
    public CardEntry(String name, int month, int year, String number, String cvc, String profile) {
        this(name, month, year, number, cvc, profile, "");
    }
}
