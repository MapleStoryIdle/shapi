#!/usr/bin/env bash
set -euo pipefail
mkdir packages shapi-full
cp source/{LICENSE,NOTICE,README.md,docs/guide/first-run.md,docs/guide/using-shapi.md} shapi-full/
for platform in linux-x64 linux-arm64 macos-x64 macos-arm64 windows-x64; do
    target=${platform/macos/darwin}
    if [[ "$platform" == linux-x64 ]]; then target=linux-x64-baseline; fi
    binary="source/cli/dist-exe/bun-$target/hapi"
    if [[ "$platform" == windows-x64 ]]; then
        cp "$binary.exe" shapi-full/shapi.exe
        zip -qr "packages/shapi-full-$platform.zip" shapi-full
        rm shapi-full/shapi.exe
    else
        install -m 755 "$binary" shapi-full/shapi
        tar -czf "packages/shapi-full-$platform.tar.gz" shapi-full
        rm shapi-full/shapi
    fi
done
