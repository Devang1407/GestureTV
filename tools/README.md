# Development experiments

These are not used at runtime. They were used to evaluate the Fire TV's built-in remote-control API (port 8080) from a computer.

| Script | Purpose |
|---|---|
| `firetv-api-probe.mjs` | Pair with the TV's remote API (PIN), then run a guided command test. Stores its token in `.env.firetv-api` (git-ignored, mode 600). |
| `firetv-api-soak.mjs` | Read-only stability test: polls the API status on a fresh connection every 20 s. |

`../receivers/firetv/spike/adb-client-probe.mjs` is a from-scratch ADB client used to validate key injection. Fire OS 6.7 refuses ADB connections that originate on the TV itself, which is why the receiver app uses the remote API instead.
