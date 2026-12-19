<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/banner-dark.png">
  <img src="docs/media/banner-light.png" alt="GestureTV. Swipe, pinch, drag. The TV follows. Meta Ray-Ban Display glasses and the Neural Band as your Fire TV remote." width="100%">
</picture>

<a href="https://github.com/Devang1407/GestureTV/releases"><img alt="Receiver release" src="https://img.shields.io/github/v/release/Devang1407/GestureTV?include_prereleases&label=release&style=flat-square&color=1a4be0"></a>
<a href="https://github.com/Devang1407/GestureTV/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/Devang1407/GestureTV/ci.yml?branch=main&label=ci&style=flat-square"></a>
<a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-111111?style=flat-square"></a>
<img alt="Tested on Fire OS 6.7" src="https://img.shields.io/badge/tested-Fire%20OS%206.7-111111?style=flat-square">

**GestureTV turns the Meta Neural Band's gestures into Fire TV remote keys.** Open the GestureTV web app on Meta Ray-Ban Display glasses, swipe to move, pinch to select, and pinch and drag left to go back. The app and its relay run on your own free Cloudflare account, and a 41 KB receiver app on the TV does the rest. Once set up, no computer or phone needs to stay on.

[Quick start](#quick-start) · [Gestures](#gestures) · [How it works](#how-it-works) · [Setup guide](SETUP.md) · [Security](SECURITY.md) · [Releases](https://github.com/Devang1407/GestureTV/releases)

<img src="docs/media/demo.gif" alt="Demo: swipes in the GestureTV glasses app move focus across Fire TV Settings, a pinch opens Display and Sounds, and a pinch and drag left goes back. A real Fire TV recording is shown next to the glasses screen." width="100%">

<sub>Recorded, not mocked: the real GestureTV glasses app sends each gesture through a real GestureTV Worker to the receiver on a Fire TV (AFTJMST12, Fire OS 6.7), and the TV's own screen is recorded at the same time. The round trip measured for each command is on the glasses screen. [MP4 version](docs/media/demo.mp4)</sub>

> [!NOTE]
> **Experimental developer release.** It has been tested end to end on one setup (see [Tested configuration](#tested-configuration)). GestureTV is not affiliated with Meta or Amazon.

## Gestures

Wear the Meta Neural Band, open GestureTV on the glasses and choose **Direct nav**. From then on your hand is the remote.

<img src="docs/media/gestures.png" alt="Gesture board. In Direct nav: swipe sends the D-pad, pinch sends Select, pinch and drag left sends Back. In TV controls: swipe then pinch for volume, Play/Pause, Home and Back. In the main menu, swipe and pinch only move and open in the app. System Back returns to the GestureTV menu and is never sent to the TV." width="100%">

| On the glasses | Main menu | Direct nav (TV control) |
|---|---|---|
| Swipe up/down/left/right | moves focus in the app | **TV D-pad** |
| Index-finger pinch | activates the focused button | **TV Select** |
| Pinch and drag left | n/a | **TV Back** |
| System Back gesture | leaves GestureTV | returns to the main menu |

**TV controls** has selectable rows for Volume up and down, Play/Pause, TV Home and TV Back.

**Pinch and drag left, step by step:** in Direct nav, pinch and hold, move your hand to the left, then let go. Back is sent once, when you let go. A drag that is cancelled sends nothing, and a plain pinch is still Select.

## On the TV

<img src="docs/media/tv-receiver.png" alt="The GestureTV Receiver app on a Fire TV: Relay connected, TV control connected (AFTJMST12), last command down in 57 ms, with Show pairing code and Unpair all glasses buttons." width="100%">

The **GestureTV Receiver** app runs in the background on the TV and starts on boot. Open it to see the connection status and the last command, to show a pairing code for new glasses, or to unpair all glasses.

## Why it's built this way

- **Standalone on the TV.** A 41 KB Android receiver app with no libraries runs on the Fire TV, so your computer can be switched off.
- **Self-hosted on the free plan.** The app and the relay deploy as one Cloudflare Worker on *your* account. There is no shared server.
- **Nothing exposed at home.** The TV connects outbound. No port forwarding, no public ADB, and a 10-command allowlist at every hop.
- **Fast and honest about it.** A gesture reaches the TV in tens of milliseconds, and the app shows the measured round trip for every command.
- **AI-assisted setup.** One setup tool, and a [runbook](SETUP.md) an AI coding agent can follow for you.

## How it works

```mermaid
flowchart LR
  subgraph G["Meta Ray-Ban Display"]
    A["GestureTV web app<br/>swipe · pinch · drag"]
  end
  subgraph C["Your Cloudflare account (free plan)"]
    W["GestureTV Worker<br/>app + relay /v1<br/>Durable Objects"]
  end
  subgraph H["Your home network"]
    R["GestureTV Receiver<br/>Android app on the Fire TV"]
    T["TV remote-control service<br/>127.0.0.1:8080"]
  end
  A -- "WebSocket · device token" --> W
  W <-- "WebSocket opened by the TV · home secret" --> R
  R --> T
```

1. The glasses app is served by your Worker and sends `{command: "right"}` over a WebSocket. Its device token comes from a single-use 8-digit pairing code shown on the TV.
2. The Worker checks the token and an allowlist of 10 command names, then forwards the command to that home's receiver. It never queues or retries.
3. The receiver checks the allowlist again, applies repeat guards, and acts:
   - **D-pad, Select, Back and Home:** the TV's local remote-control service (undocumented by Amazon; see the [receiver README](receivers/firetv/README.md));
   - **Volume and Play/Pause:** Android's `AudioManager`.

The relay stores only hashes of secrets and tokens, and it never sees TV or home-network addresses. See [SECURITY.md](SECURITY.md) for the threat model and credential lifecycle.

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

Then, in the Meta AI app: **Menu → Device settings → Apps → Manage → Add a shortcut**, and enter your Worker URL. No Developer Mode is needed. On the glasses, open GestureTV → **Pair TV** and enter the code. [SETUP.md](SETUP.md) has every step and the troubleshooting.

### AI-assisted setup

SETUP.md is written so an AI coding agent (for example Claude Code or Codex) can run it on your computer. Open the cloned folder in the agent and ask:

> Set up GestureTV by following SETUP.md. Stop and ask me whenever a step is marked USER.

The agent runs the commands. You log in to Cloudflare, accept the ADB prompt on the TV, read out the TV's PIN, and add the app on your phone and glasses. It never needs your passwords.

## Tested configuration

| Component | Tested |
|---|---|
| TV | Insignia Fire TV Edition (model AFTJMST12), **Fire OS 6.7.0.8** (Android 7.1.2) |
| Glasses | Meta Ray-Ban Display with the Meta Neural Band, glasses software v131+ (Chromium 156 web runtime) |
| Receiver | GestureTV Receiver 0.2.0 ([release](https://github.com/Devang1407/GestureTV/releases/tag/receiver-v0.2.0), signed, SHA-256 verified by the installer) |
| Relay | Cloudflare Workers Free plan, Wrangler 4.30.0, Node.js 22.14 |

Acceptance test: setup from a fresh clone; all gestures with the setup computer powered off; automatic reconnection after restarting the TV and the glasses; revoking paired glasses.

Tried it on another Fire TV? Please share the result in a [device report](https://github.com/Devang1407/GestureTV/issues/new?template=device_report.yml).

### Known limitations
- **Fire TV only**, and only Fire OS 6.7 has been tested. D-pad, Select, Back and Home use the TV's undocumented local remote-control service, which Amazon could change in an update.
- **Meta requirements:** adding a web app by URL needs glasses software v131+ and a Meta account aged 18+. Apps added by URL aren't reviewed by Meta, and the glasses mark them accordingly.
- **Setup needs a computer** with `adb` and ADB debugging on the TV (only during setup).
- **Each glasses shortcut pairs separately**; there's no account system and nothing is synced.
- **No volume gesture from the glasses' own volume control**; use the TV controls screen.

## Repository layout

| Path | What it is |
|---|---|
| [`glasses/`](glasses) | The web app for Meta Ray-Ban Display (React + Meta's UI Toolkit). Built into `glasses/dist/` and served by the Worker. |
| [`relay/`](relay) | The Cloudflare Worker: serves the app and the relay API under `/v1` (Durable Objects). [Protocol](relay/PROTOCOL.md). |
| [`receivers/firetv/`](receivers/firetv) | Standalone Fire TV receiver app (Android, plain Java). [Releases](RELEASE.md). |
| [`receivers/mac-bridge/`](receivers/mac-bridge) | Fallback receiver that hands commands to the local ADB bridge. |
| `src/`, `public/` | The original local ADB bridge and browser remote (fallback). |
| [`scripts/setup.mjs`](scripts/setup.mjs) | Guided setup tool. |
| [`docs/`](docs) | Demo and brand media, and the scripts that regenerate them. |
| `tools/` | Development experiments (Fire TV API probe, soak test). Not needed at runtime. |

<details>
<summary><b>Fallback: a computer as the receiver (original ADB bridge)</b></summary>

```sh
cp .env.example .env        # set FIRETV_ADDRESS to your TV's ADB address
npm start                   # local ADB bridge + browser remote on http://localhost:8790 (loopback only)
node receivers/mac-bridge/connector.mjs setup --relay https://gesturetv.<you>.workers.dev --setup-token "$(node scripts/setup.mjs secrets --raw)"
npm run relay               # connector: forwards relay commands to the bridge
npm run relay:pair          # pairing code for the glasses
```

The bridge drives the TV through ADB with raw evdev key injection, at about 20–40 ms per key. The computer's home is separate from the TV receiver's, so the glasses must be paired with a code from the computer. Fire OS allows only one network ADB client at a time.
</details>

<details>
<summary><b>Testing</b></summary>

```sh
npm test                                          # bridge (34 offline tests)
(cd glasses && npm run build && npm run audit)    # build + leak audit of the published files
(cd glasses && npm run test:e2e)                  # glasses feature tests (Chromium)
GESTURETV_RELAY_URL=https://<your worker> GESTURETV_SETUP_TOKEN=<token> npm --prefix glasses run test:e2e   # + relay scenarios
RELAY_URL=https://<your worker> RELAY_SETUP_TOKEN=<token> npm --prefix relay test   # relay integration tests
```

The relay scenarios create throwaway homes and use a fake bridge, so tests never move a real TV. CI runs the offline suites on every push.
</details>

## Contributing

Bug reports, device reports and pull requests are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md). Please report security issues privately (see [SECURITY.md](SECURITY.md)).

## License

MIT (see [LICENSE](LICENSE)). The glasses app bundles Meta's UI Toolkit (Apache-2.0), React and React Router (MIT). Their notices ship as `THIRD_PARTY_NOTICES.txt`. The `@wearables-ui-toolkit/icons` dependency is under the [Meta Wearables Developer Terms](https://wearables.developer.meta.com/terms/); no icons are bundled.

`test/fixtures/Generic.kl` is a short excerpt of Android's `Generic.kl` key layout (AOSP, Apache-2.0), used only by the bridge tests. The Fire TV receiver contains no third-party code.

Meta, Ray-Ban, Fire TV and Amazon are trademarks of their respective owners.
