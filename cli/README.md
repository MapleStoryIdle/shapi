# SHAPI CLI / Runner

CLI 启动本地 Agent，会话通过 Hub 同步；Runner 负责远端创建会话和管理本机进程。

## 常用命令

```bash
shapi                 # Claude Code
shapi codex           # Codex
shapi cursor          # Cursor Agent
shapi gemini          # Gemini
shapi opencode        # OpenCode
shapi resume          # 列出可恢复会话
shapi runner status   # Runner 状态
shapi doctor          # 诊断
```

配对与工作空间：

```bash
shapi workspace register --hub <url>
shapi runner pair --hub <url> --name "我的电脑"
shapi runner start --workspace-root <path>
```

新安装使用 `spw...` 登录 Web、`spr...` 配对 Runner。`CLI_API_TOKEN` 和 `hapi` 命令名只保留迁移兼容，不作为新集成入口。

## 开发

源码入口：

- `src/commands/`：命令和参数
- `src/runner/`：Runner 生命周期
- `src/claude/`、`src/codex/`、`src/cursor/`、`src/agent/`、`src/opencode/`：Agent 适配器
- `src/modules/`：插件、能力和凭据
- `src/configuration.ts`：本地配置

```bash
bun run typecheck
bun test
```

完整能力目录使用：

```bash
shapi --hapi-capabilities
shapi <command> --hapi-help-json
```

配置和安全边界以源码、共享 Zod schema、测试和根目录 `AGENTS.md` 为准。
