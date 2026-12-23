# 外部 CLI：登记即启用

首次接入、工具新增子命令或 Agent 找不到入口时，先看[统一接入规范与验收清单](capability-integration.md)。

适用于 Runner 1.1.203 和配套 Hub/Web 1.0.48。首次登记不再向 Web 发起审批；已有停用、删除和显式限制不因升级而解除。SHAPI 不分发个人清单或程序。

## 先选入口

- SHAPI 提供发现线索，不是必经网关。Agent 可以直接选择最合适的原生 CLI、MCP、API、Skill 或 SHAPI 服务；选定的入口负责授权和执行。插件诊断使用 `shapi plugin doctor ID --json`。
- 本地仓库操作用工作区 Git；只列命令帮助的 Git 索引不作为执行工具推荐。GitLab MR、云效使用 [API 服务](api-services.md)，CI 卡片继续用 [会话流水线](pipelines.md)。
- 生产工单、日志、容器或 Kubernetes 查询使用任务明确指定且已授权的工具；不要把某个团队的工具名、生产来源或凭据写入通用清单。日志源不指定根目录或范围时在同一 Runner 配对内跨项目共享；明确指定项目的绑定仍有项目边界。没有绑定时不猜测来源。

## 让 Agent 接入已安装的 CLI

在受管会话说「帮我接入 sample」。不需要把密码、安装路径或命令行贴给 Agent。Agent 可以依次调用：

```sh
shapi plugin discover --json
shapi plugin inspect sample --json
shapi plugin import sample --json
```

- **发现**只列未注册的候选名，20 个一页（`--offset 20`）。只在明确调用时扫描，不递归，不读会话 PATH。除清单目录外默认检查 `~/.local/bin`、`/usr/local/bin`、`/opt/homebrew/bin`；在 Runner 启动时配置 `SHAPI_CLI_DISCOVERY_DIRS` 可替换这三个目录（冒号分隔，最多 8 个绝对路径，空字符串关闭额外目录）。每目录最多 256 项，总计 1024 项。已知 ID 可直接 inspect。软链接、同名冲突、不安全权限和内置 ID 不能导入。
- **检查**只读来源、指纹和公开元数据。只接受本机可核对的 ID，不从会话接收程序路径、凭证或授权参数。
- **导入**成功直接返回 `status: "enabled"` 和 `revision`。登记不等待帮助探测，符合条件的原生入口随后会在后台运行一次根帮助。普通程序只在显式导入时登记，不会因为出现在发现列表就自动接入。Runner 配置目录内的清单和已启用的 MCP 引用则在同步时自动接入。
- **接入后**：用 `shapi plugin info sample --json` 查看动作和当前 revision。若工具声明需要托管凭证，需另行绑定，SHAPI 不会替你选择账号。服务未登录或拒绝操作时按服务提示处理。

从 Runner 1.1.212 起，`shapi plugin help` 显示本地用法，`shapi plugin help ID` 列出该插件的动作，不执行插件。选定动作后用 `shapi plugin help ID ACTION --json` 核对当前 revision 和输入。若收到 `nextLookup`，可直接作为 `memory_search` 的参数查说明，不要混入上次的搜索词、数量或执行参数。

## 一次搜索 CLI、MCP、Skill、API 和平台入口

在受管会话中直接说任务。Agent 可把任务拆成最多三个子目标，随原文一起交给 `memory_search(kind="capability", text="检查流水线并核对表结构", intents=["流水线失败节点","订单表结构"])`。能力搜索最多返回 3 个候选。CLI 和 MCP 的 `limit` 传 4–8 时也只返回最多 3 个；知识搜索仍最多返回 8 个。Agent 只选择能完成所需动作的项，也可以都不选。候选条目不能作为执行授权。

配套 Runner 1.1.198 源码支持 `shapi plugin search "测试日志 auditStatus=-2" --limit 3 --diagnostics`，等价于给能力文本搜索加 `diagnostics: true`。按来源看目录条数、未召回、被过滤、排在后面和返回数；API 目录还会显示是否完整。这些是合计数，不会列出隐藏项。`reference-only` 只表示发现了引用，`connection-unknown` 需用原生客户端确认连接，`owner-only` 需主人在界面操作。

接入时可根据 `inspect` 的公开信息提供简短说明和别名，仅用于检索。例如下面的命令**替代**普通的 import：

```sh
printf '%s' '{"summary":"查看构建版本","aliases":["构建号","版本标识"]}' | shapi plugin import sample --input-stdin --json
```

