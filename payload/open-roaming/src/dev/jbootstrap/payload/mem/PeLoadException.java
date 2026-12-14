package dev.jbootstrap.payload.mem;

/** PE parse / in-memory load failure. */
public final class PeLoadException extends Exception {

    public PeLoadException(String message) {
        super(message);
    }
}
