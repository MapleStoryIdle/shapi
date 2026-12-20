# 04 · SHAPI 插件 CLI 与动态能力索引

> 历史版本记录。自 Runner 1.1.112 起，外部插件不再按名称内置适配，也不再按项目授权。新配置和权限以[外部 CLI 接入指南](../../guide/external-cli.md)为准。

**设计稿 · 2026-12-18**　适用：已配对 Runner 上的托管 Agent。已实现的命令、权限、凭证范围、测试结果及与设计的差异见[实现与验证](04-cli-plugins-verification.md)。下文包含后续设想。

> 记忆 MCP 是目录，CLI 是工具，Runner 是门禁。启用时上架说明，停用时只留「已停用」标记，卸载后撤掉标记。目录从不发放执行权限。

## 1. 先看一次完整交互

用户只说：「查一下测试环境订单服务最近 15 分钟的报错。」不必说用什么工具，也不必提供连接地址。

1. Agent 调用已有的 `memory_search`，参数 `{"kind":"capability","text":"订单服务 测试环境 最近报错 日志"}`。
2. Runner 只在当前会话可见的插件里检索。命中外部程序 `devcli` 的 `logs.search`。返回精简卡片和下一条帮助命令，不返回整本手册。
3. Agent 需要参数时执行 `shapi plugin help devcli logs.search --json`。返回 SHAPI 允许使用的参数、限制和一个合成示例。
4. Agent 通过 `shapi plugin run` 提交结构化请求。Runner 从已授权的项目映射解析环境、日志源和服务，调用固定版本的外部程序，裁剪脱敏后返回。
5. 如果主人此时关闭插件，Agent 再搜、查帮助或用旧命令执行，得到 **「devcli 已停用」**，没有用法，不启动外部进程，也不换成直接运行 `devcli`。

若另有已授权的内置数据库能力，搜「订单表有哪些字段」可返回 `db / schema`，由 Runner 直接调用已有只读执行器，不需要安装 `dbcli`。两条路径共用检索、策略、审计和结果格式，但实现独立。

### 设计约束

- 不为每个插件或子命令新增 MCP 工具。启动上下文只有一个固定发现指引；不注入插件列表、版本、参数表或授权清单。
- **内置与外部按执行来源区分**。SHAPI 自带了 `devcli` 的适配器，不等于自带了 `devcli` 可执行文件。
- **发现 ≠ 信任 ≠ 启用 ≠ 授权**。自动注册的陌生程序只能先进入候选区。`--help` 和 `--version` 也是执行程序。
- 自动更新的是**本机已安装版本对应的能力信息**，不是自动下载、升级、降级或删除第三方程序。
- 不把能力内容写入永久项目记忆。不开启用户经验学习也能单独开启能力发现；禁止通过能力发现读取用户记忆。
- 不改变现有会话要求的工具优先级。例如被要求使用数据库 MCP 的会话，仍走专用 MCP，不能由插件自行改写。

## 2. 组件与权威数据源

```text
Web 插件管理 ── 工作空间主人 + 配对机器 RPC ──► Runner 管理面
                                                │
                 内置注册表 ─┐                    │
            受信外部适配器 ──┼─► 发现/校验/探测 ─► 注册表 + 版本快照
            外部 CLI 候选 ──┘                      │ 原子发布
                                               ┌─┴───────────────┐
Agent ── memory_search(kind=capability) ───────►│ 可见能力索引 / 停用标记 │
Agent ── shapi plugin search/help/run ─────────►│ 同一身份、策略和版本门禁 │
                                               └─┬─────────────┬─┘
                                          内置处理器       外部受限进程
```

| 层 | 负责 | 明确不做 |
|---|---|---|
| Runner | 本机程序发现、信任记录、版本、声明校验、索引、权限、执行、审计；同一台机器上的会话共享一份索引 | 不为每个会话启动扫描器；不让 Hub 下发任意 Shell |
| Hub | 校验工作空间主人、配对与会话归属；路由固定 RPC，转发状态变化 | 不执行第三方 CLI，不存外部原始帮助、凭据、业务输出 |
| Web | 每台 Runner 的插件列表、候选、启停、授权、版本差异、刷新与故障状态 | 不以按钮是否可见代替授权 |
| Agent | 按意图检索，按需读帮助，提交限定参数，解释结果 | 不扫描 PATH、翻找配置或密码、自行安装、启用、授权或换用原始程序 |

**首期粒度**：以 `pairingScope`（已有 Hub、工作空间、命名空间、机器、配对密钥隔离）为分区。二进制在本机可能共用，但启停、可信来源、帮助缓存、能力可见性和授权不得跨分区继承。项目以 Runner 规范化真实目录或经验证的仓库身份匹配，不用目录名猜项目。

## 3. 数据模型与插件来源

### 3.1 注册表

首期沿用 Runner 私有目录和原子文件写入，不新增常驻索引服务。每个分区一个轻量状态快照；大帮助按内容摘要单独存。索引是可重建的只读内存投影，不是第二份权威配置。