不提供说明时使用产品级简介或清单说明。不需要在 SHAPI 重写 CLI 的功能手册。不要提交完整帮助、命令参数、日志或凭证。

## 修改已登记插件的检索信息

在原 Runner 托管的会话内操作。先用 `info` 查看当前值；只改传入的字段，数组整组替换。改动立即用于 CLI 和 `memory_search` 的下次检索，不改变执行版本、动作、登录或授权。

```sh
shapi plugin info sample --json
printf '%s' '{"summary":"查构建版本和制品","aliases":["构建号","制品追溯"]}' | shapi plugin update sample --input-stdin
printf '%s' '{"keywords":["构建记录","制品版本"]}' | shapi plugin routing sample --input-stdin
shapi plugin search "查询制品版本" --diagnostics
```

- `update` 修改外部 CLI 的 `summary`（最多 160 字）和 `aliases`（最多 8 个，每个 40 字）。
- `routing` 修改 `keywords`（最多 32 个，每个 40 字）、`environment`（`any`、`production` 或 `test`）、`recommended` 和 `replacement`。仅在关闭推荐时可指定替代插件。限定环境的关键词只在该环境下直接推荐；未指定环境的描述和别名仍可参与普通排序。
- 两条命令都可附加 `--rev N` 和 `--profile-rev N` 检查 `info` 返回的 `revision`、`profileRevision`（首次为 0）。传入 JSON `null` 恢复对应部分的默认设置。若没有收到回复，先查看 `info` 确认是否已保存。

## 外部 Skill：只索引，按需读取

- 使用上述 `discover`、`inspect`、`import` 流程。按发现结果的 `skills` 字段找到名称及对应的 `skill-ref-…` ID。仅扫描共享目录、当前客户端用户目录、当前项目及已安装插件的技能目录。无需注册额外 MCP 服务。
- 导入后即可检索。项目技能只向该工作目录的会话展示。已同步且完整性校验通过的 SHAPI 托管包不需要重复登记。
- 命中 `kind: "skill"` 时按需读取 `SKILL.md`，SHAPI 不代跑脚本。同名、同路径、同范围的技能更新后自动刷新索引，文件移动或身份改变不沿用旧引用。

## 外部 MCP：只登记，Agent 直连

外部 MCP 和 CLI 共用登记入口，但 **SHAPI 不是 MCP 代理**。SHAPI 不启动服务、不保存连接参数、不转发调用。客户端自行连接原 MCP，身份、权限和执行结果由原服务处理。

- 自动发现 Runner 用户的 `$CODEX_HOME/config.toml`（默认 `~/.codex/config.toml`）中已启用的 `mcp_servers`。也可使用插件页列出的当前配对私有目录下的 `mcp.json`（`mcpServers` 格式），支持 stdio、HTTP、SSE。不要将密钥放进名称、说明或关键词。只读这两处目录配置，不扫描项目文件。
- ID 为 `mcp-` 加服务名小写，点及下划线转成短横线。同名冲突、自身服务、关闭的服务不展示。手动配置可用 `description`、`topics` 补充检索词。
- 也可显式执行 `shapi plugin import mcp-example --json`。同来源、服务名和传输方式未变时，说明和工具元数据自动刷新。
- `memory_search(kind="capability", text="example")` 命中 `kind: "mcp"` 时，使用返回的原始 `serverName` 和配置来源，通过 Agent 自己的 MCP 客户端发现并调用工具，**不走 `shapi plugin run`**。登记不代表客户端已连接，也不替客户端安装、启用或授权。客户端没有对应连接时明确告知用户，不要读取或输出完整配置。
- **停用**：保留登记，发现结果可能显示已停用。**删除**：移除登记并保存隐藏标记。两者均不修改原服务、客户端配置或已有连接；要停用直连，请在原客户端操作。

## 直接调用，不写包装脚本

无清单时，按本机程序生成原生 `run` 入口。不要求程序实现 `--version`、`--help` 或 `--json`。不根据帮助猜测子命令白名单。

```sh
shapi plugin help sample run --json
# 用上一步返回的 revision 替换 123。-- 后是给 sample 的原始参数。
shapi plugin run sample run --rev 123 -- search --query 'task:"job-01" | select *' --descending
# 也可以通过 stdin 传递相同的 argv
printf '%s' '{"argv":["search","--query","job-01","--descending"]}' | shapi plugin run sample run --rev 123 --input-stdin
```

SHAPI 不启动 shell，不拆分参数，不补时间窗口、条数或排序。命令行本身的引号仍由调用者的 shell 解析。禁止在参数中放密钥，请绑定凭证。实际权限取决于 CLI 当前账号。

