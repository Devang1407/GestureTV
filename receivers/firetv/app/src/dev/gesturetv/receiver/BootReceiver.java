package dev.gesturetv.receiver;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Starts the receiver after the TV boots, once it has been set up. */
public final class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (new Config(context).relayUrl() != null) ReceiverService.start(context);
    }
}