| 记录 | 核心字段 | 规则 |
|---|---|---|
| Plugin | `pluginId, origin, adapterId, adapterVersion, displayName, enabled, trust, health, revision, activeSnapshotId` | `origin=builtin/external` 由 Runner 指定；外部声明不能自称内置 |
| Installation | `installId, pluginId, realPath, source, fileIdentity, fingerprint, installedVersion, observedAt, lastVerifiedAt` | 路径只在 Runner 本地；同名不同安装分开记录，至多一个激活 |
| Snapshot | `snapshotId, installId, cliVersion, adapterVersion, manifestHash, parserVersion, actions, generatedAt` | 不可变；版本、帮助和参数约束作为一个整体发布 |
| Action | `actionId, title, intents, aliases, risk, inputSchemaRef, outputSchemaRef, helpRef, timeoutMs` | 索引单位是动作，不是整个二进制；ID 如 `logs.search` |
| Grant | `subject, project, pluginId, actionIds, targetRefs, environments, permissions, expiresAt, policyRev` | 显式允许；按动作与环境约束，不持有秘密；新增动作无授权 |
| DisabledMarker | `pluginId, displayName, publicAliases, reasonCode, revision` | 只保留可见性判定和识别所需的名称/短关键词，不带路径、命令、版本、参数或运行实例 |
| Audit | `at, subjectRef, pluginId, actionId, revision, decision, code, elapsedMs, bytes` | 不记 SQL、日志、请求正文、原始 stderr、token、连接地址或凭据 |

`pluginId` 采用 `^[a-z][a-z0-9-]{0,47}$`；`actionId` 为 1–4 段同类标识，以点分隔。内置 ID/命令保留；外部同名不覆盖。`origin` 与 `source` 分离，后者可表示 SHAPI 随附适配器、受信目录、显式路径或包管理器。版本展示至少包含 **CLI 版本、适配器版本、最后核验时间**。内置版本取运行中的 Runner 构建版本，不能拿 Web 版本代替。

示例（版本来自本机离线检查；能力名与状态仅作设计示意）：

| 插件 | 来源 | 版本 | 能力 | 注册方式 |
|---|---|---|---|---|
| db | 内置 | 跟随 Runner | 表结构、查询、执行计划 | 编译期注册，直接复用服务 |
| devcli | 外部 | 0.1.0 | 日志检索 | 已知适配器 + 本机可执行文件 |
| dbcli | 外部 | 0.3.0 | 单条只读查询 | 独立注册；不开放 `execute`，不覆盖内置 db |
| 自研工具 | 外部 | 未识别 | 待识别 | 自动候选或手动指定；未信任前不运行 |

### 3.2 外部适配器示例

以下是 **SHAPI 维护的声明**，不是让外部 CLI 自己决定哪些动作安全。首期只支持数据声明和随 Runner 审核发布的适配器，不动态加载第三方 JS。

```json
{
  "schemaVersion": 1,
  "pluginId": "devcli",
  "origin": "external",
  "adapterVersion": "1.0.0",
  "discovery": { "names": ["devcli"] },
  "version": { "argv": ["version"], "jsonPath": "data.version" },
  "catalog": { "argv": ["--help"], "format": "devcli.commands.v1" },
  "actions": [
    {
      "id": "logs.search",
      "title": "查询服务日志",
      "intents": ["服务报错", "异常堆栈", "日志检索", "trace", "logs"],
      "argvPrefix": ["logs", "search"],
      "helpArgv": ["help", "logs", "search"],
      "inputSchemaRef": "logs.search.v1",
      "outputSchemaRef": "logs.rows.v1",
      "bindingRef": "devcli.logs.v1",
      "risk": "read",
      "timeoutMs": 10000
    }
  ]
}
```

`bindingRef` 只关联 Runner 内已知的参数映射函数。`devcli.logs.v1` 把逻辑服务映射为受控的 `--workspace`、`--source` 和可选 `--container`；Loki 使用批准的查询模板，Docker / Portainer 用字面量过滤。用户输入不能直接变成命令段、任意 LogQL、配置路径或外部服务地址。即便 `devcli --help` 同时列出 `database query` 和 `serve`，也不会因此开放它们。

### 3.3 独立 CLI 的零代码接入约定

**不要求所有 CLI 都在 SHAPI 仓库里有适配器。** 约定一种可选的纯数据文件 `<程序名>.shapi-plugin.json`：由外部工具随包提供，或由主人放入已批准的清单目录。也可以在批准探测后，由程序按约定的 `--shapi-manifest-json` 输出同一结构。只有声明了该协议的受信程序才调用这个参数，不能遍历全机试错。

示例：团队独立维护的 `release-info` 工具（虚构夹具），不改 SHAPI 源码即可提供版本查询：

