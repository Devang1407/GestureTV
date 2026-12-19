# GestureTV

Control a **Fire TV** with **Meta Ray-Ban Display** glasses and the **Meta Neural Band**: swipe to move, pinch to select, and pinch and drag left for TV Back. Once set up, it needs no computer or phone running.

```
Meta Ray-Ban Display ──wss──▶ your Cloudflare Worker ◀──wss── GestureTV Receiver app (on the Fire TV)
 (GestureTV web app)          app + relay, free plan                 └─ TV's local remote-control service
```

- **Self-hosted:** each user deploys the glasses web app and the relay as **one Cloudflare Worker on their own free account**. There is no shared server and no separate web host.
- **The TV side** is a small Android app (`receivers/firetv/`, about 41 KB, no libraries; signed release APK with published SHA-256, see [RELEASE.md](RELEASE.md)) that connects *out* to your Worker. Nothing in your home accepts incoming connections, and there's no port forwarding.
- **Fallback:** a computer running the original ADB bridge (`src/` + `receivers/mac-bridge/`) can act as the receiver instead.

> **Status: experimental developer release.** It has been tested end to end on one setup only (below). Expect rough edges on other TVs. GestureTV is not affiliated with Meta or Amazon. Meta, Ray-Ban, Fire TV and Amazon are trademarks of their respective owners.

### Tested configuration

| Component | Tested |
|---|---|
| TV | Insignia Fire TV Edition (model AFTJMST12), **Fire OS 6.7.0.8** (Android 7.1.2) |
| Glasses | Meta Ray-Ban Display with the Meta Neural Band, glasses software v131+ (Chromium 156 web runtime) |
| Receiver | GestureTV Receiver 0.2.0 |
| Relay | Cloudflare Workers Free plan, Wrangler 4.30.0, Node.js 22.14 |

Acceptance test: setup from a fresh clone; all gestures with the setup computer powered off; automatic reconnection after restarting the TV and the glasses; revoking paired glasses.

### Known limitations
- **Fire TV only**, and only Fire OS 6.7 has been tested. D-pad, Select, Back and Home use the TV's undocumented local remote-control service, which Amazon could change in an update.
- **Meta requirements:** adding a web app by URL needs glasses software v131+ and a Meta account aged 18+. Apps added by URL aren't reviewed by Meta, and the glasses mark them accordingly.
- **Setup needs a computer** with `adb` and ADB debugging on the TV (only during setup).
- **Each glasses shortcut pairs separately**; there's no account system and nothing is synced.
- **No volume gesture from the glasses' own volume control**; use the TV controls screen.
- See [SECURITY.md](SECURITY.md) for the security model and its limitations.

## Gestures (glasses → TV)

| On the glasses | Main menu | Direct nav (TV control) |
|---|---|---|
| Swipe up/down/left/right | moves focus in the app | **TV D-pad** |
| Index-finger pinch | activates the focused button | **TV Select** |
| Pinch and drag left | n/a | **TV Back** |
| System Back gesture | leaves GestureTV | returns to the main menu |

**TV controls** has selectable rows for Volume up and down, Play/Pause, TV Home and TV Back.

## Quick start

You need:
- a computer with Node.js 22.14 or newer, `git` and `adb` (Android platform-tools), for setup only;
- a free Cloudflare account;
- a Fire TV with **ADB debugging** enabled (Developer options);
- Meta Ray-Ban Display glasses with software v131 or later.

```sh
git clone https://github.com/Devang1407/GestureTV.git && cd GestureTV
npx --yes wrangler@4.30.0 login                 # once, opens a browser
node scripts/setup.mjs check                     # prerequisites
node scripts/setup.mjs deploy                    # app + relay → https://gesturetv.<you>.workers.dev (+ setup token)
node scripts/setup.mjs tv --tv <TV IP address>   # download + verify the APK, install, provision (enter the PIN shown on the TV)
node scripts/setup.mjs pair --qr                 # glasses URL, Meta deep link, QR, pairing code
```

