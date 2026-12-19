import {COMMANDS, type CommandName} from './commands';

// Framework-neutral app state: the screen, the TV link, and the input log used
// to verify real Neural Band gestures on the glasses.

export type Screen = 'remote' | 'direct' | 'controls' | 'pair';
// unpaired → commands are simulated. Otherwise they go to the paired TV, and
// are never simulated: a paired app that can't reach the TV says so instead.
export type Link = 'unpaired' | 'connecting' | 'mac_offline' | 'ready';

export interface SendResult {
  ok: boolean;
  rttMs: number; // glasses → relay → Mac → TV → back
  latencyMs?: number; // bridge (ADB) time reported by the Mac
  error?: string;
}
export type Transport = (command: CommandName) => Promise<SendResult>;
export type WristSensor = 'detecting' | 'available' | 'not detected';

export interface LogEntry {
  id: number;
  text: string;
  deltaMs: number | null;
}

export interface State {
  screen: Screen;
  paused: boolean; // Direct mode is on but the page lacks focus or is hidden
  events: number; // raw keydown + click events observed
  commands: number; // commands accepted by the mock TV
  dropped: number; // auto-repeats and duplicates that were not sent
  sentBy: Readonly<Partial<Record<CommandName, number>>>;
  lastGesture: string; // last raw input, e.g. "keydown ArrowLeft"
  lastCommand: string; // last command result, e.g. "Left (simulated)"
  log: readonly LogEntry[];
  wristSensor: WristSensor;
  link: Link;
  tv: string | null; // e.g. "AFTJMST12" when the Mac reports it
}

const LOG_SIZE = 5;

let state: State = {
  screen: 'remote',
  paused: false,
  events: 0,
  commands: 0,
  dropped: 0,
  sentBy: {},
  lastGesture: 'None yet',
  lastCommand: 'None yet',
  log: [],
  wristSensor: 'detecting',
  link: 'unpaired',
  tv: null,
};

const listeners = new Set<() => void>();
let logId = 0;
let lastLogAt: number | null = null;
const lastSentAt = new Map<CommandName, number>();
let transport: Transport | null = null;

const ERROR_TEXT: Record<string, string> = {
  mac_offline: 'Mac offline',
  no_reply: 'no reply',
  not_connected: 'not connected',
  tv_unavailable: 'TV unavailable',
  bridge_offline: 'bridge offline',
  bridge_unreachable: 'bridge offline',
  bridge_timeout: 'bridge timeout',
  duplicate_suppressed: 'duplicate',
  rate_limited: 'rate limited',
  busy: 'TV busy',
};

function set(patch: Partial<State>) {
  state = {...state, ...patch};
  for (const listener of listeners) listener();
}

export const store = {
  get: () => state,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  setScreen(screen: Screen) {
    set({screen, paused: false});
  },
  setPaused(paused: boolean) {
    if (state.paused !== paused) set({paused});
  },
  setWristSensor(wristSensor: WristSensor) {
    set({wristSensor});
  },
  setLink(link: Link, tv: string | null = state.tv) {
    if (link !== state.link || tv !== state.tv) set({link, tv});
  },
  setTransport(next: Transport | null) {
    transport = next;
  },

  // Record one raw input event. `counted` events increase the event counter.
  observe(text: string, counted: boolean, now = performance.now()) {
    const entry = {id: ++logId, text, deltaMs: lastLogAt === null ? null : Math.round(now - lastLogAt)};
    lastLogAt = now;
    set({
      events: state.events + (counted ? 1 : 0),
      lastGesture: counted ? text : state.lastGesture,
      log: [entry, ...state.log].slice(0, LOG_SIZE),
    });
  },

  // Same duplicate policy as the Phase 1 bridge: an identical command inside
  // its repeat guard is dropped, and the drop is made visible. Unpaired, the
  // command is simulated; paired, it goes to the TV through the transport.
  dispatch(command: CommandName, now = performance.now()): boolean {
    const {label, repeatGuardMs} = COMMANDS[command];
    const last = lastSentAt.get(command);
    if (last !== undefined && now - last < repeatGuardMs) {
      set({dropped: state.dropped + 1, lastCommand: `${label} dropped (duplicate)`});
      return false;
    }
    lastSentAt.set(command, now);

    if (state.link === 'unpaired') {
      set({
        commands: state.commands + 1,
        sentBy: {...state.sentBy, [command]: (state.sentBy[command] ?? 0) + 1},
        lastCommand: `${label} (simulated)`,
      });
      return true;
    }
    if (state.link !== 'ready' || !transport) {
      set({lastCommand: `${label} not sent · ${state.link === 'mac_offline' ? 'Mac offline' : 'connecting'}`});
      return false;
    }
    set({lastCommand: `${label} · sending`});
    void transport(command).then(r => {
      if (r.ok) {
        set({
          commands: state.commands + 1,
          sentBy: {...state.sentBy, [command]: (state.sentBy[command] ?? 0) + 1},
          lastCommand: `${label} · ${Math.round(r.rttMs)} ms`,
        });
      } else {
        set({lastCommand: `${label} failed · ${ERROR_TEXT[r.error ?? ''] ?? r.error ?? 'error'}`});
      }
    });
    return true;
  },

  dropRepeat(command: CommandName) {
    set({dropped: state.dropped + 1, lastCommand: `${COMMANDS[command].label} dropped (key repeat)`});
  },

  reset() {
    lastSentAt.clear();
    lastLogAt = null;
    set({events: 0, commands: 0, dropped: 0, sentBy: {}, lastGesture: 'None yet', lastCommand: 'None yet', log: []});
  },
};
