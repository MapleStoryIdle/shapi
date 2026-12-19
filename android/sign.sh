#!/usr/bin/env bash
# Run only after building. The key is materialized outside the output tree.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
tools="${ANDROID_HOME:?}/build-tools/35.0.0"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
case "${1:-test}" in
    test)
        package=io.github.maplestoryidle.shapi.preview
        name=shapi-android-test.apk
        export STORE_PASSWORD=$(openssl rand -hex 24)
        export KEY_PASSWORD="$STORE_PASSWORD"
        alias=preview
        keytool -genkeypair -alias "$alias" -keystore "$work/key" -storepass:env STORE_PASSWORD \
            -keyalg RSA -keysize 2048 -validity 3650 -dname "CN=SHAPI Preview"
        ;;
    release)
        package=io.github.maplestoryidle.shapi
        name=shapi-android.apk
        alias=${ANDROID_KEY_ALIAS:?Missing signing alias}
        : "${STORE_PASSWORD:?}" "${KEY_PASSWORD:?}" "${ANDROID_CERT_SHA256:?}"
        [[ "$ANDROID_CERT_SHA256" =~ ^[0-9a-f]{64}$ ]] || exit 2
        printf %s "${ANDROID_KEYSTORE_BASE64:?}" | openssl base64 -d -A > "$work/key"
        unset ANDROID_KEYSTORE_BASE64
        ;;
    *) exit 2 ;;
esac
"$tools/aapt2" dump badging out/unsigned.apk > "$work/info"
grep -Fq "package: name='$package'" "$work/info"
grep -Fq "launchable-activity: name='io.github.maplestoryidle.shapi.MainActivity'" "$work/info"
grep -Fq "targetSdkVersion:'35'" "$work/info"
test "$(grep '^uses-permission:' "$work/info")" = "uses-permission: name='android.permission.INTERNET'"
"$tools/apksigner" sign --ks "$work/key" --ks-key-alias "$alias" --ks-pass env:STORE_PASSWORD \
    --key-pass env:KEY_PASSWORD --v1-signing-enabled false --v4-signing-enabled false --out "$work/signed.apk" out/unsigned.apk
unset STORE_PASSWORD KEY_PASSWORD
"$tools/zipalign" -c 4 "$work/signed.apk"
"$tools/apksigner" verify --verbose --print-certs "$work/signed.apk" > "$work/cert"
grep -q 'Verified using v2 scheme .*: true' "$work/cert"
if [[ "$name" = shapi-android.apk ]]; then
    grep -Fxq "Signer #1 certificate SHA-256 digest: $ANDROID_CERT_SHA256" "$work/cert"
fi
mv "$work/signed.apk" "out/$name"
echo "Verified $package: out/$name"