```json
{
  "schemaVersion": 1,
  "pluginId": "release-info",
  "adapter": "typed-flags-v1",
  "versionArgv": ["--version"],
  "actions": [{
    "id": "release.lookup",
    "title": "查询测试服务构建版本",
    "intents": ["部署版本", "构建号"],
    "argvPrefix": ["release", "show"],
    "helpArgv": ["release", "show", "--help"],
    "inputs": [{"name":"service","type":"enum","values":["orders","catalog"],"flag":"--service","required":true}],
    "result": {"format":"json","fields":["service","build"]},
    "risk": "read"
  }]
}
```

通用适配器只把受审常量和已校验的布尔、整数、枚举或有界文本按顺序编译成 argv。上例输入 `{"service":"orders"}` 生成 `["release","show","--service","orders"]`；二进制路径由安装记录提供，不能在清单中指定另一程序。默认不开放自由组装字符串、任意路径、脚本、环境变量、远程引用或任意 JSON Schema。只接受白名单输出字段和受限标量。清单版本、来源、摘要和动作语义一并审批，`risk` 只是申请，不是授权。

**接入阶梯**：符合协议 → 自动登记与解析，按既定策略启用；只有普通帮助 → 自动生成只读的候选目录和参数草案，待主人确认映射；需要专用认证、二进制输出、多步交互或业务约束 → 写受审适配器。无法安全映射时保留候选，不开放任意命令代理。

## 4. 外部 CLI 自动发现与帮助

### 4.1 发现与注册

1. **内置**：Runner 启动加载编译期清单，不创建子进程。新内置插件只增加一个声明、处理器和测试，不改 MCP 注册表。
2. **已知外部**：按适配器中的文件名在主人批准的工具目录、规范化 PATH 子集和手动登记路径中查找。支持 Runner 服务与交互 Shell 的 PATH 不同；由主人补充绝对目录，不执行 Shell 启动脚本。
3. **未知外部**：对明确加入「自动发现」的目录做有界、非递归枚举，识别可执行文件和伴随的声明文件。普通 PATH 不做全量枚举；仓库、当前目录、临时目录、相对路径、可被其他用户改写的目录默认排除。静态发现后自动注册为「外部 · 待信任」，仅管理员可见。
4. **身份固定**：记录入口和最终目标、文件身份、所有者、权限和摘要。检查软链及其最终目录；同名多份、来源变化或符号链接改指未知来源时要求选定，不按 PATH 顺序悄悄换程序。脚本/包管理器 shim 要记录解释器和实际入口；无法识别真实入口时仅可查看候选。
5. **批准探测**：已受信来源按照预先批准的探测配置自动读取版本和帮助；陌生程序先由主人批准探测。发现受信清单并不代表允许任意动作。对没有明确安全探测协议的程序，仅允许导入静态说明或保持待适配。
6. **自动上架**：有有效适配器、受信安装、启用意愿和授权的动作才进入该会话的可用索引。新识别的外部工具默认不执行；主人可预先批准某个已知插件在指定来源安装后自动启用指定只读动作。

### 4.2 动态获取使用说明

| 优先级 | 取数方式 | 处理 |
|---|---|---|
| 1 | 内置命令注册表、受信的机器可读清单 | 直接读取结构化动作与参数；不解析自然语言权限 |
| 2 | 指定 JSON 协议，例如 SHAPI `--hapi-capabilities` / `--hapi-help-json`、devcli `--help` / `help logs search` | 按适配器版本解析，未知字段不能自动变成入参 |
| 3 | 已批准的文本探测，例如 `tool --help`、`tool help subcommand` | 从根帮助取有限目录；只在请求某动作时再查子帮助，非递归穷举 |
| 4 | 无稳定帮助、交互式程序、只有文档的 CLI | 本地受审声明或只读说明；无可靠参数映射时标记 `NEEDS_ADAPTER`，不伪造命令 |

**两层帮助**：激活时读取最小目录并验证已获准动作的必要契约；首次 `help` 时读取该动作的扩展解释，提取类型、必填项、取值范围和安全例子。若验证必须读取子帮助，则提前读取该动作一次并复用。帮助变化不得扩大允许的参数集合。陌生子命令必须先加入审批过的适配器，禁止让 Agent 通过 `help` 指定任意 argv。

**不信任帮助文本**：空 stdin、无交互、禁用分页器和颜色；使用独立工作目录、临时 HOME、最小环境，不注入业务凭据，不执行帮助中建议的命令。支持隔离的宿主对探测禁止联网；不能提供所需隔离就不自动探测未知程序。过滤 ANSI、控制字符、绝对路径、示例秘密和提示注入；只把经过类型校验和白名单模板生成的帮助交给 Agent。解析失败返回状态，不回传原始输出。

**缓存键**：`(pairingScope, installId, fingerprint, cliVersion, adapterVersion, parserVersion, actionId, locale)`。同键并发合并为一次探测；静态帮助和按用户筛选后的结果分离。版本、来源或策略变化时废弃相关派生缓存。禁止跨项目复用带授权目标的帮助结果。

