# GestureTV Worker (app + relay)

One Cloudflare Worker, deployed to **your own** account (the free plan is enough), that:
- serves the glasses web app (`../glasses/dist`) as static assets, with app routes falling back to `index.html`;
- runs the relay API under **`/v1/*`**. Durable Objects with the WebSocket Hibernation API connect paired glasses to a home receiver, either the Fire TV app or the computer bridge. See [PROTOCOL.md](PROTOCOL.md).

Because the app and the relay share one origin, nothing account-specific is built into the app. The Worker always trusts its own origin; `ALLOWED_ORIGINS` in `wrangler.toml` lists optional extra browser origins.

## Deploy

Use `node ../scripts/setup.mjs deploy`, which builds, audits, deploys and sets the setup token. Or by hand:

```sh
(cd ../glasses && npm ci && npm run build && npm run audit)
npx --yes wrangler@4.30.0 deploy [--name <worker-name>]
npx --yes wrangler@4.30.0 secret put SETUP_TOKEN [--name <worker-name>]   # any 20–100 chars of [A-Za-z0-9_-]
```

The app's security headers (CSP and others) come from `../glasses/public/_headers`.

Wrangler is pinned to 4.30.0 because newer releases need Node ≥ 22.19.

## What the relay stores and sees
- **Stores:** SHA-256 hashes of home secrets and device tokens (with a device name and last-seen time), pairing codes (single use, 2 minutes), and rate-limit counters. Expired codes and counters are pruned hourly; devices unused for 90 days and homes idle for 180 days are deleted.
- **Sees:** command names, plus the TV model and connection state reported by the receiver.
- **Never sees:** TV or home-network addresses. Commands are never queued or replayed.

Creating a home requires the Worker secret `SETUP_TOKEN`, which `setup.mjs deploy` generates and sets. Without it, home creation is disabled. See [../SECURITY.md](../SECURITY.md).

## Free-tier budget
Durable Objects on the Workers Free plan allow 100,000 requests a day. Incoming WebSocket messages count 20:1, so about 2 million commands a day. Idle connections hibernate and cost nothing.

## Test
```sh
RELAY_URL=https://<name>.<subdomain>.workers.dev RELAY_SETUP_TOKEN=<token> npm test
```
This creates a throwaway home and checks:
- that the app is served at `/`;
- setup-token authorization, authentication, origin rules and single-use pairing;
- the command allowlist;
- that commands are never queued while the receiver is offline;
- listing and revoking single devices, revoking all, and deleting a home.

It sends no TV commands.

The relay limits home creation to 10 attempts per hour per IP, including from the tests: a relay test run uses 3 and a relay e2e run 1, so plan on about three full test cycles per hour from one network.
