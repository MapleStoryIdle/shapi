# 快速开始

## 1. 安装 Runner

生产 Hub 提供安装脚本：

```bash
curl -fsSL https://hub.example.com/install.sh | sh
```

自建 Hub 使用对应地址：

```bash
curl -fsSL https://your-hub.example/install.sh | sh -s -- --base-url https://your-hub.example
```

安装器会保留 `~/.hapi` 凭据，并引导创建或加入工作空间、配对 Runner。

## 2. 手动配对

已有 SHAPI 二进制时：

```bash
shapi workspace register --hub https://your-hub.example
shapi runner pair --hub https://your-hub.example --name "我的电脑"
shapi runner start
```

浏览器登录使用一次性 `spw...`，Runner 使用独立的 `spr...` 凭据；两者不能互换。

## 3. 启动会话

```bash
shapi
# 或
shapi codex
shapi cursor
shapi gemini
shapi opencode
```

## 4. 打开 Web

打开 Hub 地址，进入会话列表。手机端可直接使用 PWA；审批、消息和 Runner 状态通过 Hub 实时同步。

## 本地开发

```bash
bun install
bun run dev
```

下一步：

- [安装与配置](./installation.md)
- [工作原理](./how-it-works.md)
- [常见问题](./faq.md)
