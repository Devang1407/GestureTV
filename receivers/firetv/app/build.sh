#!/usr/bin/env bash
# Builds the GestureTV Fire TV receiver APK with the Android SDK command-line
# tools only (no Gradle, no third-party libraries).
#
# Requires: JDK 17, Android SDK "platforms;android-25" and "build-tools;34.0.0".
# The APK contains no credentials. It is signed with a local key kept outside
# the repository (~/.gesturetv/receiver-signing.p12), created on first build.
set -euo pipefail
cd "$(dirname "$0")"

export JAVA_HOME="${JAVA_HOME:-/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home}"
SDK="${ANDROID_SDK_ROOT:-/opt/homebrew/share/android-commandlinetools}"
BT="$SDK/build-tools/34.0.0"
PLATFORM="$SDK/platforms/android-25/android.jar"
KEYDIR="${GESTURETV_KEY_DIR:-$HOME/.gesturetv}"
KEYSTORE="$KEYDIR/receiver-signing.p12"
PASSFILE="$KEYDIR/receiver-signing.pass"
OUT=build
VERSION_NAME=0.2.0
VERSION_CODE=2

for f in "$PLATFORM" "$BT/aapt2" "$BT/d8" "$BT/apksigner" "$BT/zipalign" "$JAVA_HOME/bin/javac"; do
  [[ -e "$f" ]] || { echo "Missing $f (see receivers/firetv/README.md)"; exit 1; }
done

rm -rf "$OUT"
mkdir -p "$OUT/gen" "$OUT/classes" "$OUT/dex"

"$BT/aapt2" compile --dir res -o "$OUT/res.zip"
"$BT/aapt2" link -o "$OUT/base.apk" -I "$PLATFORM" --manifest AndroidManifest.xml \
  --java "$OUT/gen" --min-sdk-version 22 --target-sdk-version 25 \
  --version-code "$VERSION_CODE" --version-name "$VERSION_NAME" "$OUT/res.zip"

"$JAVA_HOME/bin/javac" -nowarn -Xlint:-options -source 8 -target 8 -encoding UTF-8 \
  -bootclasspath "$PLATFORM:$BT/core-lambda-stubs.jar" -d "$OUT/classes" \
  $(find "$OUT/gen" src -name '*.java')

"$BT/d8" --min-api 22 --lib "$PLATFORM" --output "$OUT/dex" $(find "$OUT/classes" -name '*.class')

cp "$OUT/base.apk" "$OUT/unsigned.apk"
# Fixed timestamp and no extra attributes, so identical sources give identical bytes.
touch -t 198001010000 "$OUT/dex/classes.dex"
(cd "$OUT/dex" && zip -q -X -j ../unsigned.apk classes.dex)
"$BT/zipalign" -f 4 "$OUT/unsigned.apk" "$OUT/aligned.apk"

if [[ ! -f "$KEYSTORE" ]]; then
  mkdir -p "$KEYDIR" && chmod 700 "$KEYDIR"
  head -c 24 /dev/urandom | base64 | tr -d '/+=' > "$PASSFILE" && chmod 600 "$PASSFILE"
  "$JAVA_HOME/bin/keytool" -genkeypair -keystore "$KEYSTORE" -storetype PKCS12 \
    -storepass "$(cat "$PASSFILE")" -alias gesturetv -keyalg RSA -keysize 3072 -validity 10000 \
    -dname "CN=GestureTV local build" >/dev/null 2>&1
  chmod 600 "$KEYSTORE"
  echo "Created local signing key: $KEYSTORE"
fi
"$BT/apksigner" sign --ks "$KEYSTORE" --ks-pass "file:$PASSFILE" --out "$OUT/gesturetv-receiver.apk" "$OUT/aligned.apk"
"$BT/apksigner" verify "$OUT/gesturetv-receiver.apk"

# Release artifacts: versioned APK, its SHA-256, and the signing certificate's
# SHA-256 (what users compare against `apksigner verify --print-certs`).
REL="$OUT/release"
mkdir -p "$REL"
APK="$REL/gesturetv-receiver-$VERSION_NAME.apk"
cp "$OUT/gesturetv-receiver.apk" "$APK"
(cd "$REL" && shasum -a 256 "$(basename "$APK")" > "$(basename "$APK").sha256")
CERT=$("$BT/apksigner" verify --print-certs "$APK" | sed -n 's/.*certificate SHA-256 digest: //p' | head -1)
echo "$CERT" > "$REL/signing-certificate.sha256"
echo "Built $APK ($(wc -c < "$APK") bytes)"
echo "  sha256: $(cut -d' ' -f1 < "$APK.sha256")"
echo "  signing certificate sha256: $CERT"
