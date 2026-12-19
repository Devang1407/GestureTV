# GestureTV setup runbook

This is written for a person or an AI coding agent working on the user's own computer. Every step is a separate command and can be repeated safely. Steps marked **USER** need the person at the TV, the glasses or a browser; an agent should stop there and ask.

## 0. Prerequisites

```sh
node scripts/setup.mjs check
```

| Requirement | How |
|---|---|
| Node.js ≥ 22.14 | nodejs.org or a version manager |
| `adb` | `brew install android-platform-tools` (macOS) or Android platform-tools |
| Cloudflare account | **USER:** a free account (sign up at dash.cloudflare.com; verify the email address). Then `npx --yes wrangler@4.30.0 login` opens a browser to authorize Wrangler. Wrangler is pinned because newer releases need Node ≥ 22.19. |
| Receiver APK | Nothing to do: `tv` downloads the signed release APK and checks its SHA-256 against `receivers/firetv/release.json` before installing. To build it yourself instead, see [RELEASE.md](RELEASE.md). |

## 1. Deploy the glasses app and relay to your Cloudflare account

```sh
node scripts/setup.mjs deploy            # optional: --name <worker-name> (default "gesturetv")
```

This builds `glasses/`, runs the leak audit, runs `wrangler deploy` from `relay/`, generates the deployment's **setup token** and stores it as the Worker secret `SETUP_TOKEN`, then checks that `https://<name>.<subdomain>.workers.dev/v1/` answers.

**First-time Cloudflare accounts:**
- A new account has no `workers.dev` subdomain yet. Wrangler asks *"Would you like to register a workers.dev subdomain now?"*. **USER:** answer yes and choose a name (it becomes part of every Worker URL). If the step runs without a terminal, `deploy` stops with instructions instead; register the subdomain in the dashboard (Workers & Pages) or rerun in a terminal.
- If the login can see several accounts, rerun with `--account-id <id>` (listed by `npx --yes wrangler@4.30.0 whoami`).
- The Workers Free plan is enough; Durable Objects on SQLite storage are included.

The URL is saved in `.gesturetv.json`; the setup token in `.gesturetv.secrets.json` (mode 600). Both are git-ignored. `--rotate-setup-token` replaces the token (then run `tv` again).

## 2. Prepare the Fire TV (USER, once)

1. On the TV, go to Settings → My Fire TV → About, and click the device name 7 times to enable Developer options. Then Developer options → **ADB debugging: ON**.
2. Find the TV's IP address under Settings → My Fire TV → About → Network.

## 3. Install and provision the receiver

```sh
node scripts/setup.mjs tv --tv <TV IP>   # optional: --apk <file>, --pin <PIN>
```

1. Pick the APK: `--apk`, else a local release build, else download the published release to `~/.gesturetv/cache/` and **refuse to install unless its SHA-256 matches** `receivers/firetv/release.json`.
2. `adb connect`. **USER:** on the TV, accept "Allow USB debugging?" (Always allow).
3. `adb install -r` the receiver APK.
4. Provision the Worker URL and setup token. The TV creates its own relay home, and its secret never leaves the TV. If the receiver was set up for a different Worker, its old home there is deleted first.
5. Pair with the TV's remote-control service. **USER:** read the 4-digit PIN shown on the TV and type it at the prompt. An agent passes it with `--pin`.

The receiver starts on boot and runs in the background. After setup, ADB debugging can be switched off unless you use the computer fallback.

## 4. Add the app to the glasses and pair

```sh
node scripts/setup.mjs pair --qr
```

It prints the app URL, Meta's add-to-glasses deep link (and `gesturetv-glasses-qr.png`), and a fresh **8-digit pairing code**, which is single use and valid for 2 minutes.

**USER, adding the app** (Meta's guidance, [How to add web apps on Meta Ray-Ban Display](https://www.meta.com/help/ai-glasses/1472020155098207/)):
- **Requirements:** you must be 18 or over, with glasses software **v131 or later** and an up-to-date Meta AI app. **Developer Mode and developer identity or business verification are not needed** to add a web app by URL.
- **Steps:** in the Meta AI app, tap **Menu** (top left) → **Device settings** → **Apps** → **Manage**, scroll to the bottom, tap **Add a shortcut**, and enter the app URL printed above. Then open GestureTV from the app grid on the glasses. The QR code (`gesturetv-glasses-qr.png`, Meta's `fb-viewapp://` install link) is an alternative.
- **What it means:** Meta doesn't review apps added by URL. Such apps can't use the glasses' camera or microphone, which GestureTV doesn't need. If you see an app limit message, remove an app you no longer use.

Then, on the glasses: open GestureTV → **Pair TV** → enter the code → **Paired · connected**.

A new code is available any time: run `pair` again, or open **GestureTV Receiver** on the TV → **Show pairing code**. Each installed shortcut has its own storage on the glasses and pairs separately.

## 5. Manage paired glasses

```sh
node scripts/setup.mjs devices                  # id, name, last seen, online
node scripts/setup.mjs revoke --device <id>     # unpair one pair of glasses
node scripts/setup.mjs revoke                   # unpair all
```

On the TV: **GestureTV Receiver → Unpair all glasses**. Glasses unused for 90 days are unpaired automatically.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `Mac offline` on the glasses | The receiver isn't connected. Open GestureTV Receiver on the TV to check its status. |
| `failed · api_unresponsive` | The TV's remote service didn't answer. The receiver wakes it automatically; try again after about 20 s. After a TV restart it needs one wake. |
| `failed · api_unpaired` | Run `tv` again to redo the PIN pairing. |
| Pairing code `not valid or expired` | Get a new one (`pair`, or the TV app's button). |
| `deploy`: register a workers.dev subdomain | First deploy on a new Cloudflare account; see step 1. |
| `tv`: checksum mismatch | The download is not the published release. Nothing was installed. Retry, or build it yourself (RELEASE.md). |
| Receiver status `relay HTTP 401 (unauthorized)` while creating its home | The setup token changed. Run `tv` again. |
| `adb connect` fails | Check that ADB debugging is on and the IP is correct. Only one ADB client can be connected at a time. |

## Undo

- **TV:** `adb shell am broadcast -f 32 -n dev.gesturetv.receiver/.ProvisionReceiver -a dev.gesturetv.receiver.RESET`, then uninstall GestureTV Receiver. (Unpair the glasses first with `revoke` so their tokens end immediately; otherwise the abandoned home expires after 180 days.)
- **Cloudflare:** `npx --yes wrangler@4.30.0 delete --name <worker-name>` (run from `relay/`).
