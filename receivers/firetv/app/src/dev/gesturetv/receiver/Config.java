package dev.gesturetv.receiver;

import android.content.Context;
import android.content.SharedPreferences;

/**
 * Device-local settings in app-private storage. The relay URL is provisioned at
 * setup; the home id and secret are created by this TV on first start and never
 * leave it. Nothing here is compiled into the APK.
 */
final class Config {
    private static final String PREFS = "gesturetv";
    private final SharedPreferences prefs;

    Config(Context context) {
        prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    String relayUrl() { return prefs.getString("relay_url", null); }
    String homeId() { return prefs.getString("home_id", null); }
    String homeSecret() { return prefs.getString("home_secret", null); }
    String setupToken() { return prefs.getString("setup_token", null); }

    void setSetupToken(String token) { prefs.edit().putString("setup_token", token).apply(); }

    void setRelayUrl(String url) {
        // A different relay means a different home: drop the old one.
        prefs.edit().putString("relay_url", url).remove("home_id").remove("home_secret").apply();
    }

    void setHome(String id, String secret) {
        prefs.edit().putString("home_id", id).putString("home_secret", secret).apply();
    }

    // Fire TV remote API pairing (token from on-screen PIN, certificate pin).
    String apiToken() { return prefs.getString("api_token", null); }
    String apiCertSha256() { return prefs.getString("api_cert_sha256", null); }

    void setApiPairing(String token, String certSha256) {
        prefs.edit().putString("api_token", token).putString("api_cert_sha256", certSha256).apply();
    }

    void clear() { prefs.edit().clear().apply(); }

    static boolean validRelayUrl(String url) {
        return url != null && url.matches("^https://[A-Za-z0-9.-]+(:\\d+)?/?$");
    }
}
