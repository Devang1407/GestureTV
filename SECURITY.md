# Security model

## What is exposed

| Component | Reachable from | Authentication |
|---|---|---|
| Glasses web app (static files) | Public internet (your Worker) | None needed. It holds no secrets and no addresses (enforced by `glasses/scripts/audit-dist.mjs`). Served with a strict Content-Security-Policy (`glasses/public/_headers`). |
| Relay API `/v1/*` | Public internet (your Worker) | Home creation: the deployment's **setup token** (Worker secret `SETUP_TOKEN`; without it, home creation is disabled). Receivers: a home secret (32 random bytes). Devices: a device token from a single-use 8-digit pairing code. Browser requests must come from the Worker's own origin (or `ALLOWED_ORIGINS`). |
| Fire TV receiver app | Nothing inbound | It connects out to the relay. Its setup hooks require `android.permission.DUMP` (ADB shell or system only). |
| TV remote-control service (`:8080`) | Your LAN (Amazon's service, already present) | Per-client token from on-screen PIN pairing. The receiver pins the TV's certificate. |
| ADB on the TV (`:5555`) | Your LAN, only while ADB debugging is on | RSA key approved on the TV. Not needed by the receiver at runtime; switch it off after setup unless you use the computer fallback. |
| Computer bridge (fallback) | `127.0.0.1` only | Host, Origin and content-type guards, plus a command allowlist (see `src/http-server.js`). |

The relay stores only SHA-256 hashes of home secrets and device tokens. It never queues or replays commands and never learns TV or LAN addresses. Every hop (relay, receiver, bridge) enforces the same 10-command allowlist.

## Credential lifecycle

| Credential | Created | Stored | Ends |
|---|---|---|---|
| Setup token | `setup.mjs deploy` (32 random bytes) | Worker secret; `.gesturetv.secrets.json` on the setup computer (mode 600, git-ignored); the TV receiver's private storage | Rotate with `setup.mjs deploy --rotate-setup-token` and re-run `tv`. It only permits creating homes; it gives no access to any existing home or TV. |
| Home secret | On the TV (or the computer connector), at first start | Only there; the relay keeps a hash | Deleted with the home: on `RESET`, when the receiver is pointed at a different relay, or after 180 days without activity |
| Device token | Pairing-code redemption | The glasses app's `localStorage` (per installed shortcut); the relay keeps a hash | Expires after 90 days unused. Revoke one (`setup.mjs revoke --device <id>`) or all (TV app → **Unpair all glasses**, or `setup.mjs revoke`). At most 10 per home; the oldest is dropped. |
| Pairing code | On request from the receiver | Relay | Single use, 2 minutes. A new code replaces the previous one. Expired codes are pruned hourly. |
| TV API token | On-screen PIN pairing | TV receiver's private storage | `RESET` |

## Abuse limits

- **Home creation:** setup token required, plus 10 attempts per hour per IP.
- **Pairing:** 20 attempts per 10 minutes per IP. A code is 8 digits and lives 2 minutes.
- **Messages:** JSON, 512 bytes at most; commands outside the allowlist are refused.
- **Housekeeping:** the Lobby prunes expired codes and rate-limit counters hourly; idle homes delete themselves after 180 days.

## Known limitations (developer preview)

1. **The TV remote-control service is undocumented** by Amazon and could change or disappear in a Fire OS update. The receiver also falls back to Android's audio APIs for volume and play/pause, and optionally to an accessibility service for Back and Home.
2. **Device tokens live in `localStorage`.** The CSP allows scripts only from the app's own origin, which limits XSS, but any script running in the app could read the token. Styles allow `'unsafe-inline'` because the UI Toolkit sets inline styles.
3. **The glasses app fetches Noto Sans from Google Fonts** at runtime. This comes from Meta's UI Toolkit; it's a privacy and offline consideration.
4. **APK trust:** verify the published APK's SHA-256 and signing certificate (see [RELEASE.md](RELEASE.md)). The setup tool checks the SHA-256 before installing. Installing an APK signed with a different key requires uninstalling first, which resets the receiver's pairing.
5. **No home-secret rotation:** to replace a receiver's secret, `RESET` it and run `tv` again (the old home is deleted when reachable).
6. **Free-tier limits:** Durable Objects on the Workers Free plan allow about 100,000 requests a day.

Report security issues privately through GitHub: the repository's **Security** tab → **Report a vulnerability**. Please don't open public issues for vulnerabilities.
