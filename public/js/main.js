import { createRemoteClient } from './remote-client.js';
import { createKeyboardInput } from './input/keyboard.js';
import { createButtonInput } from './input/buttons.js';

const $ = (id) => document.getElementById(id);
const client = createRemoteClient();
const labels = new Map();

// ---- Direct navigation mode -------------------------------------------------

let direct = false;
const toggle = $('direct-toggle');

function setDirect(on, reason) {
  direct = on;
  keyboard.reset();
  toggle.setAttribute('aria-pressed', String(on));
  $('direct-title').textContent = `Direct navigation: ${on ? 'ON' : 'OFF'}`;
  $('direct-hint').textContent = on
    ? 'Arrow keys and Enter now control the TV. Esc, click here, or leave the page to stop.'
    : reason || 'Click to let Arrow keys and Enter control the TV';
  // Drop focus so Enter can never also activate a focused button.
  if (on && document.activeElement instanceof HTMLElement) document.activeElement.blur();
}

// Keyboard control is live only while the mode is on AND this page has focus.
const isDirectActive = () => direct && document.hasFocus() && document.visibilityState === 'visible';

const keyboard = createKeyboardInput({
  isActive: isDirectActive,
  onCommand: handleCommand,
  onExit: () => setDirect(false, 'Stopped with Esc'),
});

toggle.addEventListener('click', () => setDirect(!direct));
window.addEventListener('blur', () => direct && setDirect(false, 'Stopped: page lost focus. Click to resume.'));
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' && direct) setDirect(false, 'Stopped: page was hidden. Click to resume.');
});
window.addEventListener('pagehide', () => setDirect(false));

createButtonInput({ root: document.querySelector('.remote'), onCommand: handleCommand });

// ---- Command feedback -------------------------------------------------------

const fmtMs = (ms) => (typeof ms === 'number' ? `${Math.round(ms)} ms` : '–');

function flash(command, cls) {
  const el = document.querySelector(`[data-command="${command}"]`);
  if (!el) return;
  el.classList.remove('flash', 'fail');
  el.classList.add(cls);
  setTimeout(() => el.classList.remove(cls), 160);
}

function logLine(text, isError) {
  const li = document.createElement('li');
  li.textContent = `${new Date().toLocaleTimeString()}  ${text}`;
  if (isError) li.className = 'err';
  const log = $('log');
  log.prepend(li);
  while (log.children.length > 8) log.lastChild.remove();
}

async function handleCommand(command, source) {
  const result = await client.send(command, source);
  if (result.local) return; // accidental duplicate, dropped before sending
  const label = labels.get(command) || command;
  if (result.ok) {
    flash(command, 'flash');
    $('m-last').textContent = label;
    $('m-adb').textContent = fmtMs(result.latencyMs);
    $('m-rtt').textContent = fmtMs(result.rttMs);
    logLine(`${label.padEnd(11)} adb ${fmtMs(result.latencyMs)} · rtt ${fmtMs(result.rttMs)} · ${source}`);
  } else {
    flash(command, 'fail');
    logLine(`${label}: ${result.error}${result.message ? ` (${result.message})` : ''}`, true);
  }
}

// ---- Status -----------------------------------------------------------------

function renderStatus(s) {
  const t = s.target;
  const pill = $('conn');
  pill.dataset.state = t.state;
  pill.textContent = { connected: 'Connected', connecting: 'Connecting…', disconnected: 'Disconnected' }[t.state] || t.state;
  pill.title = t.error || '';

  const modes = Object.values(t.commandModes || {});
  const injection = modes.length === 0 ? ''
    : modes.every((m) => m === 'evdev') ? ' · fast evdev injection'
    : modes.some((m) => m === 'evdev') ? ' · mixed injection'
    : ' · input keyevent fallback (slow)';
  $('device').textContent = t.state === 'connected'
    ? `${t.model} · ${t.fireOs} · ${t.address}${injection}`
    : `Fire TV ${t.address}${t.error ? ` · ${t.error}` : ''}`;
  $('m-avg').textContent = fmtMs(s.dispatch.avgLatencyMs);
}

async function pollStatus() {
  if (document.visibilityState === 'visible') {
    try {
      renderStatus(await client.status());
    } catch {
      const pill = $('conn');
      pill.dataset.state = 'offline';
      pill.textContent = 'Bridge offline';
    }
  }
  setTimeout(pollStatus, 2000);
}

client.status().then((s) => {
  client.setCommandList(s.commands);
  for (const c of s.commands) labels.set(c.name, c.label);
}).catch(() => {});
pollStatus();
