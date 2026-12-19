# Receiver releases

The Fire TV receiver is distributed as a signed APK attached to a GitHub release. `node scripts/setup.mjs tv` downloads it and installs it **only if its SHA-256 matches** [`receivers/firetv/release.json`](receivers/firetv/release.json), which is versioned with the source.

## Current release

| | |
|---|---|
| Version | 0.2.0 (versionCode 2), package `dev.gesturetv.receiver` |
| File | `gesturetv-receiver-0.2.0.apk` (41,588 bytes) |
| SHA-256 | `f2443b1ff2bbd654f206fe05a74284f67a654c9bfe0fc80da7c28bb8833bb80b` |
| Signing certificate SHA-256 | `66ac6eb42d5b241c95cb2a3aec5fba35f49fb2a7805d1cfd5d5d39386969eb2b` |
| Min / target SDK | 22 / 25 (Fire OS 5+) |

The APK contains no credentials, addresses or URLs. Every user's Worker URL, setup token, relay home and TV pairing are provisioned on their own TV at setup time.

## Verify a downloaded APK

```sh
shasum -a 256 gesturetv-receiver-0.2.0.apk                       # must equal the SHA-256 above
$ANDROID_SDK_ROOT/build-tools/34.0.0/apksigner verify --print-certs gesturetv-receiver-0.2.0.apk
# "Signer #1 certificate SHA-256 digest" must equal the signing certificate above
```

Later releases must be signed with the same certificate; Android refuses an in-place update signed by a different key.

## Build

Requirements: JDK 17, Android SDK command-line tools with `platforms;android-25` and `build-tools;34.0.0`. No Gradle and no third-party libraries.

```sh
receivers/firetv/app/build.sh
```

The script compiles resources (aapt2), Java 8 bytecode (javac), DEX (d8, min API 22), aligns (zipalign) and signs with APK Signature Schemes v1, v2 and v3 (apksigner). It writes:

```
receivers/firetv/app/build/release/
  gesturetv-receiver-<version>.apk
  gesturetv-receiver-<version>.apk.sha256
  signing-certificate.sha256
```

**Reproducible:** entries carry fixed timestamps and no extra attributes, so with the same sources, toolchain versions and key, two builds are byte-identical (checked for 0.2.0). Other JDK or build-tools versions may produce different bytes.

**Signing key:** `~/.gesturetv/receiver-signing.p12` (password in `receiver-signing.pass`), created by the first build if absent and never stored in the repository. Override the directory with `GESTURETV_KEY_DIR`. A build signed with your own key works the same, but its certificate differs from the published one: `setup.mjs tv --apk <file>` installs it and says it is not the published release. **Maintainers:** keep an offline backup of the release key; losing it means users must uninstall (and re-pair) to update.

## Publish a release (maintainers)

1. Bump `VERSION_NAME` / `VERSION_CODE` in `receivers/firetv/app/build.sh`, build, and run the physical test checklist on a TV.
2. Update `receivers/firetv/release.json` (`version`, `apk`, `url`, `sha256`) and the table above; commit.
3. Tag `receiver-v<version>` and create a GitHub release with the APK and its `.sha256` file attached.
4. Confirm `node scripts/setup.mjs fetch-apk` downloads and verifies it.
