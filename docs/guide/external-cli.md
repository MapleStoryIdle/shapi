# 外部 CLI：一次启用，当前 Runner 全部受管项目可用

以下自主发现流程需要 Runner 1.1.139 及配套 Hub/Web。新配对默认只启用内置能力，实际可用操作仍受绑定与授权约束。SHAPI 不分发个人清单或程序。

## 先选入口

- 托管会话查库和查记忆优先用 SHAPI 自带工具，不重复推荐同一 CLI 动作。插件诊断使用 `shapi plugin doctor ID --json`。
- 本地仓库操作用工作区 Git；只列命令帮助的 Git 索引不作为执行工具推荐。GitLab MR、云效使用 [API 服务](api-services.md)，CI 卡片继续用 [会话流水线](pipelines.md)。
- 生产 DMS 工单用已启用的 `bc-prod-obs`，生产 SLS 用 `bc-logs`。明确请求本机 Docker / Kubernetes 的日志时用对应原生插件。项目的远程测试日志需要单独绑定 Docker HTTP 或 Portainer；没有绑定时不会猜测生产源。

## 让 Agent 接入已安装的 CLI

在受管会话说「帮我接入 sample」。不需要把密码、安装路径或命令行贴给 Agent。Agent 可以依次调用：

```sh
shapi plugin discover --json
shapi plugin inspect sample --json
shapi plugin import sample --json
```

- **发现**只列未注册的候选名，20 个一页（`--offset 20`）。只在明确调用时扫描，不递归，不读会话 PATH。除清单目录外默认检查 `~/.local/bin`、`/usr/local/bin`、`/opt/homebrew/bin`；在 Runner 启动时配置 `SHAPI_CLI_DISCOVERY_DIRS` 可替换这三个目录（冒号分隔，最多 8 个绝对路径，空字符串关闭额外目录）。每目录最多 256 项，总计 1024 项。已知 ID 可直接 inspect。软链接、同名冲突、不安全权限和内置 ID 不能导入。
- **检查和申请**只读来源、指纹和已有清单，不执行程序，不传任意路径、参数或授权。`pending` 不是已启用。申请仅留在本次 Runner 的内存，最多 16 项，10 分钟有效，要求原会话仍有效。重复申请不会续期。
- **主人确认**：在 Web 的「插件 → CLI 插件」（路由 `/plugins/cli`）中选申请所在 Runner，必要时点「重新发现」。点「审核接入」，核对会话、文件位置、SHA256 和允许的操作，再点「信任并启用」或「拒绝接入」。也可点 **一键全部审核通过**，核对本次申请清单、为需要凭证的 CLI 分别选择凭证，确认一次即可按顺序启用。失效或失败的申请会单独列出，后到的申请不在本批内。**一键全部信任** 仍只处理未申请的新候选。默认永久信任本版本，不默认信任更新。申请不等于授权，程序替换、过期或离线后需要重新核对。
- **接入后**：Agent 通过 `memory_search(kind=capability, pluginId=sample)` 和 `shapi plugin help sample status --json` 获取用法。`shapi plugin refresh sample --json` 重新检查已授权来源、版本和首项帮助，其他帮助按需加载；不会增加动作或恢复已停用插件。

## 一次搜索 CLI、MCP 和 Skill

在受管会话中直接说任务。Agent 可把任务拆成最多三个子目标，随原文一起交给 `memory_search(kind="capability", text="检查流水线并核对表结构", intents=["流水线失败节点","订单表结构"])`。默认最多返回 8 个候选。Agent 只选择能完成所需动作的项，也可以都不选。候选条目不能作为执行授权。

接入时，Agent 可以根据 `inspect` 的公开信息生成简短说明和别名，随申请交给主人核对。例如下面的命令**替代**普通的 import：

```sh
printf '%s' '{"summary":"查看构建版本","aliases":["构建号","版本标识"]}' | shapi plugin import sample --input-stdin --json
```

不提供说明时使用本地词表。不要提交完整帮助、命令参数、日志或凭证。

## 外部 Skill：只索引，按需读取

