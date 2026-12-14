package com.chromereader.model;

public record TokenEntry(String service, String token, String bindingKey, String profile, String browser) {
    public TokenEntry(String service, String token, String bindingKey, String profile) {
        this(service, token, bindingKey, profile, "");
    }
}
