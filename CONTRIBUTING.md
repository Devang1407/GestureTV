# Contributing to GestureTV

Thanks for helping. GestureTV is an experimental developer release, so reports from other TVs and setups are especially valuable.

## Ways to help

- **Device reports:** tried it on another Fire TV? Open a [device report](https://github.com/Devang1407/GestureTV/issues/new?template=device_report.yml) with the model and Fire OS version, and what worked.
- **Bug reports:** use the [bug report](https://github.com/Devang1407/GestureTV/issues/new?template=bug_report.yml) form.
- **Pull requests:** small, focused changes are easiest to review. For anything larger, open an issue first.

## Ground rules

These are what keep GestureTV safe to self-host; changes that weaken them won't be merged.

- **Nothing in the user's home accepts incoming connections.** Receivers connect out to the relay. No port forwarding, and never expose ADB.
- **Explicit command allowlist** at every hop (relay, receiver, bridge). Never accept arbitrary shell or ADB commands.
- **No credentials in the repository, the APK or the web app.** Everything account- or device-specific is created during setup and stays on the user's devices or their own Cloudflare account.
- **No shared infrastructure, AI APIs, databases or analytics.**
- **Commands are never queued or retried** after they may have reached the TV.

## Development

```sh
npm test                                           # bridge tests (no dependencies)
cd glasses && npm ci && npm run build && npm run audit && npm run test:e2e
```

- **Glasses app:** React + Meta's UI Toolkit; see [glasses/README.md](glasses/README.md). Keep the Toolkit's structure rules and the existing gestures.
- **Relay:** see [relay/README.md](relay/README.md) and [relay/PROTOCOL.md](relay/PROTOCOL.md). Run the relay tests against your own test Worker, never against someone else's.
- **Receiver:** see [receivers/firetv/README.md](receivers/firetv/README.md) and [RELEASE.md](RELEASE.md). Test on a real TV and say which model and Fire OS version in the pull request.
- **Demo media:** `docs/demo/` regenerates the README media; see [docs/README.md](docs/README.md).

CI runs the bridge tests, the build with its leak audit, and the glasses feature tests on every pull request.

## Security

Please report vulnerabilities privately via the repository's **Security** tab → **Report a vulnerability**, not in public issues. See [SECURITY.md](SECURITY.md).

## Code of conduct

This project follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

By contributing, you agree that your contributions are licensed under the MIT License.
