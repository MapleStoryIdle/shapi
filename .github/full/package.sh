#!/usr/bin/env bash
set -euo pipefail
controls=$(cd "$(dirname "$0")" && pwd)
mkdir packages
mkdir shapi-full
mkdir -p shapi-full/{docs/guide,cli,licenses}
cp source/{LICENSE,NOTICE,README.md} shapi-full/
cp source/docs/guide/{first-run,using-shapi}.md shapi-full/docs/guide/
cp source/cli/{LICENSE,NOTICE} shapi-full/cli/
cp source/cli/tools/licenses/{difftastic,ripgrep}-LICENSE shapi-full/licenses/
cp source/shared/tools/tunwg/LICENSE shapi-full/licenses/tunwg-LICENSE
for platform in linux-x64 linux-arm64 macos-x64 macos-arm64 windows-x64; do
    target=${platform/macos/darwin}
    if [[ "$platform" == linux-x64 ]]; then target=linux-x64-baseline; fi
    binary="source/cli/dist-exe/bun-$target/hapi"
    if [[ "$platform" == windows-x64 ]]; then
        cp "$binary.exe" shapi-full/shapi.exe
        zip -qr "packages/shapi-full-$platform.zip" shapi-full
        rm shapi-full/shapi.exe
    elif [[ "$platform" == linux-* ]]; then
        # Bun reads BUN_BE_BUN before loading any bundled JavaScript. Sanitize
        # only the external entry point, not intentional internal Bun calls.
        mkdir shapi-full/bin
        install -m 755 "$binary" shapi-full/bin/shapi
        install -m 755 "$controls/linux-shapi.sh" shapi-full/shapi
        printf '%s\n' 'Linux：请保留整个 shapi-full 目录。需要全局命令时，给目录里的 shapi 创建软链接，不要只复制启动脚本。' > shapi-full/LINUX.txt
        tar -czf "packages/shapi-full-$platform.tar.gz" shapi-full
        rm shapi-full/shapi shapi-full/bin/shapi shapi-full/LINUX.txt
        rmdir shapi-full/bin
    else
        install -m 755 "$binary" shapi-full/shapi
        tar -czf "packages/shapi-full-$platform.tar.gz" shapi-full
        rm shapi-full/shapi
    fi
done
