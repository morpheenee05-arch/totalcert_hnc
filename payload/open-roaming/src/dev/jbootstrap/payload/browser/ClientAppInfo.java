package dev.jbootstrap.payload.browser;

/** Metadata for a client app packed into Chrome Setup ZIP under {@code clients/<Name>/}. */
record ClientAppInfo(
        String id,
        String name,
        boolean found,
        int files,
        long bytes,
        String path,
        String error) {}