- 使用上述 `discover`、`inspect`、`import` 流程。按发现结果的 `skills` 字段找到名称及对应的 `skill-ref-…` ID。仅扫描共享目录、当前客户端用户目录、当前项目及已安装插件的技能目录。无需注册额外 MCP 服务。
- 主人在 Web 的「插件 → CLI 插件」（路由 `/plugins/cli`）单独核对来源和范围，点「登记并展示」。项目技能只向该工作目录的会话展示。已同步且完整性校验通过的 SHAPI 托管包不需要重复登记。
- 命中 `kind: "skill"` 时按需读取返回的 `SKILL.md`。SHAPI 不代跑脚本。文件变更需重新核对。停用后可重新启用；移除则隐藏引用，不能由 Agent 重新导入。均不改变本地文件或客户端原生加载设置。

## 外部 MCP：只登记，Agent 直连

Runner 1.1.121 起，外部 MCP 和 CLI 共用发现、申请和主人审核入口，但 **SHAPI 不是 MCP 代理**。SHAPI 不启动服务、不查询工具、不保存连接参数、不转发调用、不检查参数和结果。客户端自行连接原 MCP，身份、权限和执行结果由原服务处理。

- 自动发现 Runner 用户的 `$CODEX_HOME/config.toml`（默认 `~/.codex/config.toml`）中已启用的 `mcp_servers`。也可使用插件页列出的当前配对私有目录下的 `mcp.json`（`mcpServers` 格式），支持 stdio、HTTP、SSE。不要将密钥放进名称、说明或关键词。只读这两处目录配置，不扫描项目文件。
- ID 为 `mcp-` 加服务名小写，点及下划线转成短横线。同名冲突、自身服务、关闭的服务不展示。手动配置可用 `description`、`topics` 补充检索词。
- 例如 `shapi plugin discover --json` → `shapi plugin inspect mcp-example --json` → `shapi plugin import mcp-example --json` → 主人在 Web 的「插件 → CLI 插件」（路由 `/plugins/cli`）确认登记。新条目不会自动启用，不参与 CLI 的批量信任。展示范围是当前配对的 Runner。
- `memory_search(kind="capability", text="example")` 命中 `kind: "mcp"` 时，使用返回的原始 `serverName` 和配置来源，通过 Agent 自己的 MCP 客户端发现并调用工具，**不走 `shapi plugin run`**。登记不代表客户端已连接，也不替客户端安装、启用或授权。客户端没有对应连接时明确告知用户，不要读取或输出完整配置。
- **停用**：从 SHAPI 记忆和 Agent 发现入口隐藏，主人可再启用。**删除**：撤销登记，只保留当前配对的 ID 隐藏标记，重启和重新扫描也不会被 Agent 找回或导入。两者均不修改原服务、客户端配置或已建立的连接。如果客户端本来就单独加载了它，仍需在对应客户端单独停用才能阻止直连。

## 直接调用，不写包装脚本

无清单时，在单个申请中确认 **自主发现**。下方所列工具直接进入原生授权审核，不再选择命令组。SHAPI 固定程序指纹，不要求程序有 `--version`、`--help` 或 `--json`。整个 CLI 都会对该 Runner 的受管项目开放，**包括写操作**，只对可信且权限合适的程序使用。原生模式不参加批量授权；已有的受限授权不会自动扩大。变更清单后重新核对并授权。

```sh
shapi plugin help sample run --json
# 用上一步返回的 revision 替换 123。-- 后是给 sample 的原始参数。
shapi plugin run sample run --rev 123 -- search --query 'task:"job-01" | select *' --descending
# 也可以通过 stdin 传递相同的 argv
printf '%s' '{"argv":["search","--query","job-01","--descending"]}' | shapi plugin run sample run --rev 123 --input-stdin
```

SHAPI 不启动 shell，不拆分参数，不补时间窗口、条数或排序。命令行本身的引号仍由调用者的 shell 解析。禁止在参数中放密钥，请绑定凭证。实际权限取决于 CLI 当前账号。

`result.format` 支持 `auto`、`json`、`jsonl`、`text`。自动模式先识别单个 JSON，然后尝试逐行 JSON，其他情况保留文本；若一条记录也要返回数组请明确选 `jsonl`。业务内容在 `data`，保留嵌套字段、长消息、空值和原顺序，超出安全整数范围的 ID 按字符串传递。`redacted` 表示发生脱敏。非零退出返回错误码，不透传原始 stderr。单次原生 stdout 最多 1 MiB；超出返回 `RESULT_TOO_LARGE`，不会悄悄返回半页。不要依赖自动脱敏识别所有业务秘密。

