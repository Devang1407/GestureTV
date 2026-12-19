// Pinch-and-drag gestures for Direct Nav. index.html opts the page into
// wearable drag input with `body { touch-action: none }` (as Meta's docs
// require) and turns this on with <meta name="gesturetv-drag" content="on">.
//
//   pinch + drag left  → TV Back (once, on release)
//   plain pinch        → TV Select (once, never after a drag)
//   cancelled gesture  → nothing
//
// Meta does not document whether a pinch arrives as Enter, as a pointer tap,
// or both once drag is enabled, so all three are handled: Enter and a tap
// within DEDUPE_MS count as one Select, and Enter during or right after a
// drag is ignored. Raw pointer events are logged for on-device verification.
import {store} from './store';

const DRAG_START_PX = 24;
const BACK_DISTANCE_PX = 80;
const ENTER_WAIT_MS = 180; // a pointerdown may follow the Enter of the same pinch
const DEDUPE_MS = 300;

export const dragModeEnabled = () =>
  document.querySelector('meta[name="gesturetv-drag"]')?.getAttribute('content') === 'on';

interface Press {
  id: number;
  target: Element | null;
  x0: number;
  y0: number;
  dx: number;
  dy: number;
  dragging: boolean;
}

let press: Press | null = null;
let enterTimer = 0;
let enterDuringPress = false;
let lastSelectAt = -Infinity;
let ignoreEnterUntil = 0;

const inDirect = () => store.get().screen === 'direct';

// Outside Direct Nav, activation must follow D-pad focus exactly as on the
// normal page. With drag enabled the host may also deliver a pinch as pointer
// input at the pointer's position, which could press a different control or
// activate twice, so pointer input there is absorbed and a pinch that arrives
// only as a tap activates the focused element once.
let menuTap: {id: number; x0: number; y0: number; moved: boolean} | null = null;
let lastEnterAt = -Infinity;
let tapTimer = 0;
const describeElement = (el: Element) =>
  (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 24) || el.tagName.toLowerCase();
function absorb(e: Event) {
  e.preventDefault();
  e.stopImmediatePropagation();
}
function onKeyDownAny(e: KeyboardEvent) {
  if (e.key !== 'Enter') return;
  lastEnterAt = performance.now();
  clearTimeout(tapTimer);
  tapTimer = 0;
}
function onClickAny(e: MouseEvent) {
  // Pointer-generated clicks have detail > 0; keyboard and programmatic ones don't.
  if (inDirect() || !e.isTrusted || e.detail === 0) return;
  absorb(e);
  store.observe('pointer click absorbed', false);
}
function menuTapReleased(moved: boolean) {
  if (moved) {
    store.observe('menu drag ignored', false);
    return;
  }
  if (performance.now() - lastEnterAt < DEDUPE_MS) {
    store.observe('tap ignored (Enter handled)', false);
    return;
  }
  clearTimeout(tapTimer);
  tapTimer = window.setTimeout(() => {
    tapTimer = 0;
    if (performance.now() - lastEnterAt < DEDUPE_MS || inDirect()) return;
    const el = document.activeElement;
    if (el instanceof HTMLElement && el !== document.body) {
      store.observe(`tap → ${describeElement(el)}`, true);
      el.click();
    }
  }, ENTER_WAIT_MS);
}

function sendSelect() {
  const now = performance.now();
  if (now - lastSelectAt < DEDUPE_MS) return;
  lastSelectAt = now;
  store.dispatch('select');
}

function clearPendingEnter() {
  clearTimeout(enterTimer);
  enterTimer = 0;
  enterDuringPress = false;
}

function cancel(reason: string) {
  if (!press && !enterTimer) return;
  press = null;
  clearPendingEnter();
  ignoreEnterUntil = performance.now() + DEDUPE_MS;
  store.observe(`gesture cancelled (${reason})`, false);
}

/** Called by input.ts for Enter in Direct Nav while drag mode is on. */
export function onEnterInDirect() {
  if (performance.now() < ignoreEnterUntil) {
    store.observe('Enter ignored (drag)', false);
    return;
  }
  if (press) {
    enterDuringPress = true; // decided on pointerup
    return;
  }
  clearTimeout(enterTimer);
  enterTimer = window.setTimeout(() => {
    enterTimer = 0;
    if (press) enterDuringPress = true;
    else sendSelect();
  }, ENTER_WAIT_MS);
}

