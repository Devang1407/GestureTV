package dev.gesturetv.receiver;

import android.accessibilityservice.AccessibilityService;
import android.view.accessibility.AccessibilityEvent;

/**
 * Optional fallback for Back and Home (global actions) when the TV's remote API
 * does not answer. Enabled by the user in Settings → Accessibility. It reads no
 * screen content and handles no events.
 */
public final class GestureAccessibilityService extends AccessibilityService {
    static volatile GestureAccessibilityService instance;

    @Override
    protected void onServiceConnected() {
        instance = this;
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {}

    @Override
    public void onInterrupt() {}

    @Override
    public void onDestroy() {
        instance = null;
        super.onDestroy();
    }
}
