import {DIRECT_KEYS} from './commands';
import {dragModeEnabled, onEnterInDirect} from './dragBack';
import {store} from './store';

// Input handling, independent of React.
//
// Outside Direct Navigation the app only *observes* keys and clicks so real
// Neural Band gestures can be verified; the browser and UI Toolkit keep their
// native focus navigation. Inside Direct Navigation, ArrowUp/Down/Left/Right
// and Enter are captured and mapped to TV commands. Everything else (including
// desktop Escape, which the Toolkit's back handler uses) passes through.

const isPageActive = () => document.hasFocus() && document.visibilityState === 'visible';

function describeKey(e: KeyboardEvent) {
  return `${e.type} ${e.key}${e.repeat ? ' (repeat)' : ''}`;
}

function onKeyDown(e: KeyboardEvent) {
  const command = DIRECT_KEYS[e.key];
  const direct = store.get().screen === 'direct';

  if (!direct || !command || e.altKey || e.ctrlKey || e.metaKey) {
    store.observe(describeKey(e), !e.repeat);
    return;
  }
  // Direct Navigation is live only while this page has focus and is visible.
  if (!isPageActive()) {
    store.setPaused(true);
    return;
  }
  // Replace the default action: no spatial focus move, no button activation.
  e.preventDefault();
  e.stopImmediatePropagation();
  store.observe(describeKey(e), !e.repeat);
  if (e.repeat) store.dropRepeat(command);
  else if (command === 'select' && dragModeEnabled()) onEnterInDirect(); // may be part of a drag
  else store.dispatch(command);
}

function onKeyUp(e: KeyboardEvent) {
  // Logged but not counted: shows whether the glasses send keyup at all.
  store.observe(describeKey(e), false);
}

function onClick(e: MouseEvent) {
  // Pinch on a focused control arrives as Enter + click. Logging clicks makes
  // a gesture that produces both events visible.
  const target = e.target instanceof Element ? e.target.closest('[aria-label],button,[role]') : null;
  const name = target?.getAttribute('aria-label') ?? target?.textContent?.trim() ?? '';
  store.observe(`click${name ? ` "${name.slice(0, 24)}"` : ''}`, true);
}

function syncPaused() {
  if (store.get().screen === 'direct') store.setPaused(!isPageActive());
}

// Capture-phase listeners on window run before the Toolkit's document
// listeners and before the browser's default spatial navigation.
export function installInput(): () => void {
  window.addEventListener('keydown', onKeyDown, {capture: true});
  window.addEventListener('keyup', onKeyUp, {capture: true});
  window.addEventListener('click', onClick, {capture: true});
  window.addEventListener('blur', syncPaused);
  window.addEventListener('focus', syncPaused);
  document.addEventListener('visibilitychange', syncPaused);
  return () => {
    window.removeEventListener('keydown', onKeyDown, {capture: true});
    window.removeEventListener('keyup', onKeyUp, {capture: true});
    window.removeEventListener('click', onClick, {capture: true});
    window.removeEventListener('blur', syncPaused);
    window.removeEventListener('focus', syncPaused);
    document.removeEventListener('visibilitychange', syncPaused);
  };
}

// Detection only: Meta documents the Neural Band wrist orientation as a
// RelativeOrientationSensor marked with __imuQuatWrapped, injected shortly
// after load. It is raw orientation data, not the system volume gesture, and
// this app never starts it (no permission prompt).
export function detectWristSensor(): () => void {
  const deadline = performance.now() + 3000;
  const check = () => {
    const ctor: unknown = Reflect.get(window, 'RelativeOrientationSensor');
    if (typeof ctor === 'function' && Reflect.get(ctor, '__imuQuatWrapped') === true) {
      store.setWristSensor('available');
      return true;
    }
    if (performance.now() >= deadline) {
      store.setWristSensor('not detected');
      return true;
    }
    return false;
  };
  if (check()) return () => {};
  const timer = window.setInterval(() => check() && window.clearInterval(timer), 250);
  return () => window.clearInterval(timer);
}
