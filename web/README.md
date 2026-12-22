# SHAPI Web

React 19 + Vite PWA，用于会话、审批、文件、终端、Runner 和成长中心。

## 开发与验证

```bash
bun run dev:web
bun run typecheck
bun run test:web
bun run build:web
```

移动端安全区、键盘偏移和会话头部遵循 [`MOBILE_LAYOUT_CONTRACT.md`](./MOBILE_LAYOUT_CONTRACT.md)，改动后运行：

```bash
bun run test:mobile-layout
```

## 源码地图

- `src/router.tsx`：路由和页面加载
- `src/components/`：可复用 UI
- `src/routes/`：页面
- `src/hooks/`：查询和 mutation
- `src/api/client.ts`：Hub API
- `src/realtime/`：SSE/实时协作

当前认证优先使用同源 `spw...` 登录换取 HttpOnly Web session；Runner 使用独立的 `spr...`。旧 Token 流程只保留迁移兼容。

代码、测试和 Hub 共享 schema 是行为的权威来源；页面文档只描述用户流程，不复制实现细节。
