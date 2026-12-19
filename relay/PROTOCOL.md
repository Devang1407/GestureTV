# GestureTV relay protocol (v1)

The relay connects **devices** (Meta Ray-Ban Display glasses running the GestureTV web app) to a **receiver** in the user's home. The receiver is the Fire TV app (`receivers/firetv`) or, as a fallback, the computer bridge connector (`receivers/mac-bridge`).

Everything goes over HTTPS/WSS to the relay. Receivers connect **outbound**, so nothing in the home accepts incoming connections. The relay never learns TV or local-network addresses.

## Concepts

| Term | Meaning |
|---|---|
| Home | One receiver plus the devices paired to it. Identified by `homeId` (22 chars, base64url). |
| Home secret | 32 random bytes, base64url. Known only to the receiver. The relay stores only its SHA-256 hash. |
| Pairing code | 8 digits, single use, valid for 2 minutes. Issued to the receiver; typed on the glasses. |
| Device token | 32 random bytes, base64url, issued to one paired device. The relay stores only its hash, keeps at most 10 per home, and expires a token unused for 90 days. Each device has a public 8-character `id` used for listing and revocation. |
| Setup token | The deployment's Worker secret `SETUP_TOKEN`. Required to create homes; without it, home creation is disabled. |

## HTTP endpoints

| Method and path | Caller | Auth | Result |
|---|---|---|---|
| `GET /v1/` | Anyone | none | `{service, protocol: 1, setup}`; `setup` tells whether home creation is enabled. |
| `POST /v1/homes` | Receiver (no `Origin` header) | `Authorization: Bearer <setup token>` (10 attempts per hour per IP) | `201 {homeId, homeSecret}`. The secret is shown only once. `401` wrong token, `403 setup_disabled`. |
| `POST /v1/homes/{homeId}/pairing-codes` | Receiver | `Authorization: Bearer <homeSecret>` | `{code, expiresAt}`. Any previous code for the home is invalidated. |
| `POST /v1/homes/{homeId}/revoke-devices` | Receiver | Bearer home secret | `{ok:true}`. All device tokens are dropped and their sockets closed (4401). |
| `GET /v1/homes/{homeId}/devices` | Receiver | Bearer home secret | `{devices:[{id,name,pairedAt,lastSeenAt,online}]}` |
| `POST /v1/homes/{homeId}/devices/{id}/revoke` | Receiver | Bearer home secret | `{ok:true}`. That device's token is dropped and its sockets closed (4401). |
| `DELETE /v1/homes/{homeId}` | Receiver | Bearer home secret | `{ok:true}`. The home, its devices and any pending pairing code are deleted. Homes with no activity for 180 days delete themselves. |
| `POST /v1/pair` body `{code, name?}` | Device (browser) | `Origin` must be in `ALLOWED_ORIGINS` (CORS) | `{homeId, deviceToken}`; `404 invalid_code`; `429 rate_limited` (20 attempts per 10 min per IP). |

## WebSockets

- Receiver: `wss://…/v1/homes/{homeId}/mac`, with no `Origin` header.
- Device: `wss://…/v1/homes/{homeId}/device`, whose `Origin` must be allowed.

The first message must authenticate, because browsers can't set headers on sockets:

```json
{"type": "auth", "token": "<homeSecret or deviceToken>"}
```

A failed authentication closes the socket with **4401**. A home has one receiver socket; a new one replaces the old, which is closed with **4409**. The text `ping` is answered with `pong` without waking the relay. Messages are JSON, 512 bytes at most.

| Direction | Message |
|---|---|
| relay → receiver or device | `{"type":"ready","role":"mac"\|"device"}`. Devices also get `mac` (receiver online) and `tv`. |
| device → relay | `{"type":"cmd","id":"<8–64 [A-Za-z0-9-]>","command":"right"}` |
| relay → receiver | `{"type":"cmd","id","command","from":"<device session>","relayAt":<ms>}` |
| receiver → relay | `{"type":"res","id","from","ok":true,"latencyMs":31}` or `{…,"ok":false,"error":"bridge_timeout"}` |
| relay → device | `{"type":"res","id","ok","latencyMs"?,"error"?}` |
| receiver → relay | `{"type":"status","tv":{"state":"connected","model":"AFTJMST12"}}` |
| relay → devices | `{"type":"status","mac":true,"tv":{…}}`, sent whenever the receiver connects, disconnects or reports status |

**Commands:** `up down left right select back home play_pause volume_up volume_down`. The relay refuses anything else with `unknown_command`. Receivers must enforce the same allowlist themselves.

**Delivery rules:**
- **Never queued.** If no receiver is connected, the device gets `mac_offline` immediately, so a backlog can never move the TV after the wearer stops.
- **Never retried.** A device that gets no reply reports "no reply". Receivers must not retry either, because the TV may already have acted, and a toggle such as `play_pause` would fire twice.
- **Duplicate rules belong to the receiver.** The Mac bridge's dispatcher already enforces them; a receiver should apply the same repeat guards.