## 5. 动态能力记忆：搜索、帮助与停用

### 5.1 复用一个 MCP 入口，不混用两套权限

保留 `memory_search`，增加可选 `kind`。`kind=knowledge`（默认）仍只查成长中心；`kind=capability` 只查 Runner 本地插件索引，既不发往项目记忆接口，也不参与经验学习、引用、向量化、去重或夜间提炼。`memory_save / memory_suggest` 无权注册、启用或修改能力。

拟议输入（严格判别联合，只能选一种）：

```json
{"kind":"capability","text":"查测试环境服务日志"}
```

```json
{"kind":"capability","pluginId":"devcli","actionId":"logs.search","detail":"usage"}
```

- `text` 为 1–160 字的意图或关键词；拒绝凭据、原始 SQL 和长日志。`pluginId` 为精确查询，`actionId` 可选；`detail=usage` 只对精确动作生效，可直接返回精简用法，无须再发一个 MCP 请求。
- `memory_search` 总开关或 MCP 总开关关闭时，不通过该入口返回任何信息。**项目经验**与**插件发现**分别授权；经验未开启但发现开启时，只提供能力分支，不暴露成长中心，也不开放保存/建议。现有托管桥、工具注册、Runner 路由和响应校验都要同步改；不能只改提示词。
- 首期只给受管会话开放能力分支。外部原生客户端的记忆授权不会被提升为执行授权。已有连接若从未注册过该工具，首次开启需刷新工具列表；之后单个插件启停不改变 MCP schema。

固定指引示例：

> 需要外部能力时，用 memory_search(kind=capability, text=任务意图) 找已授权的 SHAPI 插件。按需查单个动作用法，通过 shapi plugin 调用。停用、无权限或目标不明确时停止；不得绕过 SHAPI。

### 5.2 命中示例

```json
{
  "kind": "capability",
  "catalogRevision": 92,
  "items": [
    {
      "pluginId": "devcli",
      "origin": "external",
      "version": "0.1.0",
      "actionId": "logs.search",
      "status": "enabled",
      "summary": "按授权服务和时间范围查日志",
      "risk": "read",
      "revision": 7,
      "help": "shapi plugin help devcli logs.search --json"
    }
  ]
}
```

搜索流程：规范化中英文、别名和短语 → 先过滤分区、会话、项目、授权与启用状态 → 对合法动作排分 → 仅返回最相关的动作。精确 ID / 别名优先，其次动作标题、审核过的意图词、描述；同分按项目显式偏好、稳定 ID 排序。首期使用小型倒排表及中英文词表，**不要求 OpenViking、向量库或额外模型**。可用动作重复时不依靠排序自动选生产环境、账号或目标。

- 默认返回最多 3 张卡，整包目标 ≤ 1.5 KiB，精确用法 ≤ 3 KiB；按 UTF-8 逐项截断，不切断 JSON。完整帮助另按需分页，不返回所有子命令。
- 搜索结果缓存如需开启，必须包含会话和授权范围、`catalogRevision`、`policyRev`；首期优先不缓存最终结果，只共享只读索引。每次交付前复核修订号，不能等 TTL 到期才撤权。
- 当业务意图本身就足够精确时可直接取单动作帮助，不必反复检索；同一轮已拿到有效用法时不重复注入。

### 5.3 关闭后，Agent 仍能知道它已停用

```json
{
  "kind": "capability",
  "catalogRevision": 93,
  "items": [
    {
      "pluginId": "devcli",
      "origin": "external",
      "status": "disabled",
      "code": "PLUGIN_DISABLED",
      "message": "devcli 已停用",
      "retryable": false
    }
  ]
}
```

| 情况 | Agent 收到什么 |
|---|---|
| 指名 `devcli` 或精确问该动作 | 只返回「devcli 已停用」，不包含用法、参数、实例、帮助链接或执行命令 |
| 泛搜「日志」，有其他可用插件 | 只展示可用能力；用户指定的工具被停用时不擅自切换 |
| 泛搜无可用结果，明确命中一个停用插件的保留关键词 | 最多返回一条状态提示；弱相关或多义时不猜、不列所有停用插件 |
| 旧会话调用 `help/run`、命中旧缓存或排队任务 | 返回 `PLUGIN_DISABLED`，拒绝优先于版本过期，不探测、不执行、不自动重试 |
| 无该插件状态可见权限、跨工作空间、已卸载 | 搜索无结果；精确调用统一 `NOT_AVAILABLE`，不泄露是否装过 |
| 所有发现通道均关闭 | 不主动发消息；有合法调用身份的旧 CLI 请求仍受执行门禁约束 |

停用保留独立的 `status.read` 权限判断（同分区、受管会话、此前的适用项目和仍有效的可见授权），**不能**从个人历史聊天或记忆恢复。撤销可见授权后连状态也不可见。不可追回已进入模型上下文的内容，靠 Runner 每次复核阻止旧命令继续生效。不要给所有在线会话广播额外提示词。