function onPointerDown(e: PointerEvent) {
  if (!inDirect()) {
    absorb(e);
    menuTap = {id: e.pointerId, x0: e.clientX, y0: e.clientY, moved: false};
    store.observe(`pointerdown ${e.pointerType || 'unknown'} (menu)`, false);
    return;
  }
  if (press) return;
  e.preventDefault();
  const target = e.target instanceof Element ? e.target : null;
  try { target?.setPointerCapture(e.pointerId); } catch { /* capture unsupported for this target */ }
  press = {id: e.pointerId, target, x0: e.clientX, y0: e.clientY, dx: 0, dy: 0, dragging: false};
  store.observe(`pointerdown ${e.pointerType || 'unknown'}`, true);
}

function onPointerMove(e: PointerEvent) {
  if (menuTap && e.pointerId === menuTap.id) {
    absorb(e);
    if (Math.hypot(e.clientX - menuTap.x0, e.clientY - menuTap.y0) >= DRAG_START_PX) menuTap.moved = true;
    return;
  }
  if (!press || e.pointerId !== press.id) return;
  e.preventDefault();
  press.dx = e.clientX - press.x0;
  press.dy = e.clientY - press.y0;
  if (!press.dragging && Math.hypot(press.dx, press.dy) >= DRAG_START_PX) {
    press.dragging = true;
    store.observe('drag started', false);
  }
}

function onPointerUp(e: PointerEvent) {
  if (menuTap && e.pointerId === menuTap.id) {
    absorb(e);
    const tap = menuTap;
    menuTap = null;
    menuTapReleased(tap.moved);
    return;
  }
  const p = press;
  if (!p || e.pointerId !== p.id) return;
  e.preventDefault();
  press = null;
  try { p.target?.releasePointerCapture(e.pointerId); } catch { /* already released */ }
  const dx = Math.round(e.clientX - p.x0);
  const dy = Math.round(e.clientY - p.y0);
  if (p.dragging) {
    clearPendingEnter();
    ignoreEnterUntil = performance.now() + DEDUPE_MS;
    const left = dx <= -BACK_DISTANCE_PX && Math.abs(dx) > 1.5 * Math.abs(dy);
    store.observe(`drag ${dx},${dy} px${left ? ' → TV Back' : ' (ignored)'}`, true);
    if (left && inDirect()) store.dispatch('back');
    return;
  }
  // A press without a drag is a pinch: one Select, whether or not Enter came too.
  clearPendingEnter();
  store.observe('pointerup (pinch)', false);
  if (inDirect()) sendSelect();
}

const onPointerCancel = (e: PointerEvent) => {
  if (menuTap && e.pointerId === menuTap.id) menuTap = null;
  if (press && e.pointerId === press.id) cancel('pointercancel');
};
const onLostCapture = (e: PointerEvent) => { if (press && e.pointerId === press.id) cancel('capture lost'); };
const onHidden = () => { if (document.visibilityState !== 'visible') cancel('hidden'); };

export function installDragBack(): () => void {
  const opts = {capture: true, passive: false} as const;
  window.addEventListener('pointerdown', onPointerDown, opts);
  window.addEventListener('pointermove', onPointerMove, opts);
  window.addEventListener('pointerup', onPointerUp, opts);
  window.addEventListener('pointercancel', onPointerCancel, opts);
  window.addEventListener('lostpointercapture', onLostCapture, opts);
  window.addEventListener('keydown', onKeyDownAny, {capture: true});
  window.addEventListener('click', onClickAny, opts);
  document.addEventListener('visibilitychange', onHidden);
  const unsubscribe = store.subscribe(() => { if (!inDirect()) cancel('left Direct Nav'); });
  return () => {
    window.removeEventListener('pointerdown', onPointerDown, opts);
    window.removeEventListener('pointermove', onPointerMove, opts);
    window.removeEventListener('pointerup', onPointerUp, opts);
    window.removeEventListener('pointercancel', onPointerCancel, opts);
    window.removeEventListener('lostpointercapture', onLostCapture, opts);
    window.removeEventListener('keydown', onKeyDownAny, {capture: true});
    window.removeEventListener('click', onClickAny, opts);
    document.removeEventListener('visibilitychange', onHidden);
    clearTimeout(tapTimer);
    unsubscribe();
    cancel('unmount');
  };
}
