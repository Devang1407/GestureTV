# GestureTV glasses app (Meta Ray-Ban Display)

A web app built with Meta's [UI Toolkit for Meta Ray-Ban Display](https://github.com/meta/meta-ray-ban-display-ui-toolkit-web) (React, Vite, TypeScript, React Router). It is built into `dist/` and served by the GestureTV Worker (`../relay`), which also hosts the relay. The app therefore talks to **its own origin**, and no deployment URL is built in.

## Screens and gestures

| Route | Screen | Notes |
|---|---|---|
| `/` | **GestureTV**: status, last gesture or command, counters. Dock: **Direct nav**, **TV controls**, **Pair TV**, **Reset** | Swipes move focus; a pinch activates the focused button |
| `/direct` | **Direct nav**: TV control | Swipe = TV D-pad, pinch = TV Select, **pinch and drag left = TV Back** |
| `/controls` | **TV controls**: Volume up/down, Play/Pause, TV Home, TV Back | Selectable rows |
| `/pair` | **Pair TV**: enter the 8-digit code from the TV receiver or the computer | Device token kept in `localStorage` |

- **Unpaired**, every command is simulated, so you can try the gestures without a TV.
- **Paired but the receiver is unreachable**, commands are *not sent*, and the screen says so.

### Back navigation
- **Routing:** each screen is a route with its own history entry, using Meta's UI Toolkit React Router adapter (`ReactRouterNavigationProvider`, `ReactRouterPageTransition`). The adapter also repairs glasses hosts that turn `pushState` into `replaceState`.
- **Back gesture:** the glasses' system Back runs `history.back()`. From a sub-screen it returns to the main menu, with focus restored on the button that opened it. From the main menu it leaves the app.
- **TV Back** is a TV command; it never navigates the app.

### Pinch and drag (wearable drag input)
- **Opt-in:** `index.html` opts into drag input with `body { touch-action: none; }`, which the glasses read once per load, and enables the gesture code with `<meta name="gesturetv-drag" content="on">`. Setting it to `off` disables both the drag gestures and the pointer handling below.
- **In Direct nav:**
  - A drag left of at least 80 px, mostly horizontal, sends TV Back once, on release.
  - A plain pinch sends Select once, whether it arrives as `Enter`, a pointer tap, or both. They are merged within 300 ms, and a lone `Enter` waits 180 ms in case a drag follows.
  - Cancelled gestures send nothing.
- **Elsewhere:** activation always follows D-pad focus. Pointer presses and pointer clicks are absorbed, because with drag enabled a pinch can also arrive as pointer input at the pointer's position.

### Duplicate protection
- **Dropped:** key auto-repeat, and an identical command inside its repeat guard. The guards match the bridge: 60 ms D-pad and volume, 120 ms Back, 150 ms Select, 400 ms Home and Play/Pause.
- **Visible:** drops are counted on screen.
- **Never retried:** a command is never retried after it may have reached the TV.

## Develop and test

```sh
npm ci
npm run dev                 # dev server
npm run build               # notices + typecheck + production build → dist/
npm run audit               # leak audit of dist/ (private IPs, bridge endpoints, secrets, hard-coded URLs)
npm run test:e2e            # feature tests (needs: npx playwright install chromium)
GESTURETV_RELAY_URL=https://<your worker> GESTURETV_SETUP_TOKEN=<token> npm run test:e2e   # + relay scenarios (throwaway home, fake bridge)
GESTURETV_E2E_DEPLOYED=1 …same…   # load the deployed app itself (checks its CSP)
```

**Meta quality gate:** the `ai-glasses-webapp-test` skill from the `meta-wearables-webapp` plugin. At the last run it passed with structure 0 findings, all 16 shared checks, 0 warnings, and about 197 KB gzipped.

## Installing on the glasses
- **How:** deploy with `node ../scripts/setup.mjs deploy`, then add the Worker URL in the Meta AI app. See [SETUP.md](../SETUP.md).
- **URL requirement:** the glasses load web apps only from a public HTTPS URL.
- **Pairing:** each installed shortcut has its own storage, so pair each shortcut separately.

## Security headers
`public/_headers` sets a strict Content-Security-Policy (scripts from the app's origin only, connections to the app's origin only, Google Fonts for the Toolkit's font) and `nosniff`, `no-referrer`, `frame-ancestors 'none'` and a restrictive Permissions-Policy. The Cloudflare Worker applies it to every app response. The relay e2e run with `GESTURETV_E2E_DEPLOYED=1` loads the deployed app and fails on any console error, including CSP violations.

## License
- **GestureTV:** MIT.
- **Third-party notices:** generated into `public/THIRD_PARTY_NOTICES.txt` and shipped with the app. They cover UI Toolkit (Apache-2.0), React and React Router (MIT).
- **Icons:** `@wearables-ui-toolkit/icons` is under the [Meta Wearables Developer Terms](https://wearables.developer.meta.com/terms/). It's declared because Meta's tooling expects it, but no icons are bundled.
- **Fonts:** none are bundled. The Toolkit may request Noto Sans from Google Fonts at runtime.