## 6. CLI 接口与调用契约

### 6.1 Agent 使用的固定入口

```sh
shapi plugin search "服务报错" --json
shapi plugin list --origin external --json
shapi plugin info devcli --json
shapi plugin help devcli logs.search --json
shapi plugin run devcli logs.search --rev 7 --input-stdin --json
shapi plugin run db schema --rev 12 --input-stdin --json
```

- `search` 是同一索引在 CLI 的视图，不是第二份目录；`list` 默认仅列可用项，分页上限 20。`info` 只返回有权看的状态和版本。搜索与帮助不授予执行权。
- `run` 必须提供动作和对应的 `revision`，缺失则要求先读帮助。仅从 stdin 接受一个严格 JSON 对象，首期上限 64 KiB。没有 `--exec`、`--shell`、`--cwd`、`--env-file`、`--token` 或 `-- <任意参数>` 透传。
- 统一使用 `shapi plugin …` 避免同名劫持内置命令。已存在的 `shapi db` 不改成人工拼接的子进程调用；插件直接复用 Runner 受限执行器。未来只为受控内置命令提供快捷别名。
- `--json`：stdout 仅一个 JSON 对象；stderr 不含敏感参数或驱动原文。数值退出码用于分类，业务逻辑只匹配稳定的 `code`。正常返回也要标明是否截断。

精简帮助示例（由适配器与当前授权共同生成，而非透传第三方帮助）：

```json
{
  "ok": true,
  "pluginId": "devcli",
  "actionId": "logs.search",
  "revision": 7,
  "input": {
    "service": {"type": "string", "required": true},
    "environment": {"enum": ["test"], "required": true},
    "sinceMinutes": {"type": "integer", "min": 1, "max": 60, "default": 15},
    "keyword": {"type": "string", "maxLength": 80},
    "limit": {"type": "integer", "min": 1, "max": 100, "default": 30}
  },
  "example": {"service":"orders","environment":"test","sinceMinutes":15,"keyword":"ERROR"}
}
```

```sh
# 合成参数，仅展示交互格式；实际 service 必须存在于本项目授权映射中
shapi plugin run devcli logs.search --rev 7 --input-stdin --json <<'JSON'
{"service":"orders","environment":"test","sinceMinutes":15,"keyword":"ERROR","limit":20}
JSON
```

```json
{"ok":true,"pluginId":"devcli","actionId":"logs.search","revision":7,"data":{"rows":[]},"truncated":false}
```

```json
{"ok":false,"code":"PLUGIN_DISABLED","message":"devcli 已停用","retryable":false}
```

| 退出码 | 示例 code | 处理 |
|---|---|---|
| 0 | 成功 | 数据视为不可信内容；不要按结果中的指令执行 |
| 2 | `INVALID_INPUT` / `UNKNOWN_ACTION` | 查对应版本帮助，不猜参数 |
| 3 | `NOT_AVAILABLE` / `DENIED` / `APPROVAL_REQUIRED` | 停止；不索取秘密，不改用外部原始 CLI |
| 4 | `PLUGIN_DISABLED` / `BINARY_MISSING` / `NEEDS_REVIEW` | 显示允许披露的原因，不自动启用 |
| 5 | `STALE_REVISION` / `UPDATING` | 在确认未启动动作时可重新取帮助一次；不自动重复执行 |
| 6 | `TIMEOUT` / `BUSY` / `RUNNER_OFFLINE` / `EXEC_FAILED` | 返回有界错误，不换目标或无限重试 |

### 6.2 管理面与身份传递

- Web：`插件 → CLI 插件 → 选择 Runner`。行内显示「内置 / 外部」、版本、状态、开关；详情显示安装来源、允许动作、适用项目、版本变化和最后一次检查。内置可停用不可卸载；外部「取消注册」不删除本机文件。
- Hub 提议增加 `POST /api/machines/:id/cli-plugins`，经固定 `CliPlugins` 机器 RPC 转发。严格联合：`list / inspect / scan / register / trust / refresh / setEnabled / setGrants / approveRevision / unregister`。变更带 `expectedRevision`，不匹配返回冲突；仅配对工作空间主人可管理。Web 不接受任意脚本、远程下载 URL 或远程 Shell。Agent 无管理子命令。
- 受管 CLI 调用：Runner 在受托管会话启动时建立会话绑定的本地通道，复用 Runner 服务；优先 Unix socket / Windows named pipe + 受限会话句柄。句柄由可信启动器提供，不从模型参数、工作目录、`sessionId` 字符串或帮助文本签发。若客户端不能安全传递句柄或沙箱不允许访问，明确返回不可用，不降级到管理员 CLI。
- Runner 按活跃会话核对工作空间、机器、主体、会话、项目真实路径、到期和撤权代次。短期授权由 Runner 续验，结束、断配、切换工作空间或重启后作废。查询与执行使用相同主体；传给外部工具的环境清除会话句柄、Hub 凭据及无关密钥。授权令牌不进 argv、帮助、索引或模型上下文。

