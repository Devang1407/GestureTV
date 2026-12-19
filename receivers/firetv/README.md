# GestureTV Fire TV receiver (standalone)

A small Android app (`app/`, about 41 KB, plain Java, no libraries) that runs **on the Fire TV** and replaces the Mac connector. With it, the glasses control the TV with no computer or phone running:

```
glasses ──wss──▶ your Cloudflare relay ◀──wss── GestureTV Receiver (on the Fire TV)
```

## How it controls the TV

| Commands | Mechanism |
|---|---|
| Up, Down, Left, Right, Select, Back, Home | The TV's built-in remote-control API on `https://127.0.0.1:8080`. This is the service Amazon's Fire TV mobile app uses; Amazon doesn't document it. Keys work in every app, including YouTube. |
| Volume Up, Volume Down, Play/Pause | Android `AudioManager` (official, no permission needed) |
| Back, Home when the API doesn't answer | Optional accessibility service. It's enabled by the user, reads no screen content, and runs only global actions. |

Reliability rules, learned on the device:
- **A fresh connection for every API request** (`Connection: close`). The TV's server hangs on reused keep-alive connections, and once it hangs only a TV restart recovers it.
- **A status keep-alive every 20 s**, plus a DIAL wake (`127.0.0.1:8009/apps/FireTVRemote`) whenever the API doesn't answer. **After a TV restart the API only answers after a wake.**
- **No retries** once a request may have reached the TV. Commands run one at a time with the bridge's repeat guards. A refused connection, where nothing was sent, is retried once after a wake.

**Why not ADB on the TV?** `FireTvAdbAdapter` and `AdbClient` work, and they were tested from a computer. On Fire OS 6.7, though, adbd drops connections that come from the TV itself (127.0.0.1 or its own LAN address), so an app can't use it. The code stays in the repository for Fire OS builds that allow local ADB.

## Credentials (device-specific, never in the APK)

| Item | Where it lives |
|---|---|
| Relay URL | Provisioned at setup; not a secret |
| Setup token | Provisioned at setup; it only allows creating a home on your Worker |
| Relay home id and secret | Created **on the TV** on first start (`POST /v1/homes`); never leave the TV. Pointing the receiver at a different relay deletes the old home first. |
| Fire TV API token | From on-screen PIN pairing |
| TV certificate fingerprint | Pinned at that pairing |
| Storage | All in app-private storage, with `allowBackup="false"` |
| APK signing key | `~/.gesturetv/receiver-signing.p12`, created on first build; never in the repository |

## Build, install, set up

Use the setup tool (see [SETUP.md](../../SETUP.md)): `node scripts/setup.mjs tv --tv <TV IP>`. It installs the APK over ADB, provisions the Worker URL and runs the PIN pairing. The underlying hooks are also available by hand:

```sh
receivers/firetv/app/build.sh                      # see ../../RELEASE.md
adb install -r receivers/firetv/app/build/release/gesturetv-receiver-<version>.apk
A="adb shell am broadcast -f 32 -n dev.gesturetv.receiver/.ProvisionReceiver"
$A -a dev.gesturetv.receiver.PROVISION --es relay_url https://<your-worker> --es setup_token <token>
$A -a dev.gesturetv.receiver.API_PAIR_START          # TV shows a 4-digit PIN
$A -a dev.gesturetv.receiver.API_PAIR_VERIFY --es pin 1234
$A -a dev.gesturetv.receiver.PAIRING_CODE            # 8-digit code for the glasses (or use the app's button)
$A -a dev.gesturetv.receiver.DEVICES                 # paired glasses (JSON: id, name, lastSeenAt, online)
$A -a dev.gesturetv.receiver.REVOKE_DEVICE --es id <id>
$A -a dev.gesturetv.receiver.REVOKE_DEVICES          # unpair all (also a button in the app)
$A -a dev.gesturetv.receiver.RESET                   # forget everything
```

- **Who can use these hooks:** only the ADB shell or the system. The receiver requires `android.permission.DUMP`, so other apps on the TV can't repoint it.
- **After setup:** the receiver starts on boot, runs as a foreground service and **doesn't use ADB at runtime**, so ADB debugging can be switched off.
- **Signing and releases:** see [RELEASE.md](../../RELEASE.md). Installing an APK signed with a different key requires uninstalling first, which resets pairing.

## Credits

The TV's remote-control API (port 8080, PIN pairing, `/v1/FireTV?action=…`, `/v1/media?action=play`) is undocumented by Amazon. This receiver relies on community reverse-engineering, notably the [Home Assistant community thread](https://community.home-assistant.io/t/rest-commands-for-fire-tv/901314) and [firehose-remote's protocol notes](https://github.com/AustrianCanvasSociety/firehose-remote/blob/main/docs/protocol.md). No code was copied from them.

## Fallback: computer bridge

Set up the connector with the setup token (`node scripts/setup.mjs secrets`), pair the glasses with the computer's code (`npm run relay:pair`), and run `npm start` and `npm run relay`. The Mac and the TV use separate relay homes, so the glasses follow whichever one they were last paired with.
