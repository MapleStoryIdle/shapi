# 内置 CLI 首期：本地验收

2026-12-18，macOS arm64，Bun 1.3.11。代码版本 Hub/Web 1.0.7，Runner 1.1.109。仅本地测试，未部署、未发布。以下为首期基线；日志限额以文末 1.1.110 复验为准。参见[能力与审批设计](05-builtin-cli.md)。

## 功能与权限

| 验证 | 实际结果 | 可复跑证据 |
| --- | --- | --- |
| 首次启动、升级与停用 | 内置无待信任状态，首次查帮助不写注册文件；保留旧项目、动作和到期限制；停用后重启仍拒绝；同名外部程序不能覆盖 | `cli/src/modules/cliPlugins/plugins.test.ts` |
| Agent 路径 | 实际启动隔离 Runner、stdio MCP 和 CLI 子进程，能用「建表」找到 `db execute`，帮助标记逐次审批。没有 `db_execute` MCP 工具。未配置日志的 doctor 返回 `BINDING_REQUIRED` | `bun cli/scripts/verify-cli-plugins.ts` |
| Web 主人 | 只有工作区主人 Web cookie 通道接收决定；其他用户、跨工作区、会话或项目不匹配被拒。携带替换 SQL 的决定被拒。Web 展示目标和 SQL，提交只含决定、会话、目录、票号 | `hub/src/web/routes/machines.test.ts`、`web/src/routes/plugins.test.tsx` |
| 数据变更 | 临时加密凭证库 + 实际内存 SQLite；模拟 Bun.SQL 的连接和会话设置。审批前为 new，两个并发同意仅一次将数据改成 paid；逐次批准后建表、插入、删除行、删表均生效。回执只在原会话可见 | `cli/src/modules/credentials/index.test.ts` |
| 拒绝路径 | 生产、临时、其他项目连接，Agent 自批、改 SQL、拒绝后重放、超时、停用、旧修订、凭证撤销均未执行；只读查询拒绝写入 | 同上、`cli/src/modules/database/index.test.ts` |
| 日志 | 真实回环 HTTP，模拟 Docker 纯文本及 Portainer 多路帧；验证固定路径、令牌、时间、过滤、敏感行剔除、截断、撤销、跨目录、调用次数及禁止自定义目标 | `cli/src/modules/credentials/index.test.ts` |
| 资源上限 | 只读请求在停用时中止并关闭连接；同一插件同时只运行一次，超量返回 BUSY；结果不超过 12 KiB | `cli/src/modules/database/index.test.ts`、`cli/src/modules/cliPlugins/plugins.test.ts` |

## 实测

`bun cli/scripts/bench-builtin-cli.ts --logs`。三个独立进程，取中位数。前后均为同一查询「数据库表结构」，预热 20 次后顺序执行 500 次；改动前需先显式授权原内置 db，改动后无需授权。基线在改动前用等价临时脚本测量，可在旧代码树中复制本脚本并设置 `BEFORE=1`（不加 `--logs`）。本地读策略文件，业务数据库使用计数替身，非数据库网络性能测试。

| 500 次能力搜索 | 改前 | 改后 |
| --- | ---: | ---: |
| 总墙钟时间 | 10 ms | 11 ms |
| 进程 CPU 时间 | 17 ms | 22 ms |
| 进程峰值 RSS | 103 MiB | 99 MiB |
| 平均结果大小 | 387 B | 391 B |
| 业务数据库调用 / 检索期 fsWrite 增量 | 0 / 0 | 0 / 0 |
| 首次使用后注册 JSON 文件数 | 1 | 0 |

平均每次多约 10 µs CPU。RSS 包含 Bun 启动及预热，基线范围 99–109 MiB，不能据此推断节省 4 MiB。fsWrite 是系统计数器，不等于物理磁盘写入字节。

- 日志：同一进程启动 HTTP 夹具，每次返回 176,400 B。10 次串行搜索共 10 个请求，CPU 中位数 14 ms，进程峰值 RSS 较开始增加 14 MiB（含 HTTP 服务、客户端和运行时缓冲，不是每次常驻占用）。再发 2 个并发调用，只有 1 个到达服务端，另一个返回 BUSY。最大输出 11,446 B。单源注册表 1,447 B，检索期间 mtime 未变、fsWrite 增量 0。未绑定凭证的合成源；真实凭证调用另有原有凭证库审计写入。
- 100 个模拟外部插件、1,000 个动作，200 次索引查询 p95 0.198 ms，Runner 端 10 个 MCP 工具、schema 8,611 B，与 1、10 个插件组完全相同。全量 stdio 工具 17 个。
- 写入申请只保存在 Runner 内存，每会话 1 条，每 Runner 最多 8 条，单条 SQL 上限 8,192 字符，5 分钟到期，最多 1 个清理定时器。审批不占用等待中的数据库连接。凭证调用会更新既有加密审计文件，未将 SQL 放入注册表或审计字段。

## 测试范围

`bun typecheck` 通过。`bun run test` 通过，包括移动布局检查；补充读请求中止和旧授权迁移测试后重跑完整 CLI 套件、Web 插件及 Hub 机器路由测试。按各包最后一次完整套件汇总：CLI 1,822 通过 / 14 跳过，Hub 1,127 通过 / 3 跳过，Web 2,912 通过，shared 278 通过。合计 6,139 通过、17 跳过、0 失败。

未验证真实 MySQL/PostgreSQL 或远端 Docker/Portainer。MySQL 深度结构检查使用 MySQL 8 系列的表达式索引和 CHECK 元数据；PostgreSQL 写操作使用 public。上线前需在授权的非生产服务核对方言、驱动影响行数、账号权限与代理配置。没有对用户数据库、容器或线上服务执行变更。
## Runner 1.1.110 日志限额复验

- 仅内置 `logs search`：每台 Runner 跨会话并发 3，单次上限 102,400 B（UTF-8 JSON，预留命令行换行）。超额请求立即返回 `BUSY`；停用、变更绑定、撤销凭证会取消在途查询。其他动作仍用原限额。
- 本机 HTTP 中文及引号转义夹具：4 个同时调用，3 个请求到达上游，峰值并发 3；3 个结果各 101,785 B，均带截断标记；另 1 个返回 `BUSY`。
- `bun cli/scripts/bench-builtin-cli.ts --logs`：相同 176,400 B 上游响应，10 次串行的 CPU 中位数 14 ms、峰值 RSS 增量 14 MiB、fsWrite 增量 0，与原基线相同。返回量由 11,446 B 增至 21,958 B（100 条限制）；并发测试由 2 进 1 改为 4 进 3。
- `bun run typecheck:cli` 通过，`bun run test:cli src/modules/cliPlugins/plugins.test.ts src/modules/credentials/index.test.ts` 32 项通过。未部署。