`result.format` 支持 `auto`、`json`、`jsonl`、`text`。自动模式先识别单个 JSON，然后尝试逐行 JSON，其他情况保留文本；若一条记录也要返回数组请明确选 `jsonl`。业务内容在 `data`，保留嵌套字段、长消息、空值和原顺序，超出安全整数范围的 ID 按字符串传递。`redacted` 表示发生脱敏。非零退出返回错误码，不透传原始 stderr。单次原生 stdout 最多 1 MiB；超出返回 `RESULT_TOO_LARGE`，不会悄悄返回半页。不要依赖自动脱敏识别所有业务秘密。

新登记的 `typed-flags-v1` CLI 若可复用同一个程序且不使用托管凭证或独立配置目录，除已声明的操作外也提供原生入口。原始程序与包装器分开时，原生调用不会退回旧包装器。

## 原生帮助自主发现

SHAPI 只提供产品用途和检索线索。命令、参数以当前安装版本的帮助为准。

- 导入、启用、Runner 启动同步及识别到程序升级后，后台串行读取符合条件的原生 CLI 的 `--help`。只使用已核验的临时副本，不传入登录环境或项目目录，不探测需要托管凭证、专属配置或没有原生入口的插件。搜索不启动进程。
- `shapi plugin info ID --json` 返回 `nativeHelp`；完成索引后可看到 `helpCommands`（已观察到的命令名，并非可直接运行的动作）和 `indexStatus`。仅从结构化命令列表提取名称和简短用途的检索词，帮助正文不写入注册表。
- 不会按帮助文本自动执行子命令。通过 SHAPI 原生入口实际查看子命令的 `--help` 时，顺便索引该页。每个版本最多保留根帮助、8 页子帮助、96 条命令记录。升级后旧版本的子命令不再参与搜索。
- 不支持帮助或探测失败不影响正常调用。若只更新了启动脚本背后的依赖、文件变化未被观察到，使用 `shapi plugin refresh ID` 重新检查版本和帮助。

**管理**：在 Web 的「插件 → CLI 插件」选择 Runner，点「管理」调整本机登录态和后续版本设置。使用「停用」可暂停接入，不需要删除或卸载程序。

**程序来源**：旧的 `adapters/` 入口不等于原生程序。Runner 从配置的发现目录核对同名文件；阿里云插件 `aliyun-cli` 查找的是 `aliyun`。在替换旧入口时可识别安装目录中的链接，展示并固定解析后的真实文件，执行前重新核对。多份不同安装、程序缺失、旧凭证不能转移时不自动切换。

**新接入**：默认长期启用并跟随同路径的后续版本。已有显式限制、凭证范围和项目边界保持不变。

**账号范围**：完整原生入口允许该 Runner 的受管项目传入原生参数，可能包括写入、删除。无托管凭证或独立配置目录的完整入口默认复用 Runner 用户主目录和本机登录态；读取帮助不传入该登录态。只在可信目录安装可信程序。

**Agent 使用方式**：先通过能力搜索确认任务需要的 CLI、MCP 或 API。若使用 SHAPI CLI 插件，可用 `shapi plugin info ID --json` 取得 `nativeHelp`，按需读取帮助并通过对应动作调用；若使用本机原生工具，则使用该工具自己的帮助、登录态和权限直接调用。两种入口都要核对目标、参数和写入风险；操作结果未知时不要自动重试。

例如下面是示意，实际采用返回的动作名和 revision（已有插件通常是 `native`，新导入通常是 `run`），再按当前版本的帮助选择命令：

```sh
shapi plugin run gh native --rev 123 -- --help
shapi plugin run gh native --rev 123 -- pr --help
shapi plugin run gh native --rev 123 -- pr list --help
```


### 从旧日志适配器迁移

旧包装与新 ID 是独立工具。使用新程序的本机账号，不能借用旧包装器的托管凭证。完整原生入口不等于只读。

1. 如果选择 SHAPI 插件，核对 `shapi plugin info ID --json` 中的 `nativeHelp`，通过该入口查看帮助；如果选择原生 CLI，则读取本机程序帮助并按实际参数验证一条不含业务数据的只读查询。
2. 按新程序自己的帮助选择参数，不照搬旧包装的动作名；时间、排序和过滤由原生 CLI 解释。
3. 确认授权、查询和敏感信息保护均正常后，在同一 Runner 的 CLI 插件页移除旧条目。仅有帮助或未命中不等于业务字段验证通过。移除不会删除原程序或其配置。