[SETUP.md](SETUP.md) is the step-by-step guide.

**AI-assisted setup:** SETUP.md is written so an AI coding agent (for example Claude Code or Codex) can run it on your computer. Open the cloned folder in the agent and ask:

> Set up GestureTV by following SETUP.md. Stop and ask me whenever a step is marked USER.

The agent runs the commands; you log in to Cloudflare, accept the ADB prompt on the TV, read out the TV's PIN, and add the app on your phone and glasses. It never needs your passwords.

## Repository layout

| Path | What it is |
|---|---|
| `glasses/` | The web app for Meta Ray-Ban Display (React + Meta's UI Toolkit). Built into `glasses/dist/` and served by the Worker. |
| `relay/` | The Cloudflare Worker: serves the app and the relay API under `/v1` (Durable Objects). [Protocol](relay/PROTOCOL.md). |
| `receivers/firetv/` | Standalone Fire TV receiver app (Android, plain Java). |
| `receivers/mac-bridge/` | Fallback receiver that hands commands to the local ADB bridge. |
| `src/`, `public/` | The original local ADB bridge and browser remote (fallback). |
| `scripts/setup.mjs` | Guided setup tool. |
| `tools/` | Development experiments (Fire TV API probe, soak test). Not needed at runtime. |

## How commands travel, and what's protected

1. The glasses app, served from the same origin as the relay, sends `{command: "right"}` over a WebSocket. Its device token comes from a single-use 8-digit pairing code shown on the TV.
2. The Worker checks the token and an allowlist of 10 command names, then forwards the command to that home's receiver. It never queues or retries.
3. The receiver checks the allowlist again, applies repeat guards, and acts:
   - **D-pad, Select, Back and Home:** the TV's local remote-control service on `127.0.0.1:8080` (undocumented by Amazon; see the receiver README);
   - **Volume and Play/Pause:** Android's `AudioManager`.

The relay stores only hashes of secrets and tokens, and it never sees TV or home-network addresses. See [SECURITY.md](SECURITY.md) for the threat model and known gaps.

## Fallback: computer as receiver (original bridge)

```sh
cp .env.example .env        # set FIRETV_ADDRESS to your TV's ADB address
npm start                   # local ADB bridge + browser remote on http://localhost:8790 (loopback only)
node receivers/mac-bridge/connector.mjs setup --relay https://gesturetv.<you>.workers.dev --setup-token "$(node scripts/setup.mjs secrets --raw)"
npm run relay               # connector: forwards relay commands to the bridge
npm run relay:pair          # pairing code for the glasses
```

The bridge drives the TV through ADB with raw evdev key injection, at about 20–40 ms per key. The computer's home is separate from the TV receiver's, so the glasses must be paired with a code from the computer. Fire OS allows only one network ADB client at a time.

## Testing

```sh
npm test                                          # bridge (34 offline tests)
(cd glasses && npm run build && npm run audit)    # build + leak audit of the published files
(cd glasses && npm run test:e2e)                  # glasses feature tests (Chromium)
GESTURETV_RELAY_URL=https://<your worker> GESTURETV_SETUP_TOKEN=<token> npm --prefix glasses run test:e2e   # + relay scenarios
RELAY_URL=https://<your worker> RELAY_SETUP_TOKEN=<token> npm --prefix relay test   # relay integration tests
```

The relay scenarios create throwaway homes and use a fake bridge, so tests never move a real TV.

## License

MIT (see `LICENSE`). The glasses app bundles Meta's UI Toolkit (Apache-2.0), React and React Router (MIT). Their notices ship as `THIRD_PARTY_NOTICES.txt`. The `@wearables-ui-toolkit/icons` dependency is under the [Meta Wearables Developer Terms](https://wearables.developer.meta.com/terms/); no icons are bundled.

`test/fixtures/Generic.kl` is a short excerpt of Android's `Generic.kl` key layout (AOSP, Apache-2.0), used only by the bridge tests. The Fire TV receiver contains no third-party code.
