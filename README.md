# SHAPI · 完整版构建源码

[下载五个平台的可执行包](https://github.com/MapleStoryIdle/shapi/releases/tag/full-v1.0.4-r1.1.74) · [首次配置](docs/guide/first-run.md) · [日常使用](docs/guide/using-shapi.md)

本标签是完整程序 **1.0.4**（内含 Runner **1.1.74**）的独立源码快照。包含 CLI、Hub、Web、共享模块、内置技能、依赖锁文件、补丁和构建脚本。它不是 Runner-only 更新包。开发机器配置、运行数据、历史记录和私有部署脚本不属于本发行版。

## 从源码构建

使用 Bun 1.3.11，在此目录执行。构建需要访问依赖仓库、tunwg 发行包和相应平台的 Bun 运行时。建议在 macOS 或 Linux 上交叉编译。

```sh
bun install --frozen-lockfile --ignore-scripts
bun run build:single-exe
# 或者生成本次发布的全部平台
bun run build:single-exe:all
```

输出：`cli/dist-exe/bun-<平台>-<架构>/hapi`（Windows 为 `hapi.exe`，Linux x64 的目录以 `-baseline` 结尾）。发行包将程序改名为 `shapi` 或 `shapi.exe`。Web 资产已打包，运行时不用另起前端。具体运行方法和校验步骤请看首次配置文档。

## 来源与许可

SHAPI 基于 [HAPI](https://github.com/tiann/hapi)，包含源自 [Happy](https://github.com/slopus/happy) 的代码。请保留 [AGPL-3.0](LICENSE)、[NOTICE](NOTICE)、[CLI 声明](cli/NOTICE) 以及相关第三方组件的许可证。完整包还使用 [Bun](https://github.com/oven-sh/bun/tree/bun-v1.3.11)、[tunwg](https://github.com/tiann/tunwg/releases/tag/v26.01.13%2B359bfa2)、[ripgrep](https://github.com/BurntSushi/ripgrep) 和 [Difftastic](https://github.com/Wilfred/difftastic)。