## 手动配置清单

1. 在 **插件 → CLI 插件** 选择目标 Runner，展开 **接入外部 CLI**，复制专属目录或下载配置模板。目录属于该 Hub、工作空间、Runner 和配对身份；未创建时在 Runner 主机上创建，建议权限 `0700`。不要放到代码仓库。
2. 把下面的 `sample.shapi-plugin.json` 改为实际命令。文件名必须是 `<pluginId>.shapi-plugin.json`，`executable` 指向已安装程序的真实绝对路径；省略时使用清单旁与 ID 同名的程序。清单、程序和目录须由当前用户或 root 拥有，不能允许组或其他用户写入，不使用软链接。清单最多 16 KiB，程序最多 256 MiB。
3. 点 **重新发现**。符合条件的清单自动登记，原生入口随后在后台索引根帮助。需要托管凭证时，在「管理」中选择匹配的凭证。
4. 当前 Runner 上的受管会话经能力索引发现和调用。无需修改 SHAPI 源码、为每个工具增加 MCP 或等待主人审核。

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

上述清单声明整个程序。登记后使用 `shapi plugin run sample run --rev 123 -- --help` 查询原生帮助。SHAPI 使用经过指纹核验的私有副本与精简环境，不继承会话中的密钥。

## 适配不同 CLI

- `category` 可选 `database`、`observability`、`build`、`code`、`tasks`、`knowledge`、`utility`。
- 需要声明结构化参数时，使用 `typed-flags-v1` 和 `risk: "read"`，声明 `versionArgv`、`helpArgv` 及 `inputs`。可用 `versionPath`、`helpFlagsPath` 定位结构化版本及帮助。
- 只有显式选择字段投影时才写 `"result":{"format":"json","path":["data","items"],"many":true,"fields":["name","state"]}`。这种旧视图仅限标量，不适合日志和完整业务回包。
- 需要独立本机设置目录时，在顶层写 `"configDirectory":{"env":"SAMPLE_CONFIG_DIR","path":"/opt/sample/settings"}`。探测只使用隔离路径。该配置属于程序参数，不是会话目录授权。
- 需要凭证时，顶层声明 `"credentialKind":"token"` 或 `"credentialKind":"login"`。在凭证中心用相同插件 ID 创建凭证，在「管理」中选中。默认仅业务命令获得 `SHAPI_PLUGIN_TOKEN` 或 `SHAPI_PLUGIN_USERNAME` / `SHAPI_PLUGIN_PASSWORD`；可用 `"credentialPrefix":"SAMPLE"` 调整变量前缀。不要把密钥写到清单中。要跨项目使用凭证，选本机凭证；项目凭证仍仅限原项目，撤销或过期不回退。
- 可选：在启动 Runner 时用 `SHAPI_CLI_PLUGIN_DIRS` 指定额外清单目录（macOS/Linux 用冒号分隔，最多 15 个）。不同实例显式共享目录会看见相同的候选清单，授权、凭证和运行状态仍各自隔离。默认只读专属目录；每目录最多看 256 项，不递归。

## 查找和删除插件

在 **插件 → CLI 插件** 切换「全部 / 内置 / 外部」，可按名称、说明、路径或命令组合搜索。搜索不触发重新扫描。

在卡片中停用可以稍后恢复。删除将保留当前配对的隐藏标记；扫描、重启或 Agent 再次发起 import 都不会自动恢复，也不会卸载本机程序、删除原始清单或凭证。

## 变更与升级

Runner 1.1.214 起：授权的原生帮助会按页比较命令名称和用途词。显式 refresh 只读根帮助并清除旧子页，不能凭它断言完整子命令已同步。查看 info 的 discoveryReview、逐页核验、回归后再记录验收，见[接入与更新](capability-integration.md)。不会自动授予新动作或执行帮助里的命令。

内置 ID 保留，同名外部配置冲突时不执行。已信任后续版本时，同一路径和执行范围内的升级保留原生入口、登录态设置和作用域。未信任后续版本、实际程序路径或命令范围变化时，需要在设置中核对。只改说明、别名不扩大执行权限。

收到 `STALE_REVISION` 表示命令没有执行，先用 `shapi plugin info ID --json` 获取新 revision，不要误报为缺少授权。若写入结果未知，先核实结果，不自动重试。

旧版仅项目授权、部分动作授权或缺少可验证清单来源的授权不会自动扩权。核对本机清单后重新启用一次即可。内置插件权限、数据库写入逐条审批、日志源的项目约束保持不变。
