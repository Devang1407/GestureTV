# Mac bridge connector (receiver)

This connects your Mac **out** to the GestureTV relay and passes allowlisted commands to the local Fire TV bridge (`npm start`, `http://127.0.0.1:8790`). Nothing on the Mac listens for connections from outside. The bridge, ADB and the TV stay on your local network.

The connector is a separate process, and the bridge doesn't change. The standalone Fire TV receiver (`receivers/firetv`) implements the same [relay protocol](../../relay/PROTOCOL.md); this connector is the fallback.

```sh
node receivers/mac-bridge/connector.mjs setup --relay https://<your-worker> --setup-token <token>   # once; saves .env.relay (mode 600, git-ignored)
                        # the token: node scripts/setup.mjs secrets
npm start               # terminal 1: the Fire TV bridge
npm run relay           # terminal 2: this connector (reconnects automatically)
npm run relay:pair      # any time: print an 8-digit pairing code for the glasses (single use, 2 minutes)
npm run relay:revoke    # unpair every pair of glasses
```

- **Logs:** each forwarded command appears on one line, with the bridge's ADB time, the local time, and the relay-to-Mac delay.
- **No retries:** a command that fails or times out is reported back to the glasses as failed. It is never retried, because the TV may already have acted.
- **One connector per home:** if you start a second connector, the first one exits.

Environment overrides, used by the tests:
- `GESTURETV_RELAY_CONFIG`: the path to the credentials file.
- `GESTURETV_BRIDGE_URL`: the bridge URL.