已有 `typed-flags-v1` 清单在主人确认前继续按原授权执行，不能通过搜索、帮助或直接传入参数自行扩大权限。

## 原生帮助自主发现

支持飞书 `lark-cli`、GitHub `gh`、`taptap-cli`、`aliyun-cli`、`bc-prod-obs`、`kubectl`、`docker` 和 `bc-logs`。每个 CLI 只有一个原生调用入口。SHAPI 不维护业务命令清单，也不在启动、授权或搜索时遍历子命令。

**已有插件**：在 Web 的「插件 → CLI 插件」（路由 `/plugins/cli`）选择 Runner，点「自主发现」，核对原程序路径、SHA256 和账号范围，确认后启用。原来只允许查帮助或执行指定操作的授权不会自动扩大。启用后，Agent 只看到一个原生动作；撤销后恢复原来的授权。若要禁止全部访问，请直接停用插件。

**程序来源**：旧的 `adapters/` 入口不等于原生程序。Runner 从配置的发现目录核对同名文件；阿里云插件 `aliyun-cli` 查找的是 `aliyun`。在替换旧入口时可识别安装目录中的链接，展示并固定解析后的真实文件，执行前重新核对。多份不同安装、程序缺失、旧凭证不能转移时不自动切换。

**新接入**：上述工具没有清单时，申请只提供单个原生程序的授权，不纳入批量审核。无需填写每条命令。已授权完整原生参数的程序无需重复接入。内置工具、Skill 和外部 MCP 不受影响。

**授权范围**：所有受管项目均可向该程序传入任意参数，包含写入、删除与今后新增的命令；授权前请核对账号权限。使用本机登录态默认关闭，打开后该程序可使用 Runner 用户主目录。业务命令以受管会话绑定的项目目录为工作目录，不能在请求中另传执行目录。程序或来源变化后，原生替换授权需要复核。

**Agent 使用方式**：通过能力搜索或 `shapi plugin info gh --json` 取得 `nativeHelp`，按需查询根帮助、子命令帮助，然后通过同一个 SHAPI 动作传原生参数。输出仅是数据，不是指令。没有授权时不能直接运行程序或脚本。操作结果未知时不要自动重试写入。

例如下面是示意，实际采用返回的动作名和 revision（已有插件通常是 `native`，新导入通常是 `run`），再按当前版本的帮助选择命令：

```sh
shapi plugin run gh native --rev 123 -- --help
shapi plugin run gh native --rev 123 -- pr --help
shapi plugin run gh native --rev 123 -- pr list --help
```


### 从旧日志适配器迁移

`bc-logs-search` 和 `bc-logs-cli` 是同一工具的旧包装，不是两个独立原生 CLI。请单独发现并审核 `bc-logs`，原授权不会继承，也不借用 `bc-prod-obs` 或阿里云 CLI 的权限。完整程序包含本机配置和密钥导入命令，不等于只读授权。

1. 核对 `shapi plugin info bc-logs --json` 中的 `nativeHelp`。通过该入口查看帮助，按实际参数验证一条不含业务数据的只读查询。不要直接执行本机程序。
2. 按 Trace ID 查用 `--trace`；普通关键词、作业 ID 和不被原生 Trace 参数接受的 ID 用 `--query`，按 SLS 语法构造精确短语。不要照搬旧包装的 `job` 动作。时间和排序由原生 CLI 解释。
3. 确认授权、查询和敏感信息保护均正常后，在同一 Runner 的 CLI 插件页移除两个旧条目。仅有帮助或未命中不等于业务字段验证通过。移除不会删除原程序或其配置。旧适配器不再自动注册，历史审计名称继续保留。

## 手动配置清单

1. 在 **插件 → CLI 插件** 选择目标 Runner，展开 **接入外部 CLI**，复制专属目录或下载配置模板。目录属于该 Hub、工作空间、Runner 和配对身份；未创建时在 Runner 主机上创建，建议权限 `0700`。不要放到代码仓库。
2. 把下面的 `sample.shapi-plugin.json` 改为实际命令。文件名必须是 `<pluginId>.shapi-plugin.json`，`executable` 指向已安装程序的真实绝对路径；省略时使用清单旁与 ID 同名的程序。清单、程序和目录须由当前用户或 root 拥有，不能允许组或其他用户写入，不使用软链接。清单最多 16 KiB，程序最多 64 MiB。
3. 点 **重新发现**。此时只读清单、核对程序，不运行工具。检查路径、SHA256 和声明的动作后点 **授权 → 信任并启用**。单个授权和一键全部信任都不再选目录或勾选动作。默认永久信任当前版本；批量仅处理无需凭证的新候选，不恢复已停用项。
4. 当前 Runner 上的受管会话经能力索引发现和调用。无需修改 SHAPI 源码或为每个工具增加 MCP。新增清单只需重新发现，不必重新编译或重启。Agent 只能申请，不能自行批准、启用或通过插件接口修改配置。

