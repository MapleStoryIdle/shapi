# SHAPI Hub

Hub 是认证、权限、会话同步、记忆、Runner RPC 和 SQLite 持久化服务，同时可提供 Web/PWA 资源。

## 本地运行

```bash
bun run dev:hub
# 或使用单体二进制
shapi hub
```

主要配置在 `src/configuration.ts`：

- `HAPI_LISTEN_HOST` / `HAPI_LISTEN_PORT`
- `HAPI_PUBLIC_URL` / `CORS_ORIGINS`
- `HAPI_HOME` / `DB_PATH`
- `HAPI_REGISTRATION_MODE` / `HAPI_REGISTRATION_SECRET`
- `TELEGRAM_BOT_TOKEN`（可选）

新工作空间使用 `spw...` 建立 Web 会话，Runner 使用 `spr...` + DPoP。`CLI_API_TOKEN` 仅用于旧客户端迁移。

## 源码地图

- `src/web/routes/`：REST API
- `src/socket/`：Socket.IO 与 Runner RPC
- `src/sse/`：实时事件
- `src/store/`：SQLite、会话、记忆和成长数据
- `src/sync/`：消息和状态同步
- `src/configuration.ts`：运行时配置

Web 资源来自 `web/dist`，生产单体程序使用嵌入资源。不要直接修改生成的 `hub/src/web/embeddedAssets.generated.ts`。

## 验证

```bash
bun run typecheck
bun test
```

数据库写入、HTTP 路由、Socket、SSE 和 RPC 都必须保持工作空间隔离。发布和混合部署遵循 `docs/agents/release.md`。
