# CLI 插件：本地实现与验收

## 自动接入验收（Runner 1.1.113、Hub/Web 1.0.9 源码）

[接入指南](../../guide/external-cli.md)。本地测试，不是线上部署。复现命令从仓库根目录依次运行：

- `bun cli/scripts/verify-cli-plugins.ts`：隔离临时目录、真实 Bun Runner 回环服务、stdio MCP 和 CLI 子进程；测试程序由脚本创建，主人决定通过 Runner 管理入口提交，不连接线上 Hub。发现 → 检查 → 导入 → 未授权刷新共启动候选程序 **0 次**；确认后执行 `--version`、`--help`，重复确认被拒；刷新再次检查版本与帮助；最后 `status --json` 返回 `ready`，未开放 `remove`，未返回内部字段。
- `bun run test:cli src/modules/cliPlugins`：21 项通过。包括已有清单、无清单生成、停用和策略关闭、来源替换、票据重放、取消、过期、会话失效、跨 Runner 和申请数量限制。
- `bun run test:hub src/web/routes/machines.test.ts`：21 项通过。真实路由配合模拟 RPC，非主人和跨工作空间确认均返回 403，注入路径返回 400。
- `bun run test:web src/routes/plugins.test.tsx`：9 项通过。模拟 API，验证确认或拒绝提交显示项的票据，批量信任排除申请。
- `bun typecheck`、`bun run test`：全量测试 6,171 通过，17 跳过，0 失败，移动布局检查通过。

单次合成数据测量，不是线上延迟保证。100 个临时候选文件、5 页真实文件系统发现耗时 2.26 ms、CPU 4.31 ms，注册表修改时间不变，没有启动候选。另以 100 个插件、每个 10 个动作测内存索引，200 次查询 P95 0.197 ms，CPU 合计 52.1 ms；加载时 JS 堆增量约 977 KiB。注册 1、10、100 个插件的 MCP Schema 大小一致，stdio 工具总数仍为 17。

## 旧版验收

> 历史版本记录。自 Runner 1.1.112 起，外部插件不再按名称内置适配，也不再按项目授权。新配置和权限以[外部 CLI 接入指南](../../guide/external-cli.md)为准。

适用 Runner 源码版本 1.1.108。以下是本地工作区测试，不是已发布版本。

## 怎么用

