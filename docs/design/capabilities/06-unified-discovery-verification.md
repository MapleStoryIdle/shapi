# 统一发现：实施前基线（2026-12-18）

结论：现有 CLI 可以通过记忆检索；外部 MCP 在隔离登记后可检索，但本次实际会话未返回这两个服务；Skill 目录可枚举，尚未进入 capability 搜索。不能认定三类统一发现已验收，也没有证明节省了多少 Token。

## 1. 当前会话实测

逐条调用当前会话的 `memory_search(kind="capability", text=任务)`，只记录返回的标识。以下是 10 条诊断样本，不是设计中的 60 条冻结评测集。

| 任务 | 实际返回（按顺序） |
| --- | --- |
| 查看数据库表结构 | db/schema、db/tables、db/list |
| 查询流水线状态 | pipeline/list |
| 查询禅道 Bug | zentao/list |
| 查询 Git 仓库分支 | git/build、git/commands、repo/status；首条不是分支查询 |
| TapTap H5 广告接入 | taptap-cli/commands、taptap-cli/app；未返回 MCP |
| TapTap Maker 状态 | taptap-cli/commands、taptap-cli/app；未返回 MCP |
| taptap-publish-game | 空 |
| ui-ux-pro-max | 空 |
| taptap-package-management | 空 |
| 今天天气怎么样 | 空 |

补查 `pluginId=mcp-taptap-h5` 和 `pluginId=mcp-taptap-maker` 均为 `NOT_AVAILABLE`。只说明当前会话在 SHAPI 里不可见，不代表原 MCP 服务不可用。未改真实授权或客户端配置。

同一机器上，仓库代码的 `listSkills(process.cwd(), { flavor: 'codex' })` 枚举到 40 个去重技能，其中 16 个以 taptap- 开头。表中 3 个技能均存在，作用域为 user。**目录扫描成功不代表记忆可发现。**

## 2. 隔离验证与性能

- [外部 MCP 脚本](../../../cli/scripts/verify-mcp-discovery.ts)：真实 SHAPI stdio 客户端与 CLI，临时配对，读取本机 Codex 服务声明并模拟主人登记，没有经过线上 Hub。H5 广告接入、Maker 状态各自的目标服务均排第一。两个条目合计注册表 1,069 B；各 0 个 SHAPI 执行动作，SHAPI 工具仍为 17 个，工具定义逐项不变。停用 H5、删除 Maker 后，搜索和 discover 均隐藏。这条测试不执行原服务。
- 同一脚本各 20 次串行搜索，基线总耗时 42.7 ms、Runner CPU 57.437 ms；登记后 34.8 ms、47.797 ms。登记后搜索期间注册表修改时间未变。单次小样本受预热影响，不能据此宣称性能提升，也不等于全进程零写盘。
- [CLI 脚本](../../../cli/scripts/verify-cli-plugins.ts)：真实 Runner、CLI 和 stdio 通道，外部程序为本地合成样本。审核前调用 0 次，重复审批被拒，更新后旧 revision 被拒，停用后 CLI 和记忆入口不可调用。100 个候选、5 页共 2.43 ms，无候选进程启动。
- CLI 脚本首次在自动导入的输出断言失败：旧断言只期望 status，实际还保留了 internal。按[自动模式保留业务字段](../../guide/external-cli.md)修正测试为精确比较两个字段后复跑通过。未改运行时代码。

每组 10 个动作/插件，预热 20 次、测 200 次，仅计内存检索，不含网络和模型。RSS 为同进程装载前后差值，不是峰值。

| 模拟 CLI 插件数 | P50 / P95（ms） | CPU（ms/200 次） | 索引文件（B） | RSS 差值（KiB） |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 0.003 / 0.005 | 1.1 | 2,400 | 256 |
| 10 | 0.022 / 0.027 | 8.9 | 23,991 | 912 |
| 100 | 0.146 / 0.156 | 51.8 | 241,071 | 8,384 |

## 3. 复现

仓库根目录顺序执行。TapTap 用例需要本机 Codex 已声明并启用两个服务；CLI 合成用例单独隔离 Codex 配置。定向回归：CLI 8 个文件 78 项、Web 2 个文件 19 项，全部通过；不是全仓测试。

```sh
bun cli/scripts/verify-mcp-discovery.ts
CODEX_HOME=/nonexistent/shapi-test-only bun cli/scripts/verify-cli-plugins.ts
bun -e 'import {listSkills} from "./cli/src/modules/common/skills.ts"; const s=await listSkills(process.cwd(),{flavor:"codex"}); console.log(s.length,s.filter(x=>x.name.startsWith("taptap-")).length); for(const n of ["ui-ux-pro-max","taptap-publish-game","taptap-package-management"])console.log(n,s.find(x=>x.name===n)?.scope)'
bun run test:cli src/modules/cliPlugins src/modules/capabilities src/modules/common/skills.test.ts src/managedSkills.test.ts src/codex/utils/systemPrompt --maxWorkers=2
bun run test:web src/routes/plugins.test.tsx src/routes/skills.test.tsx --maxWorkers=2
```