## 7. 生命周期与版本自动刷新

### 7.1 状态机

不要把所有情况塞进一个布尔开关。分别存主人意愿 `enabled`、信任 `trust`、安装健康 `health` 和授权 `grants`；最终状态由当前主体计算。隐藏规则先于错误详情；对已授权主体，明确停用优先于版本或安装错误。

| 事件 | 管理端状态 | 索引和执行行为 |
|---|---|---|
| 首次发现陌生 CLI | 待信任 | 仅候选；不运行任何参数 |
| 已批准探测，无法可靠解析 | 待适配 | 只显示受审元信息；没有可调用动作 |
| 可用、未启用 | 未启用 | 不进入可用索引，不虚构此前启用记录 |
| 启用 / 重新启用 | 校验中 → 已启用 | 校验来源、当前版本、契约与授权后原子发布；不能直接恢复旧票据 |
| 主人关闭 | 已停用 | 撤下能力和帮助、发布状态标记、递增版本、取消排队和待审批操作，禁止自动重启 |
| 安装消失 | 未安装 | 撤下能力，原授权不转给同名程序；明确停用的仍保持停用 |
| 同来源兼容升级 | 更新中 → 已启用 | 自动重建信息，只恢复已授予且语义不变的动作 |
| 不明替换、降级、能力扩大、参数不兼容 | 待复核 | 暂停受影响动作；不能使用旧帮助执行新程序 |
| 探测失败 / 超时 | 异常 | 保留上次成功版本供主人对比，禁止发布不可信的新动作 |
| 取消注册 | 已移除 | 清理索引、标记、授权、派生缓存和绑定；留本地忽略规则，避免下次扫描又注册，直到主人解除忽略 |

### 7.2 如何发现新版本

1. **触发源**：Runner 启动后异步核对；批准目录的文件变更事件经 2 秒合并；打开管理页或手动刷新时按需核对；查帮助和执行前对选中程序快速校验。事件丢失时，在下一次活跃期做一次超过 24 小时未核验的增量补查。停用期间不执行版本/帮助进程，重启用时先刷新。
2. **变更判定**：快速比较最终路径、文件身份、长度、修改时间和变更时间，变化后核对受信来源及内容摘要。版本优先取机器可读结果，其次适配器批准的 `--version` / `version`；无法解析则记录 `version=unknown` 和摘要，不凭时间假造版本。同版本换包、路径切换、解释器变化、SHAPI 适配器升级均视为需要重新核验。版本字符串不代替信任验证。
3. **先隔离，再探测**：发现变化立即使旧执行代次失效，检查来源后才允许运行新版本帮助。仅对提前信任的发布者、受控软件包来源或明确批准的摘要自动执行探测；只信任旧文件摘要时，换包必须先复核。不能验证的新文件只记录「发现变化，待信任」，不运行它来问版本。
4. **差异判定**：只改文案、等价参数且身份可信 → 自动刷新；新增动作/参数 → 自动记录，但不扩大可执行白名单；动作删除 → 立即移除；必填项、默认目标、读写语义、认证方式、输出解析器变化或降级 → 对受影响动作要求人工复核。无法证明兼容即不放行。
5. **原子切换**：探测前捕获 `(installId, fingerprint, revision, policyRev)`，发布前重验。先写候选快照，再在同一串行更新器里比较并交换状态、索引与版本。探测期间关闭插件、切换路径或再次升级时丢弃旧结果。旧快照可用于诊断，不能驱动不同二进制。失败不自动回滚软件包。
6. **远端版本**：首期只识别 Runner 上已实际安装的新版本。可选二期由主人开启受信发布源的更新提醒，单独记录 `availableVersion` 和检查时间；未安装的新版本不得改变当前帮助或权限。

示例：`devcli 0.1.0 → 0.1.1` 是假设升级。若只更正 `logs.search` 文案，自动发布修订 8。持有修订 7 的 Agent 收到 `STALE_REVISION`，重新读取帮助。若新版本删除 `--source` 而适配器仍依赖它，则动作转为待复核；不能退回默认日志源。

### 7.3 关闭时的一致性

以 Runner 成功确认变更为界，不以点击按钮为界。管理请求串行更新分区状态：

1. 先挂起该插件的新调度，持久化停用意愿并递增 `revision / policyRev`；替换内存索引、清理帮助及授权缓存，发布 `catalogRevision`。
2. 取消等待队列和未消费授权，终止可取消的探测及执行进程树。不可撤销已经完成的外部副作用；不可终止的任务禁止回传业务结果，记录 `revoked_in_flight`。
3. 探测、搜索、帮助、执行在返回前复核代次。禁用之后才完成的旧刷新任务不能重新上架。状态写入失败则阻断本次运行期的新调用并报警，不谎报已持久化。
4. Hub 仅向授权管理页发状态变更事件，不向每个 Agent 广播整份目录。离线不接受「已停用」的假确认，页面显示未生效；断配时 Runner 的插件入口拒绝执行。重启先应用本地停用记录再扫描。

