# SHAPI

SHAPI 是面向个人开发者的本地优先 Coding Agent 工作台：用一个 CLI、Runner、Hub 和 Web/PWA，统一管理本机与远程的 Agent 会话。

## 当前能力

- **Agent 会话**：Claude Code、Codex、Cursor、Gemini、OpenCode、Kimi、Pi。
- **本地与远程协作**：Runner 启动本机 Agent；Hub 负责认证、权限、同步和持久化；Web/PWA 可继续会话、审批请求和查看实时输出。
- **开发工具**：工作区/文件浏览、终端、Git 分支与变更、代码预览、文件上传下载、会话分享、项目和任务看板。
- **记忆与检索**：搜索、发送时自动引用和夜间学习可分别开关。关闭学习仍可手动保存记忆；自动引用默认关闭。
- **能力与插件**：Capability 检索、MCP、CLI/Skill 路由、凭据隔离、数据库/邮件/流水线等受控插件。
- **自动化与通知**：规则、流水线、日报、监控、语音，以及可选的企业通知连接器。

## 运行关系

```text
CLI / Runner ── Socket.IO ──> Hub ── REST / SSE ──> Web / PWA
                              └── SQLite
```

Hub 不替代 Agent。Agent CLI 仍在你的电脑上运行；Hub 只同步会话和执行受控的远程操作。

## 正式版下载

正式版包含 macOS、Linux、Windows 的完整包，以及 Android WebView 客户端 APK：

**[下载 SHAPI 正式版](https://github.com/MapleStoryIdle/shapi/releases/tag/full-v1.0.55-r1.1.215)**

下载后请使用同一 Release 中的 `SHA256SUMS` 校验完整包。Android APK 需要 Android 8.0（API 26）或更高版本；APK 只保存你输入的 HTTPS Hub 根地址，不内置账号、令牌或服务器凭据。Hub 和 Runner 仍运行在你的电脑或服务器上。

## 对应源码

这个标签是独立的公开源码快照，包含 CLI、Runner、Hub 和 Web 的构建输入、依赖锁文件、使用指南和许可证。发布包由 [GitHub Actions](https://github.com/MapleStoryIdle/shapi/actions/workflows/release.yml) 构建并在各目标平台校验。Android 使用该工作流固定的 [公开源码](https://github.com/MapleStoryIdle/shapi/tree/5abcb590a4a6f75dc989fada69cf32b9ddda5bab/android)，不使用桌面端标签构建。

- [首次配置](docs/guide/first-run.md)
- [日常使用与升级](docs/guide/using-shapi.md)

## 安全与隐私

- 默认使用 HTTPS；Android 拒绝明文 HTTP、自签名证书例外、带令牌登录链接和任意自定义协议。
- 工作区、Runner、插件和凭据按作用域隔离；敏感凭据不写入公开源码或 Release 包。
- 发布包只包含程序、必要文档、许可证和校验文件；不要把会话导出、数据库、日志、私钥或本地配置提交到仓库。

## 文档

- [快速开始](docs/guide/quick-start.md)
- [安装与配对](docs/guide/installation.md)
- [Android 客户端](android/README.md)
- [CLI 参考](cli/README.md)
- [Hub 参考](hub/README.md)
- [Web 参考](web/README.md)
- [工作原理](docs/guide/how-it-works.md)

## 许可证

AGPL-3.0-only。项目沿袭 upstream HAPI/Happy 的部分工作，详见 `cli/NOTICE`。
