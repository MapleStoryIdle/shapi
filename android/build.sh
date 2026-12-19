#!/usr/bin/env bash
# Stock JDK and Android SDK; no third-party Android dependencies or build plugins.
set -euo pipefail
cd "$(dirname "$0")"
mode=${1:-test}
code=${2:-1}
[[ "$code" =~ ^[1-9][0-9]{0,8}$ ]] || exit 2
case "$mode" in
    test) package=io.github.maplestoryidle.shapi.preview ;;
    release) package=io.github.maplestoryidle.shapi ;;
    *) exit 2 ;;
esac
sdk=${ANDROID_HOME:?Set ANDROID_HOME to the Android SDK directory}
tools="$sdk/build-tools/35.0.0"
platform="$sdk/platforms/android-35/android.jar"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work"/{classes,dex} out
rm -f out/unsigned.apk
javac --release 8 -encoding UTF-8 -d "$work" src/Hub.java tests/HubTest.java
java -ea -cp "$work" io.github.maplestoryidle.shapi.HubTest
node --test tests/download.test.cjs
sed -e "s/package=\"io.github.maplestoryidle.shapi\"/package=\"$package\"/" \
    -e "s/io.github.maplestoryidle.shapi.photo/$package.photo/" AndroidManifest.xml > "$work/AndroidManifest.xml"
"$tools/aapt2" compile --dir res -o "$work/res.zip"
"$tools/aapt2" link -o "$work/app.apk" -I "$platform" --manifest "$work/AndroidManifest.xml" \
    --version-code "$code" --version-name "1.0.$code" -A assets "$work/res.zip"
javac -source 8 -target 8 -Xlint:-options -bootclasspath "$tools/core-lambda-stubs.jar:$platform" -encoding UTF-8 -d "$work/classes" src/*.java
jar cf "$work/classes.jar" -C "$work/classes" .
"$tools/d8" --min-api 26 --release --lib "$platform" --output "$work/dex" "$work/classes.jar"
zip -q -j "$work/app.apk" "$work/dex/classes.dex"
"$tools/zipalign" -f 4 "$work/app.apk" out/unsigned.apk