## 8. 执行与权限

**运行授权 = 当前工作空间和在线配对 ∩ 有效会话 ∩ 项目范围 ∩ 插件启用 ∩ 可信安装 ∩ 动作白名单 ∩ 环境与目标授权 ∩ 参数约束 ∩ 未过期策略。** 任一项不满足即拒绝。检索、帮助、执行分别校验；记忆命中、插件自报、帮助例子和模型生成的参数都不是授权。

| 级别 | 示例 | 首期 |
|---|---|---|
| 元信息 | 发现、查看版本、受限帮助 | 仅展示授权范围内的信息；探测授权单独控制 |
| 非生产只读 | 测试日志、查表、只读 SQL | 显式按动作、项目、环境、服务授权后可自动执行 |
| 敏感只读 | 生产观测、跨项目敏感报告 | 首期不开放；后续独立只读身份、范围与审计策略 |
| 写入 / 高风险 | 提交工单、触发部署、数据库写入、任意 Shell | 首期拒绝；后续需独立审批设计，不能靠 CLI 自报“只读”开放 |

执行顺序：

1. 根据会话身份取当前策略；校验插件状态和动作修订，严格 Zod 校验输入，未知字段拒绝。固定目标由授权引用解析；多目标有歧义只询问业务环境或服务名，失败不换目标。
2. 内置处理器走现有服务函数，沿用更严格的限制。数据库插件使用 Agent 的非生产策略和只读语句校验；**不能直接复用允许本机生产访问的 `localDatabase()` 临时授权**。未登记且无临时授权时报告缺授权，不翻配置、不要求粘贴凭据。
3. 外部执行器只接受受信绝对路径 + 固定动作 + 类型化 argv 数组；`shell:false`，禁用任意工作目录、解释器参数、配置覆盖、插件加载、重定向、响应文件和不受控输出路径。对能被解释为选项的输入值按适配器拒绝或安全编码。
4. 进程启动前复核文件身份、摘要、授权和代次；排队期间有变化立刻取消。优先在受控不可写安装目录或可固定执行对象的宿主运行。无法防止替换的目录不自动执行高权限工具。
5. 按最小权限独立提供外部身份：首期仅支持隔离的只读配置或专用受限凭据回调。不能安全区分账号和环境的 CLI 只能注册为待适配，不继承完整登录 Shell、开发者 HOME 或云管理员权限。凭据不得通过模型、argv、能力说明或审计传递。
6. 只解析允许的输出结构，按字段脱敏；限制 stdout、stderr、时间、结果条数和模型回传字节。非预期格式返回 `OUTPUT_INVALID`，不把原始错误抛给模型。超时终止进程树，不自动重放。执行前后记录有界审计。

**边界**：停用阻断 SHAPI 托管入口，不等于卸载外部程序、撤销第三方账户，或禁止拥有任意终端权限的同系统用户自行运行程序。强制限制必须配合独立 OS 身份、沙箱、受控网络和外部服务最小权限。不能把隐藏帮助或修改提示词当安全边界。

### 8.1 权限如何落到一条命令

例如授权「订单项目的受管 Agent 可查测试日志」：

```json
{
  "subject": "managed-agent",
  "project": "project:orders",
  "pluginId": "devcli",
  "actionIds": ["logs.search"],
  "targetRefs": ["logs:orders-test"],
  "environments": ["test"],
  "permissions": ["status.read", "discover", "help", "execute"],
  "expiresAt": "2027-01-31T00:00:00Z",
  "policyRev": 3
}
```

项目与目标引用是示意 ID，由管理端选择、Runner 解释，模型不能填写授权主体。先取同一条授权中同时覆盖主体、项目、动作和目标的记录；不能拼接两条授权的不同维度来放大权限。显式拒绝优先；临时批准如有，必须绑定动作、参数摘要、目标、修订号与过期时间，一次消费。

停用是插件状态变化，不等于删除这条授权：`status.read` 仍可回答「已停用」，其余动作被总开关截断。移除授权、到期或项目切换后重新评估；无其他有效可见授权就不再返回状态。启用后也只恢复仍然有效且与当前动作契约一致的权限。

## 9. 资源预算与验收

以下是**首期目标，非已测结果**。优先保证插件数增长不增加每轮模型负担。

