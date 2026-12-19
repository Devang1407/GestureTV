package dev.gesturetv.receiver;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * Setup hooks used over ADB by the installer (PROVISION, API_PAIR_*, PAIRING_CODE,
 * DEVICES, REVOKE_DEVICE, REVOKE_DEVICES, RESET):
 *   am broadcast -n dev.gesturetv.receiver/.ProvisionReceiver \
 *     -a dev.gesturetv.receiver.PROVISION --es relay_url https://... --es setup_token T -f 32
 * Only the relay URL and the deployment's setup token are provisioned; the
 * home secret is created by the TV and never leaves it. The manifest restricts
 * senders to holders of android.permission.DUMP (the ADB shell and system),
 * so other apps on the TV cannot repoint the receiver.
 */
public final class ProvisionReceiver extends BroadcastReceiver {
    static final String PROVISION = "dev.gesturetv.receiver.PROVISION";
    static final String RESET = "dev.gesturetv.receiver.RESET";
    static final String PAIRING_CODE = "dev.gesturetv.receiver.PAIRING_CODE";
    static final String API_PAIR_START = "dev.gesturetv.receiver.API_PAIR_START";
    static final String API_PAIR_VERIFY = "dev.gesturetv.receiver.API_PAIR_VERIFY";
    static final String DEVICES = "dev.gesturetv.receiver.DEVICES";
    static final String REVOKE_DEVICE = "dev.gesturetv.receiver.REVOKE_DEVICE";
    static final String REVOKE_DEVICES = "dev.gesturetv.receiver.REVOKE_DEVICES";

    @Override
    public void onReceive(Context context, Intent intent) {
        Config config = new Config(context);
        if (RESET.equals(intent.getAction())) {
            // Delete the relay home first so its paired glasses stop working too.
            PendingResult result = goAsync();
            new Thread(() -> {
                try {
                    retireHome(context, config);
                    config.clear();
                    result.setResultData("reset");
                } finally {
                    result.finish();
                }
            }).start();
            return;
        }
        if (PAIRING_CODE.equals(intent.getAction())) {
            // Lets the setup tool show a pairing code on the computer (ADB shell only).
            PendingResult result = goAsync();
            new Thread(() -> {
                try {
                    result.setResultData(ReceiverService.requestPairingCode(context).getString("code"));
                } catch (Exception e) {
                    result.setResultData("error: " + e.getMessage());
                } finally {
                    result.finish();
                }
            }).start();
            return;
        }
        if (API_PAIR_START.equals(intent.getAction()) || API_PAIR_VERIFY.equals(intent.getAction())) {
            // Pair with the TV's remote API: START shows a PIN on screen; VERIFY
            // exchanges it for a token kept in this app's private storage.
            final boolean start = API_PAIR_START.equals(intent.getAction());
            final String pin = intent.getStringExtra("pin");
            PendingResult result = goAsync();
            new Thread(() -> {
                try {
                    result.setResultData(start ? apiPairStart() : apiPairVerify(config, pin));
                } catch (Exception e) {
                    result.setResultData("error: " + e.getMessage());
                } finally {
                    result.finish();
                }
            }).start();
            return;
        }
        if (DEVICES.equals(intent.getAction()) || REVOKE_DEVICE.equals(intent.getAction()) || REVOKE_DEVICES.equals(intent.getAction())) {
            final String action = intent.getAction();
            final String id = intent.getStringExtra("id");
            PendingResult result = goAsync();
            new Thread(() -> {
                try {
                    if (DEVICES.equals(action)) {
                        result.setResultData(ReceiverService.homeRequest(context, "GET", "/devices").getJSONArray("devices").toString());
                    } else if (REVOKE_DEVICE.equals(action)) {
                        if (id == null || !id.matches("[A-Za-z0-9_-]{8}")) throw new IllegalArgumentException("id must be 8 characters");
                        ReceiverService.homeRequest(context, "POST", "/devices/" + id + "/revoke");
                        result.setResultData("revoked");
                    } else {
                        ReceiverService.homeRequest(context, "POST", "/revoke-devices");
                        result.setResultData("revoked_all");
                    }
                } catch (Exception e) {
                    result.setResultData("error: " + e.getMessage());
                } finally {
                    result.finish();
                }
            }).start();
            return;
        }
        if (!PROVISION.equals(intent.getAction())) return;
        String url = intent.getStringExtra("relay_url");
        String setupToken = intent.getStringExtra("setup_token");
        if (!Config.validRelayUrl(url)) {
            setResultData("invalid relay_url");
            return;
        }
        if (setupToken != null && !setupToken.matches("[A-Za-z0-9_-]{20,100}")) {
            setResultData("invalid setup_token");
            return;
        }
        final String normalized = url.replaceAll("/$", "");
        PendingResult result = goAsync();
        new Thread(() -> {
            try {
                if (setupToken != null) config.setSetupToken(setupToken);
                if (!normalized.equals(config.relayUrl())) {
                    retireHome(context, config);
                    config.setRelayUrl(normalized);
                    ReceiverService.reconnect(context);
                } else {
                    ReceiverService.start(context);
                }
                result.setResultData("ok");
            } finally {
                result.finish();
            }
        }).start();
    }

    /**
     * Before switching relays, remove the old home so no paired device or
     * leftover credential keeps working there. Older relays without home
     * deletion get all their devices revoked instead. Best effort.
     */
    private static void retireHome(Context context, Config config) {
        if (config.homeId() == null) return;
        try {
            ReceiverService.homeRequest(context, "DELETE", "");
        } catch (Exception deleteFailed) {
            try {
                ReceiverService.homeRequest(context, "POST", "/revoke-devices");
            } catch (Exception ignored) {
                // Old relay unreachable: its credentials are dropped locally anyway.
            }
        }
    }

    private static String apiPairStart() throws Exception {
        NativeRemoteApi.wake();
        NativeRemoteApi.Result r = new NativeRemoteApi(null, null).displayPin();
        return r.status == 200 ? "pin_shown" : "error: HTTP " + r.status;
    }

    private static String apiPairVerify(Config config, String pin) throws Exception {
        if (pin == null || !pin.matches("\\d{4,8}")) return "error: pin must be 4-8 digits";
        for (int attempt = 0; attempt < 3; attempt++) {
            NativeRemoteApi.Result r = new NativeRemoteApi(null, null).verifyPin(pin);
            String token = r.body.optString("description", "");
            if (r.status == 200 && !token.isEmpty() && !"OK".equals(token) && r.fingerprint != null) {
                config.setApiPairing(token, r.fingerprint);
                return "paired";
            }
            if (r.status != 200) return "error: HTTP " + r.status;
            Thread.sleep(1000); // "OK" means not ready yet
        }
        return "error: no token issued";
    }
}
