package dev.gesturetv.receiver;

/**
 * How a receiver controls one kind of TV. Fire TV (local ADB) is the first
 * implementation; other TVs plug in here without touching the relay code.
 */
interface TvAdapter {
    /** Connects and verifies the control path. May block (e.g. first-time authorization). */
    void ensureReady() throws Exception;

    /** Sends one allowlisted command and returns the TV-side time in milliseconds. */
    long send(String command) throws Exception;

    /** Short machine-readable state for status messages, e.g. "connected", "adb_busy". */
    String state();

    /** Human-readable TV model, or null if unknown. */
    String model();

    /** Drops any held connections (called when idle). */
    void release();
}