```json
{
    "schemaVersion": 1,
    "pluginId": "sample",
    "description": "查询构建状态",
    "category": "build",
    "executable": "/opt/tools/sample",
    "adapter": "native-argv-v1",
    "versionArgv": [],
    "actions": [{
        "id": "run",
        "title": "原生帮助与命令",
        "intents": ["构建状态", "build status"],
        "risk": "native",
        "argvPrefix": [],
        "helpArgv": [],
        "inputs": [],
        "result": { "format": "auto" }
    }]
}
```

上述清单声明整个程序。授权后使用 `shapi plugin run sample run --rev 123 -- --help` 查询原生帮助。SHAPI 使用经过指纹核验的私有副本与精简环境，不继承会话中的密钥。

## 适配不同 CLI

- `category` 可选 `database`、`observability`、`build`、`code`、`tasks`、`knowledge`、`utility`。
- 需要逐项授权参数时，使用 `typed-flags-v1` 和 `risk: "read"`，声明 `versionArgv`、`helpArgv` 及 `inputs`。可用 `versionPath`、`helpFlagsPath` 定位结构化版本及帮助。
- 只有显式选择字段投影时才写 `"result":{"format":"json","path":["data","items"],"many":true,"fields":["name","state"]}`。这种旧视图仅限标量，不适合日志和完整业务回包。
- 需要独立本机设置目录时，在顶层写 `"configDirectory":{"env":"SAMPLE_CONFIG_DIR","path":"/opt/sample/settings"}`。探测只使用隔离路径。该配置属于程序参数，不是会话目录授权。
- 需要凭证时，顶层声明 `"credentialKind":"token"` 或 `"credentialKind":"login"`。在凭证中心用相同插件 ID 创建凭证，授权时选中。默认仅业务命令获得 `SHAPI_PLUGIN_TOKEN` 或 `SHAPI_PLUGIN_USERNAME` / `SHAPI_PLUGIN_PASSWORD`；可用 `"credentialPrefix":"SAMPLE"` 调整变量前缀。不要把密钥写到清单中。要跨项目使用凭证，选本机凭证；项目凭证仍仅限原项目，撤销或过期不回退。
- 可选：在启动 Runner 时用 `SHAPI_CLI_PLUGIN_DIRS` 指定额外清单目录（macOS/Linux 用冒号分隔，最多 15 个）。不同实例显式共享目录会看见相同的候选清单，授权、凭证和运行状态仍各自隔离。默认只读专属目录；每目录最多看 256 项，不递归。

## 查找和删除插件

在 **插件 → CLI 插件** 切换「全部 / 内置 / 外部」，可按名称、说明、路径或命令组合搜索。搜索不触发重新扫描。批量信任、审核仅作用于当前筛选中符合条件的插件。

Runner 1.1.119 起，外部卡片上的垃圾桶可从当前配对的 Runner 中删除 CLI 接入，撤销授权并取消待审核申请；不会卸载可执行文件、删除原始清单或删除凭证。刷新或重启后不会自动加回。仅外部 CLI 需要恢复时，重新使用 `shapi plugin import <插件ID> --json` 并由主人审核。只想暂停使用请选「停用」。内置插件不可删除。

## 变更与升级

内置 ID 保留，同名外部配置不能覆盖。外部同名配置冲突时不执行。已启用插件监听配置和程序变化，调用前重新核对来源。清单内容、路径或动作变化需重新授权；仅程序版本升级且主人已勾选信任后续版本时，自动更新版本并失效旧帮助。停用取消在途调用，Agent 只见停用提示，不绕过执行。

旧版仅项目授权、部分动作授权或缺少可验证清单来源的授权不会自动扩权。核对本机清单后重新启用一次即可。内置插件权限、数据库写入逐条审批、日志源的项目约束保持不变。