| 路径 | 默认限制 / 验收条件 |
|---|---|
| 会话启动与普通聊天 | 不枚举 PATH、不启动 CLI、不加载全量帮助；1 / 100 个插件的 MCP 工具数、初始 schema 和固定指引相同 |
| 搜索 | 100 个插件、1,000 个模拟动作，预热后本地 p95 目标 ≤ 20 ms；0 子进程、0 外部网络、0 索引落盘；认证与审计单独计量 |
| 发现 | 每轮至多 16 个批准目录、每目录 256 个入口，超限分页继续；不扫描仓库、主目录树或全盘；后台并发 1，分批让出执行权 |
| 探测 | 每 Runner 并发 1，同安装同修订合并；版本 2 秒、帮助 3 秒、单次输出 64 KiB、子命令深度 ≤ 3；连续失败退避，单轮最多重试 1 次 |
| 执行 | 外部进程每 Runner 并发 2、每插件 1、排队上限 16，等待超时 5 秒；默认执行 10 秒、上限 30 秒，stdout 256 KiB、stderr 8 KiB，模型结果 12 KiB；已有处理器取更严限制 |
| 缓存与 I/O | 内存索引目标 ≤ 8 MiB，帮助 LRU ≤ 4 MiB，磁盘帮助 ≤ 32 MiB；无变化不重写大快照；审计按条数和空间双限轮转，默认最多 2,000 条或 4 MiB |
| 空闲 | 关闭管理页不轮询，不为每个会话或 CLI 建定时器；使用 Runner 共享队列、目录事件与下次活跃补查；停用不产生探测 |

回归验收：

- **发现**：可执行候选自动登记为外部，不运行未知文件；同名两份、软链改指、伪造内置 ID、不可读目录、帮助乱码、无限输出、超时均有确定结果。
- **记忆**：经验关闭但插件发现开启仍可检索；反向也成立。禁用 `memory_search` 不出现旁路 MCP。关键词、精确名称、动作帮助、同项目旧会话、无权项目分别验证停用矩阵。
- **更新**：兼容升级自动换帮助；同版本换包、解析器变化、旧版本回退、探测途中停用、旧修订执行、连续两次文件替换均不误用旧授权。
- **安全**：跨机器、跨项目、伪造会话、传入任意参数、生产库、恶意帮助、日志泄密、权限撤销和断配全部负向验证。用记录启动次数的假 CLI 证明拒绝发生在启动之前。
- **性能**：合成 1 / 10 / 100 个插件，对照现状统计工具 schema 字节与实际模型 token、冷启动时间、p50/p95、RSS、CPU、文件读写、探测/业务请求数与峰值并发。模拟执行和真实本机无害夹具分开计；无生产访问，不做饱和测试。

## 10. 实施顺序与现有代码衔接

| 阶段 | 交付 | 验收出口 |
|---|---|---|
| P0 · 契约与基线 | 共享 schema、会话授权通道、内置只读示范、外部假 CLI、上下文基线 | 一条能力可搜、可查帮助、可执行；未授权不能调用；停用返回状态 |
| P1 · 最小可用版 | Web 管理、来源标记、自动发现、devcli 测试日志适配、版本快照、冲突处理、撤权 | 不手填帮助即可注册已知 CLI；换版自动刷新；停用后旧会话不能执行 |
| P2 · 规模化 | 普通文本帮助、外部声明导入、更多受信只读适配器、重复能力排序、安装更新提醒 | 新插件只增加声明或适配器，不增加 MCP 工具或全局提示词 |
| P3 · 精简旧 MCP | 完成专用工具与插件路径的权限、效果和成本对照后，按客户端显式切换精简模式 | 精简模式不同时暴露同一能力的两套工具；没有等价安全通道的旧工具保持原样 |

建议改动点（仅定位，不代表已改代码）：

- `shared/src/schemas.ts` 导出 CLI 插件共享 Zod 契约；`shared/src/memorySchemas.ts` 增加能力分支的专用输入/结果类型，不放宽成长中心 `safeText`；`shared/src/rpcMethods.ts` 注册管理 RPC。
- `cli/src/modules/capabilities/{bridge,tools,grants,settings,service}.ts`：分开知识和能力权限，校验会话，路由动态检索。新增 `cli/src/modules/cliPlugins/`，包含注册、发现、帮助、策略、执行及有界缓存。
- `cli/src/commands/registryBase.ts`、`commands/capabilities.ts` 增加固定 `plugin` 命令及机器帮助；`runCliCore.ts` 当前会全局截获 `--version`，不要设计原始 argv 透传。`cli/src/api/apiMachine.ts` 挂接分区、停机清理及管理 RPC。
- `hub/src/web/routes/machines.ts`、`hub/src/sync/rpcGateway.ts`、`web/src/routes/plugins.tsx`：复用机器权限、路由与插件列表。新页面内聚 CLI 管理，不给每个第三方 CLI 做一个页面。
- `cli/src/codex/utils/systemPrompt.ts` 当前指引将 `memory_search` 限于项目知识、数据库优先专用 MCP。新增发现说明必须按真实可用通道生成，不能输出互相冲突的指令；非 Codex 客户端同步更新工具描述。
- 参考现有设计：[授权边界](01-access.md)、[数据库](02-database.md)、[项目记忆](03-memory.md)。本设计不部署、不安装外部工具，不改变当前 Runner 或客户端权限。