1. Runner 主人打开 **插件 → CLI 插件**，选择在线 Runner。打开页面或点「重新发现」会检查安装，不执行候选程序。管理端复用工作空间主人 Cookie 限定的 `mcp-settings` 机器 RPC，Agent 无管理命令。
2. 内置 `db` 提供 `tables` 和 `schema`，走现有非生产只读执行器，不取代原有数据库 MCP。外部已知名称在 `~/.local/bin`、`/usr/local/bin`、`/opt/homebrew/bin` 查找。主人可用 Runner 环境变量 `SHAPI_CLI_PLUGIN_DIRS` 增加工具目录（绝对真实路径，macOS/Linux 用冒号分隔），额外目录限 13 个，每个只看前 256 项，不递归，不接受软链。无适配器的可执行文件只显示「待适配」，不猜测安全命令。
3. 独立工具可随包提供 [typed-flags-v1 清单](04-cli-plugins.md#33-独立-cli-的零代码接入约定)。文件名为 `<可执行名>.shapi-plugin.json`，插件 ID 与程序名相同。允许枚举、有界整数、受限文本；结果仅提取声明的顶层标量。版本输出最后一个词应为形如 `1.2.3` 的版本，动作帮助需包含声明的 flag。授权前核对程序和清单：CLI 在本机以 Runner 用户身份运行，独立环境不是操作系统沙箱。
4. **需要凭证时**：插件清单顶层增加 `"credentialKind":"token"` 或 `"credentialKind":"login"`。在「插件 → 凭证」选择同一 Runner，填写插件 ID，选择「仅此项目」或「本机」。只能由主人在插件授权页明确选择凭证。项目凭证不能升级为本机授权；同名、过期、撤销都不会改用另一份。非数据库本机凭证不参与项目默认选择。凭证与插件的范围相互独立：可以仅允许一个项目使用本机凭证。一个插件在一个 Runner 分区内当前保留一份有效授权，重新授权替换旧范围。
5. 在「授权」中选项目或本机、动作、有效期及可选凭证。外部工具才可授权本机所有受管项目；默认按项目、永久信任，可改为 1、7、30 或 90 天。永久只表示没有到期日，不包含未来版本，不延长凭证有效期。版本与帮助探测不注入凭证；业务命令按需注入 `SHAPI_PLUGIN_TOKEN` 或 `SHAPI_PLUGIN_USERNAME` / `SHAPI_PLUGIN_PASSWORD`。记忆只返回别名、环境、类型、作用域和绑定状态，真实值、用户名和凭证 ID 不进入模型。轮换后重新取值，撤销移除可用卡片。不要把密码粘进聊天或项目记忆。
   - 「一键全部信任」只包含待信任、已有适配器、无需凭证的新外部 CLI。核对清单后统一选择范围和期限，逐个校验修订，启用所有已列出的只读操作。失败项单列，不重试；停用、已授权和以后新发现的程序不受影响。
   - 外部清单可选填 `description`（最多 160 字），否则根据动作标题生成卡片简介。

6. 授权程序按摘要复制到私有目录，监视已启用插件所在目录，事件合并 350 ms。勾选「信任此路径的后续版本」才允许同路径、清单及绑定未变的更高版本自动刷新。默认换包需重新授权。帮助和执行前都再核对来源；旧修订不执行业务。停用中止在途调用，仅保留授权范围内的停用提示；取消注册不删除本机程序，再扫描仍可能发现候选。
7. 受管 Agent 用 `memory_search(kind="capability", text="构建号")` 检索，或传 `pluginId`、`actionId`、`detail="usage"` 查动作。知识分支不读插件注册表。工具总开关或 `memory_search` 关闭时不可调用。Runner 用启动时的随机句柄、活跃会话和真实目录核对本地调用；未受管终端、重启前遗留会话没有新句柄。

```sh
shapi plugin list --origin external --json
shapi plugin search "构建号" --json
shapi plugin info release-info --json
shapi plugin help release-info release.lookup --json
# 用帮助中当前的 revision，不要硬编码
printf '%s' '{"service":"orders"}' | shapi plugin run release-info release.lookup --rev "$REV" --input-stdin --json
```

`devcli` 只适配测试日志 `logs.search`。主人需给 Runner 配置独立只读测试工作区，`SHAPI_DEVCLI_TEST_LOGS` 是含 directory（绝对路径）、workspace、source、container、provider（docker 或 portainer）、environment（test）的 JSON。不继承个人默认工作区，不接收 Agent 指定的连接或 LogQL。此适配器依赖 devcli 自身工作区，与上述通用环境变量凭证协议不同。

## 可复现证据

本地工作区在 2026-12-18 的执行结果：

- `bun typecheck` 通过。`bun run test`：CLI 1814 通过 / 14 跳过，Hub 1127 通过 / 3 跳过，Web 2910 通过，shared 278 通过，合计 **6129 通过、17 跳过、0 失败**，移动布局守卫通过。
- 新增永久授权重启恢复、有限期失效、禁止批量恢复已停用插件、批量失败单列测试。一次只探测一个新 CLI，每次只回传对应卡片，不为批量授权反复传输整个列表。
- WebKit 示例数据预览：375、812、1024 px 宽度，20 px 根字号、减弱动态效果，无横向溢出。402 px 卡片文字抽测最低对比度为浅色 5.02:1、深色 6.79:1。
- 以下 stdio、devcli 及成本数据来自 1.1.107 的基线实测，与本次 1.1.108 的 UI 回归分开记录。

仓库根目录顺序运行：

```sh
bun typecheck
bun run test
bun run test:cli src/modules/cliPlugins src/modules/credentials src/modules/capabilities --maxWorkers=2
bun run test:web src/routes/plugins.test.tsx src/routes/plugins/credentials.test.tsx --maxWorkers=2
bun cli/scripts/verify-cli-plugins.ts
```

[验证脚本](../../../cli/scripts/verify-cli-plugins.ts) 启动临时 Runner 回环监听器和真实 stdio MCP 客户端，用独立 Bun CLI 子进程执行测试工具。会话映射为夹具，不需要登录 Hub。授权前启动数为 0，查询返回 `build=42`，未声明字段被去掉；升级 1.0.0 → 1.1.0 后旧 revision 返回 `STALE_REVISION`，停用后 CLI 和同一个 MCP 客户端都返回 `PLUGIN_DISABLED`，没有用法和参数。真实测试工具进程调用顺序（断言逐项相等）：

```text
--version | build --help | build | --version | build --help
devcli version + help only: 0.1.0 logs.search OK (no log requests)
```

[插件测试](../../../cli/src/modules/cliPlugins/plugins.test.ts) 覆盖目录事件自动刷新、停用/重启、旧授权、并发、超时、输出上限、伪造会话与跨项目拒绝；DB 路径用模拟执行器验证策略，不访问业务数据库。[凭证测试](../../../cli/src/modules/credentials/index.test.ts) 使用临时密钥库、加密封装和真实子进程，检查本机复用、项目隔离、拒绝跨插件、轮换回显拦截、撤销后记忆无结果且不再启动进程。Web 使用模拟 API 检验授权、停用和浏览器加密，未部署实机。

### 成本采样（macOS arm64，Bun 1.3.11）

每插件 10 个合成动作。每档加载独立注册表，核对 Runner MCP schema 字节完全一致。预热 20 次，测 200 次纯索引搜索，不计 HTTP、会话校验与磁盘策略读取。断言搜索期间注册表修改时间不变、夹具进程计数不变；未测块设备写入量。下表为单次观测，不代表长期峰值。

| 插件数 | Runner 工具数 / schema 字节 | 索引文件字节 | 搜索 p50 / p95 ms | 200 次 CPU ms | 加载时 RSS 变化 KiB |
|---:|---:|---:|---:|---:|---:|
| 1 | 10 / 8611 | 2345 | 0.003 / 0.005 | 2.2 | 208 |
| 10 | 10 / 8611 | 23441 | 0.024 / 0.032 | 8.6 | 960 |
| 100 | 10 / 8611 | 235481 | 0.171 / 0.191 | 50.2 | 6336 |

100 个插件时 GC 后 JS 堆观测增量约 789 KiB。RSS 含运行时和分配器，不能当作插件净内存。stdio 会话工具总数 17，序列化 12788 字节，启停前后相同；字节数不是模型 token 数。已信任的外部二进制私有副本额外占磁盘（单件上限 64 MiB），未计入索引文件。执行并发每 Runner 2、每插件 1，忙时返回 BUSY；无空闲轮询。

### 交付边界

没有执行来源不明的无清单 CLI，也没有开放 dbcli 任意 SQL、自动安装软件或删除旧 MCP 工具。插件依赖受信本机环境，不可将任意程序声明成「只读」后当作已隔离。现有数据库与记忆授权不被提升。未访问真实业务数据、未修改已安装 Runner、未部署或发布。
## Runner 1.1.112 / Hub 与 Web 1.0.8：外部清单重构复验

以[接入指南](../../guide/external-cli.md)为当前规范。仅本地，未部署。2026-12-18：

- `bun typecheck` 和 `bun run test` 通过：CLI 1,825；Hub 1,129；Web 2,925；shared 279。合计 6,158 通过，17 跳过，无失败。移动布局检查通过。
- `cli/src/modules/cliPlugins/plugins.test.ts`：同一个临时主目录、两套配对和两个会话目录。启动后新建专属清单与独立可执行程序，重新发现时执行次数 0，授权一次后两项目各可调用两个动作。共 1 次版本、2 次帮助和 4 次业务执行；另一配对只有 db、logs。保留 ID、坏清单、修改、删除、伪造旧授权和旧版窄范围授权均有断言。
- `cli/src/modules/credentials/index.test.ts`：本机凭证跨项目，项目凭证不能跨目录，撤销或密钥回显均不返回秘密。`web/src/routes/plugins.test.tsx`：单个与批量授权不提交项目、范围或动作清单。指南 JSON 示例通过实际 manifestSchema。
- `bun cli/scripts/verify-cli-plugins.ts`：真实本机 stdio MCP、CLI 和合成插件子进程，版本替换、旧修订拒绝、停用通过。100 个模拟插件、1,000 个动作，改前 / 后对比：索引搜索 p95 0.201 / 0.206 ms；CPU 50.2 / 54.5 ms（200 次）；JS 堆增量 874 / 995 KiB，RSS 增量 6,464 / 8,528 KiB。单次进程采样，仅供参考；非物理磁盘或端到端延迟。索引测试无额外子进程，注册文件 mtime 不变。三档 1/10/100 个插件的 MCP schema 仍为 8,611 B，stdio 仍为 17 个工具。未访问任何个人 CLI 或业务数据。
