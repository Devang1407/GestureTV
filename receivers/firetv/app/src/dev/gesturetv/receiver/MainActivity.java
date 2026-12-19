package dev.gesturetv.receiver;

import android.app.Activity;
import android.graphics.Color;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.TypedValue;
import android.view.Gravity;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/** On-TV status screen with a button that shows an 8-digit pairing code for the glasses. */
public final class MainActivity extends Activity {
    private final Handler ui = new Handler(Looper.getMainLooper());
    private TextView status;
    private TextView code;
    private final Runnable refresh = new Runnable() {
        @Override
        public void run() {
            status.setText("Relay: " + ReceiverService.relayStatus
                    + "\nTV control: " + ReceiverService.tvStatus
                    + "\nLast command: " + ReceiverService.lastCommand);
            ui.postDelayed(this, 1000);
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        ReceiverService.start(this);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER);
        root.setBackgroundColor(Color.BLACK);
        int pad = dp(48);
        root.setPadding(pad, pad, pad, pad);

        TextView title = text(32, Color.WHITE);
        title.setText("GestureTV Receiver");
        status = text(20, Color.LTGRAY);
        code = text(56, Color.WHITE);
        TextView hint = text(18, Color.GRAY);
        hint.setText("On the glasses: GestureTV → Pair TV → enter the code.\nThis app keeps running in the background.");

        Button pair = new Button(this);
        pair.setText("Show pairing code");
        pair.setOnClickListener(v -> showPairingCode());
        Button unpair = new Button(this);
        unpair.setText("Unpair all glasses");
        unpair.setOnClickListener(v -> unpairAll());

        root.addView(title);
        root.addView(status);
        root.addView(pair);
        root.addView(unpair);
        root.addView(code);
        root.addView(hint);
        setContentView(root);
        pair.requestFocus();
    }

    @Override
    protected void onResume() {
        super.onResume();
        ui.post(refresh);
    }

    @Override
    protected void onPause() {
        ui.removeCallbacks(refresh);
        super.onPause();
    }

    private void showPairingCode() {
        code.setText("…");
        new Thread(() -> {
            String shown;
            try {
                JSONObject r = ReceiverService.requestPairingCode(this);
                String c = r.getString("code");
                String until = new SimpleDateFormat("HH:mm", Locale.US).format(new Date(r.getLong("expiresAt")));
                shown = c.substring(0, 4) + " " + c.substring(4) + "\nvalid until " + until + ", single use";
            } catch (Exception e) {
                shown = "Could not get a code: " + e.getMessage();
            }
            String finalShown = shown;
            ui.post(() -> code.setText(finalShown));
        }).start();
    }

    private void unpairAll() {
        code.setText("…");
        new Thread(() -> {
            String shown;
            try {
                ReceiverService.homeRequest(this, "POST", "/revoke-devices");
                shown = "All glasses unpaired.\nPair again with Show pairing code.";
            } catch (Exception e) {
                shown = "Could not unpair: " + e.getMessage();
            }
            String finalShown = shown;
            ui.post(() -> code.setText(finalShown));
        }).start();
    }

    private TextView text(int sp, int color) {
        TextView t = new TextView(this);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        t.setTextColor(color);
        t.setGravity(Gravity.CENTER);
        t.setPadding(0, dp(8), 0, dp(8));
        return t;
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }
}