待验证：[统一设计](06-unified-discovery.md)中的三类混合排序、60 条冻结样本、跨项目 Skill 撤销、100 CLI + 50 MCP + 500 Skill 混合开销、原生/双入口/精简配置三组实际 Token 与任务成功率。上述基线不能替代这些验收。

<a id="phase1"></a>
## 4. 首期实现验证（2026-12-18，本地，未部署）

### 复现与边界

```sh
bun typecheck
bun run test:cli src/modules/cliPlugins src/modules/capabilities src/modules/common/skills.test.ts src/managedSkills.test.ts src/commands/capabilities.test.ts src/codex/utils/systemPrompt src/claude/utils/systemPrompt --maxWorkers=1
bun run test:web src/routes/plugins.test.tsx src/routes/plugins/cli.audit.test.tsx --maxWorkers=2
bun cli/scripts/verify-cli-plugins.ts
```

全仓 `bun typecheck` 与 `bun run test` 复跑通过：CLI 1,876、Hub 1,161、Web 2,970、Shared 279，合计 6,286 通过、17 跳过、0 失败；移动布局契约通过。最后增加同项目同客户端的发现请求合并与最多两组并发扫描后，另跑 CLI 类型检查和相关 7 项测试，均通过。

定向 CLI 95 项、Web 19 项通过。覆盖一次检索同时返回 CLI、MCP 与 Skill；授权前不可见；不能用 Skill 引用执行程序；项目、客户端和同名覆盖；托管包完整性；文件更新、离线修改、停用、删除与重启；审批请求不进入批量 CLI 信任。测试使用临时本机目录，不修改当前配对、生产服务和个人 CLI 配置。一次并行回归中合成程序的版本探测超时，单 worker 复测通过，未放宽超时或断言。

### 检索开销

一次本机样本；每插件 10 个动作，热身 20 次，连续 200 次。原搜索和新排序器均为纯内存；Runner 调用包含本机会话和权限检查，不包含远端模型、网络和 CLI 执行。冷查询在注册表加载后开始。RSS 是进程前后快照差值，受 GC 和内存复用影响，不是峰值或稳定驻留预算。

| CLI 数 | 原搜索 / 新排序 P95 (ms) | 原 / 新 CPU (ms/200 次) | Runner 冷 / 热 P95 (ms) | Runner 热 CPU (ms/200 次) | 首次检索及预热后 RSS 差值 (KiB) |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 0.005 / 0.013 | 1.1 / 4.1 | 0.95 / 0.127 | 33.4 | 544 |
| 10 | 0.026 / 0.046 | 8.9 / 10.9 | 1.29 / 0.152 | 34.6 | 544 |
| 100 | 0.148 / 0.296 | 50.6 / 84.1 | 6.64 / 0.415 | 99.3 | 704 |

- 合成 1,000 条 CLI 动作、50 条 MCP 和 500 条 Skill，三目标检索 200 次，纯排序 P95 0.933 ms，三项目标均进入候选。不是在 Runner 上实际登记 650 个插件。
- 真实 stdio 调用、临时 Runner、模拟 CLI 可执行文件。搜索前后注册表修改时间及模拟程序启动计数不变，未新增索引文件。100 个候选分页 5 次耗时 2.61 ms。没有测量整个系统的写入字节数。
- 在相同授权下注册 1、10、100 个 CLI，Runner 工具定义保持 10 项、9,214 字节。只说明工具定义不随目录规模增长，不代表实际对话 Token 降幅。

### 中文样本回放（不是新盲测）

复用前轮的 240 条任务、预先拆好的子目标与 79 张能力卡。使用实际 TypeScript 排序器，内置动作沿用当前关键词与确认规则；外部 CLI 按插件合并既有说明（160 字符上限、每动作前两个别名、共最多八个），MCP 与 Skill 各按来源使用公开增强描述。输入是模拟登记卡，不是已启用的个人插件快照。对照组只用原始元数据和本地词表。回放期间修正了只打开主人面板的软匹配，因此这是回归集，不能用于估算泛化能力。

| 结果 | 无额外描述 | 加增强描述 |
| --- | ---: | ---: |
| 正例 Top8 覆盖全部目标 | 84/90 | 85/90 |
| 三目标全部入围 | 40/45 | 41/45 |
| 负例返回任意候选 | 123/150 | 132/150 |
| 反转登记顺序后结果变化 | 0/240 | 0/240 |

**不是最终选择准确率。** 增强后多覆盖 1 道正例，但也多给 9 道负例返回了候选。检索器不能代替 Agent 作是否使用的决策。本轮没有重新运行 Agent 复选盲测，不能据此断言最终误报率 ≤5%。不应将 Top1 自动接入执行。
