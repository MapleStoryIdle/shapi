# 记忆回归

## 记忆运行与规则版本

成长中心 → 记忆运行（`/growth/memory-runtime`）；`GET /api/growth/memory-runtime` 只接受当前工作区所有者的浏览器会话。请求只读当前身份的汇总，不重放、不调用模型、不返回文本、路径或会话 ID。手动刷新，无轮询。

- `shared/src/memorySchemas.ts` 的 `memoryRules` 同时用于执行和展示。参数变化自动切换规则指纹；改动纯逻辑时递增 version。增加步骤要同步 `MemoryDashboard` 两种语言、计数和测试。不要从题库推导线上阈值。
- 近七个北京时间自然日。检索节点只计当前规则指纹下进入 Hub 检索核心的请求，按主动 / 自动分开。鉴权前拒绝、上下文准备失败、测试按钮及自测不计。一次自适应两路查询只算一次，缓存与跳过不进入检索分母。计时从已授权的引擎调用到汇总前，不含上游 RPC 准备和回包。检索后端切换不改变版本；顶部是当前设置，路径次数是窗口内实际使用的分支。
- 候选、排序、原文通过、输出均为请求数，不是候选条数；复核线索不算通过。即使原文核验返回通过，也不能证明回答正确。解决比例只统计明确反馈；实际投递仅在消费回执时计数，旧渠道不明数据不回填。反馈、投递、写入跨版本，夜间自测独立显示。
- 内置 SQLite 全文与本地向量余弦。Runner 可用本地 GGUF 或 OpenAI 兼容向量服务，Qdrant 可选。新版 Runner 回传向量来源枚举；旧版不猜来源。`MemoryProvider.search` 提供检索，`MemoryEngine.search` 仅接可见文本并返回位置与余弦分数，Hub 复核范围与版本。OpenViking 为独立插件，Mem0 不在运行链。
- 可选本机单 logit ONNX 重排：只有同时设置 Hub 的 `SHAPI_MEMORY_BGE_PYTHON`（Python 绝对路径）与 `SHAPI_MEMORY_BGE_DIR`（可信 model.onnx、tokenizer.json 所在目录绝对路径）才启用。依赖同下文离线 ONNX 实验。默认不启动、不自动下载安装、不传外网。一次一个 CPU 批次，不排队；失败保留原顺序，超时终止，闲置释放。只对主动混合复核的 RRF 短名单内、原文可独立支持且可交换位置的候选打分。自动注入、精确标识符、缓存、单候选不调用。重排不放宽准入。
- 已配置可信本地 GGUF 与上述 BGE 路径后，`bun hub/scripts/benchmarkAgentRecall.ts --rerank` 跑合成题；`bun hub/scripts/benchmarkMemoryRuntime.ts <已授权的脱敏历史文件>` 跑下面格式的 semantic / MCP 留出集，对照关闭和开启懒重排。每题重建当时可见索引、交替先后，计时不含建库。模型故障中止而非伪报等效。只输出分组汇总。

## 当前用户历史评测接口

`POST /api/growth/history-evaluation`，同源 Web 工作区所有者 Cookie + CSRF，JSON，响应 `no-store`。必须已启用记忆检索和自动注入。拒绝 Runner、Bearer、匿名请求和客户端指定身份。接口没有 SQL、文件、模型地址或任意文本参数。仅按需读取，不部署分析服务，不自动采集新对话。

**第一步：选择同一项目的 2–4 个会话和开发/测试分界（毫秒）。** 以下为请求格式示例，使用已登录页面的正常 API 客户端发送。

```json
{
    "project": { "machineId": "example-runner", "path": "/example/project" },
    "sessionIds": ["development-session", "holdout-session"],
    "testFrom": 1797000000000
}
```

返回 `{draft, fingerprint, configuredBackend, coverage}`。仅用绑定当前 namespace、workspace、用户、会话和消息的已消费回执，取近 30 天每个会话最近 16 条回执再过滤。只接受本项目 Web 文本，去掉已注入后缀，排除无归属证据、手动引用、附件、敏感内容及不支持的消息。不还原 MCP 搜索词。会话和记忆 ID 被替换，时间统一平移；提问和记忆仍含用户原文，**不是完全匿名数据**，请留在本人设备并复核，不要贴进日志或提交仓库。

`coverage = surviving-revisions-only`：仅有当前仍有效、当时已批准的本人记忆可用于每道题（全局、同机器同路径的项目或指定会话）。当前库没有完整历史版本，无法恢复后来删除、撤销、过期或被覆盖的版本。不套用后来生成的别名和反馈。最多检查 256 条活跃记忆，最多纳入 128 条。不满足归属、范围、时间切分或限制时不返回样本。

**第二步：盲标后按原请求追加字段** `evaluation: {fingerprint, gold}`。gold 与 draft.turns 顺序一一对应（含开发题），如 `[[], ["n1"], []]`。每项为当时能正确回答该题的 ID 数组；空数组代表已确认无答案，不是未标注。缺失、跨会话、未来版本、开发/测试重叠或测试集正负不全均不能计分。提取和评测间选择的样本发生变化应重新提取和标注。

返回汇总 `{coverage, configuredBackend, report}`，只在独立内存库运行 `local` 自动注入基线，不写原库的记忆、计数、反馈或学习记录。每次最多一个任务，3 秒上限，取消请求会停止后续题目。403 为权限不足，404 为样本不可用，409 为快照已变，422 为标注或回放错误，429 为正在评测。Web 登录鉴权仍按原有会话策略执行。

**三方案比较**：仅在授权的本地环境把 `draft.turns[i].gold` 设为对应标注，按下节运行 CLI。HTTP 不会启动 Python、向 Runner 传送原文或调用外部服务。draft 使用当前配置的检索后端，并非历史配置记录；Qdrant 不支持离线还原，退为 local 且在 configuredBackend 标明。不可将本地基线当成线上语义检索结果。

## 历史会话回放（离线，默认无数据）

入口 `hub/scripts/benchmarkRealMemory.ts`（严格的真实历史门槛）和底层 `hub/scripts/replayMemoryHistory.ts`，都不是线上开关。只接受经授权、脱敏并人工标注的单用户、单工作区、单项目 JSON。不得直接复制数据库、把真实对话提交到仓库或发给外部模型。访问授权、历史版本、可见范围或独立标注缺一项，就不能报告真实效果。当前的记忆列表不能反推过去的可见内容。

1. 先按时间划分开发和测试会话，再标注。保留同一会话内的请求顺序，整段跨界会话不入组。近义重复问题、同一任务的跨会话续问在导出前分到同一组；脚本另拒绝跨组重复会话 ID 和规范化相同的提问。
2. 用当时的原始提问（不含已注入内容）和当时已批准、可见、未过期的记忆独立判定。不要把旧系统返回、回复字面重复或未采纳直接当真值。标注人看不到各方案得分。允许多个正确版本 ID；确实不该注入或没有答案才标空数组，不确定需复核，不能当负例。自动注入须考虑上文是否已提供答案。
3. 测试只跑 `at >= testFrom`，开发样本不计分。各组固定模型文件、门槛和预算；看过错题再改策略后，旧测试组只能作为回归组。保留独立采样的自然流量分布，刻意构造的易混淆问题另报。

输入字段（JSON，≤ 8 MiB）：

- `source` 为 `redacted-history` 或 `synthetic`，`backend` 为现有 `semantic / adaptive / local` 之一，`budget` 为 `lean / balanced / enhanced`。时间均为 UTC 毫秒整数；`testFrom` 为切分点。下游每百万输入 token 美元单价 `inputUsdPerMillion` 未知填 null，不得填假定的零。
- `notes`：最多 512 个不可变版本，字段 `id, text, scope, from, until`，可选 `profile, topic`。每次编辑、作用域或别名改变都使用新 ID；from 为生效时间，until 为停用、替换、过期三者最早时间，仍有效填 null。仅 `from < at < until` 可用。范围限 project/global/session，session 需附脱敏 `session`。同题最多 128 条；仅传已解决覆盖冲突的有效版本，不接受同文不同 ID 的歧义快照。目录、跨仓库或多主体请分开评测，不扩大可见范围。
- `turns`：最多 2000 条，按 `at` 严格升序，字段 `at, session, mode, query, gold`；mode 为 auto 或 mcp，gold 为可接受 ID 数组。仅覆盖符合搜索安全约束的短请求。各方案独立维护最近 15 次自动请求，重放预算和重复压制，不模拟并发待发消息。最小合成输入见 `replayMemoryHistory.test.ts`。

真实历史入口额外要求测试留出集至少 200 条，其中正例 ≥80、负例 ≥40、自动注入题 ≥80，并且至少有一条 MCP 题；`source=synthetic` 会被拒绝。没有拿到经授权的脱敏文件时，只能运行下面的生成式回归，不能把它称为真实历史结果。

运行时指定可信本机 Python（numpy、onnxruntime、tokenizers）和两个只读模型目录，每个目录含 model.onnx、tokenizer.json。使用 CPU、int64 输入、动态批量，向量模型第一输出取 CLS 或已池化向量并归一化，交叉编码器第一输出为每对一个原始 logit。脚本不下载模型、不读凭证、不访问 Hub 或外部服务，只输出汇总。

```sh
bun test hub/scripts/replayMemoryHistory.test.ts
bun hub/scripts/benchmarkRealMemory.ts "$redacted" "$python" "$encoderDir" "$rerankerDir"
bun hub/scripts/replayMemoryHistory.ts "$redacted" "$python" "$encoderDir" "$rerankerDir"
```

`benchmarkRealMemory.ts` 在 `backend=local` 时可只传历史文件；`semantic / adaptive` 必须再传绝对路径的 Python、向量模型目录和重排模型目录。

如果 gold 来自 Codex 已经发生过的注入，而不是独立人工标注，可显式运行代理模式：

```sh
bun hub/scripts/benchmarkRealMemory.ts --proxy "$observedInjectionHistory"
```

代理结果会带 `labelMode=observed-injection-proxy`，只能用于发现回归，不能当作真实 Recall 或 precision 结论。

- current：调用实际 GrowthStore.recall。hybrid：全文与向量各取前 20，按 RRF（常数 60）融合，核验原文和置信条件后取前 8。rerank：同一候选池，按交叉编码器分数排序，sigmoid < 0.5 拒绝。实验组自动首位须领先次位至少 10%；必须字面匹配的标识符统一走现有路径。实验组与线上准入有差异，只有 hybrid 与 rerank 的对照用于隔离重排序影响。
- 各 `strategy:mode` 行单列：`recallAt1`、`recallAt3`（top-3 任一 gold 命中）、`wrongTopRate`（正例 top-1 有结果但不在 gold）、负例任一命中率、压制次数、超时、P50/P95。自动行另列 `autoPrecision`（返回至少一条的题中 top-1 命中 gold 的比例）和 `autoFalsePositiveRate`（负例返回任意内容的比例）；没有返回的自动正例不进入 precision 分母，但仍计入 Recall。MCP 与 auto 永不合并。每题内存 SQLite 还原相对年龄和作用域，既往反馈权重不重建。交替顺序串行计时，含本机查询推理、检索及自动预算判定，不含预热、建库、生产 RPC 或生成回答；自动 450 ms、主动 1800 ms 以上按漏答计。模型异常或降级中止，不隐去失败样本。
- 成本：文档编码单列；逐组统计向量/重排调用次数、耗时、重排对数和估算新增上下文 token。estimatedContextUsd 只计这些输入 token；本地算力、电费、回答生成和实际账单不在内。缺分母或价格返回 null。测试文件中的 210 条生成式 fixture 和模型桩只验证计分流程，不能作为历史测试报告。

## 主动搜索的 Cross-Encoder 配对实验（仅本机 CLI）

原回放的 rerank 在准入之后，无法挽回已被拒绝的候选。用 `benchmarkCrossEncoder.ts` 分开评估 **候选池、仅重排、拒答、补召**。不改变线上权限、审核、本地/按需策略或自动注入。仅接收上面格式的 `backend=semantic`、留出集均为 `mode=mcp` 的输入。

- `source=redacted-history` 仅用于有可证实历史快照和授权的脱敏回放。另支持 `prior-requests`：把经许可的历史需求原文当作假设已生效的检索库。此时 from 为该要求出现时间，until 为替代时间；只能声称测到历史需求匹配能力，不能声称是已审核记忆或线上效果。不要把一条测试查询复制到候选中。禁用、敏感、跨工作区和无法判断的记录不作为负例。
- 需要已配置的本地 SHAPI_MEMORY_LOCAL_PYTHON、SHAPI_MEMORY_LOCAL_GGUF 和独立 ONNX Python 环境（numpy、onnxruntime、tokenizers）。指定可信的重排模型目录（model.onnx 和 tokenizer.json），不接受远程地址，不下载依赖、不上传数据。只支持单 logit，不要传内置 sigmoid 的模型。

```sh
bun test hub/scripts/benchmarkCrossEncoder.test.ts hub/scripts/replayMemoryHistory.test.ts
bun hub/scripts/benchmarkCrossEncoder.ts "$redacted" "$onnxPython" "$rerankerDir"
```

- 每次还原同一主体、作用域、时间之前的可见版本。现有路径走 GrowthStore.recall 的会话复核；复用实际向量排名，不重复调用编码器。post 为只在现有返回中选择，pre 为原文核验前对全文/向量各 20 的 RRF 前 8 做实验，保留范围、版本、显式排除和冲突校验。强制字面匹配和策略跳过不调用重排。pre **没有**通过线上完整相关性校验，不应直接注入或当作答案。
- Order 只按得分排序；Gate 在同一批分数上要求 sigmoid(logit) ≥ 0.5。分数不是正确概率。rescue 只补空结果：严格超过开发集错误首位最高分和 0.5 才返回，没有可评分开发负例就禁用。测试标签只用于计分。用于该实验的开发集和测试集必须按时间及会话隔离，不能拿留出集拟合门槛。
- 每个策略独立统计首条文本估算 token、重排调用/对数及耗时；排序与截断共享打分，不能把各行调用相加。计时包含现有查询、实验组额外的有界原文读取及相应 CPU 批次，不含预热、文档编码、远程 RPC 或回答生成。超过 1800 ms 按空结果计算。为保证同一模型两批输入的比较，每题轮换 pre/post 调用顺序、串行运行。补召耗时按复用该次查询和前置批次计，不叠加 post 的模型耗时。

### 2026-12-19 本机验证（非线上流量估计）

- 另取本项目 Codex 历史，排除旧 96 次所在会话和相同检索词，使用 37 条更早的需求作候选；原始请求作为搜索词，不是当时 Agent 实际生成的工具参数。开发 3 会话 18 条；留出 5 会话 40 条，其中 16 正例、24 负例。早先的要求须能直接回答或明确约束本次工作，只有主题重合不算。8 条正例的可用依据仅在同一会话的更早轮次。标签由助手在模型打分前单次判定，无双人复核；人工挑选的小样本，不能据此估计自然流量分布。补召是看过首轮汇总后追加的探索，不算全新盲测。
- 输入版本（脱敏文件 SHA-256）：2040f9446ba080f8e35cf368f24975c86f6a5d0c6437dd17df5e1908f5b60846。原文、标签文件和模型均不入库。向量 BGE-small-zh-v1.5-f16 GGUF，Apple arm64，ONNX Runtime 1.23.2，CPU 两线程。配对重跑三次，正确/误中计数稳定，延迟为各轮分位数的中位数，三次不扩大样本数。
- [mMiniLMv2](https://huggingface.co/cross-encoder/mmarco-mMiniLMv2-L12-H384-v1/tree/main/onnx) 的 model_qint8_arm64.onnx，SHA-256 1825907d6c1a9001ff78124780bbde20a614a8c3df3b63409cf3c72c6fe5c8b4；[BGE-base](https://huggingface.co/Xenova/bge-reranker-base/tree/main/onnx) 的 model_int8.onnx，SHA-256 2059d8ef0b6e935b4845e11b38c9af9e9e2e7b91f69fc99efe03254e0a7da8d3。

| 策略 | 首位正确 /16 | 正例错排 | 负例误中 /24 | P50 / P95 ms | 重排调用 / 对数 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 现有（BGE 对照组） | 2 | 1 | 1 | 5.6 / 7.8 | 0 / 0 |
| 现有返回 + mMiniLMv2 Gate | 1 | 1 | 1 | 6.1 / 14.3 | 4 / 4 |
| 现有返回 + BGE Gate | 2 | 1 | 1 | 5.8 / 26.7 | 4 / 4 |
| 原始 RRF（BGE 对照组） | 9 | 6 | 22 | 5.9 / 8.4 | 0 / 0 |
| 前置 mMiniLMv2 Order | 9 | 6 | 22 | 50.0 / 100.4 | 37 / 286 |
| 前置 mMiniLMv2 Gate | 4 | 1 | 3 | 50.0 / 100.4 | 37 / 286 |
| 前置 BGE Order | 11 | 4 | 22 | 150.9 / 290.5 | 37 / 286 |
| 前置 BGE Gate | 10 | 4 | 10 | 150.9 / 290.5 | 37 / 286 |
| mMiniLMv2 空结果补召 | 2 | 1 | 1 | 46.8 / 100.4 | 33 / 254 |
| BGE 空结果补召 | 5 | 2 | 2 | 137.7 / 290.5 | 33 / 254 |

- 15/16 正例进入前置候选；现有路径只返回 4 次、均单条，只有 2 道正例的目标仍可见。BGE 在同一原始池只提升 2 个首位，不应把扩大候选池的收益记给重排器。补召门槛仅用开发集计算，mMiniLMv2 0.98169、BGE 0.98569。BGE 多答对 3 条，也多了 1 条正例错排、1 条负例误中。
- 无付费 API；前置完整打分耗时分别约 2.13 s / 6.60 s 每 40 条；两套整轮实验（含开发、后置和前置）的最大驻留内存中位数约 578 / 804 MiB，不是线上增量。未计算电费或下游生成成本。
- 旧 96 次另行复查：15 次禁用、7 次被安全校验拒绝。其余按历史证据复原；同一轮的 2 次未回答任务的命中，后置 mMiniLMv2 过滤了 2 次，BGE 保留 2 次，前置 BGE 同轮又多返回 1 次同一条渠道说明，仍未回答。两种补召均未改变旧结果。没有完整快照，不能计算这 96 次的真实召回率。

### 分层上线前回归（同一批留出请求，不是新的盲测）

复用上述 SHA-256 对应的 40 条请求和原标签，不以题目改词典。相同准入下，先算所有可选重排对、再按原文过滤：37 次、286 对、约 7.0 s 模型时间，P95 303.55 ms；没有一次改变有据结果顺序。把与模型分数无关的核验提前，未满两个可换位候选时省略模型。此批仍为 37 次找到候选、25 次有排位、16 次进入核验、4 次通过；重排调用 0，P95 8.41 ms（无模型对照 8.08 ms）。三者首位正确 2/16，正例错排 1/16，负例误中 1/24。数值是单次本机观察，**只省成本，没有证明相关性提升**。另以两条有据候选做真实 GGUF + BGE 冒烟，3 次请求中缓存复用 1 次，重排 2 次、4 对，失败 0。旧 96 次复原中，15 次关闭、7 次校验拒绝、其余 74 次仅 2 次返回，重排也没有改变原结果。

## 通用合成回归（不需要配置）

在仓库根目录运行 `bun hub/scripts/benchmarkGeneralRecall.ts`。使用内存 SQLite 和本地规则，无生产连接、用户会话、外部向量服务或模型调用。

- `general`：16 条已确认的通用规则；16 道直接提问、32 道改写、16 道干扰题。该组用于调整词表，不代表未知问题的成功率。
- `prior`：项目已有留出集；20 道正例、10 道负例。两组分别检查 MCP 检索和自动候选首条命中。负例有任何返回都记作误召回。
- `transfer`：12 条不同领域的记忆，分别测试直接问法、转述和干扰问题。只验证排序器的首个高置信结果，不经过 FTS 或模型，不与前两组混算。
- `p95` 使用毫秒，`sqliteChanges` 是 SQLite 受影响的行数（含更新），不是新增记录数或磁盘字节数。正例未命中、错排和负例误召回分开计数。题目编号从 0 开始。

成长中心 → 成长报告的近 7 天命中率 = 有结果 /（有结果 + 无匹配），不包含失败、跳过、去重和预算拦截。MCP 返回次数及 Token 仍按实际回包计费估算。送达依据消费确认；抽样回复重合仅为措辞相似，不能证明模型采纳。每天仅保留聚合计数、固定类别和最多 24 个去重的回复信号，不记录检索原文。夜间在已有北京时间 03:00 调度中对有查询且开启学习和搜索的用户做本地抽测，每次最多 8 题，不计入用户命中或采纳，不自动批准记忆。

## 其他基准

在仓库根目录运行：

- `bun hub/scripts/benchmarkRecall.ts`：固定 30 题，测试 Hub 手动检索、提交时自动召回和 Web 草稿匹配。
- `TEST_EMBED=http://127.0.0.1:端口/v1/embeddings bun hub/scripts/benchmarkRecall.ts`：仅指定**可信、专用**的本机测试端点；会把语料发给该端点。用真实 Runner 客户端和 Hub 本地向量索引测试，不启动 Runner、不连 Qdrant。输入框不调用模型。
- `bun hub/scripts/benchmarkMemory.ts`：仓库内的合成场景和独立留出集。不要用留出题调规则。

前两条使用本机私有文件 `~/.hapi/benchmarks/recall-30/fixture.json`，也可在脚本名后传路径。结构：`notes` 为 `{ project, text }` 数组，`cases` 为 `{ project, query, target }` 数组。target 是同项目记忆的零基下标；无答案用 null。不要把实际语料提交到仓库。

所有记录只在内存 SQLite 里作为已批准样本建库。比对时核对 fixture 指纹，题号从 1 开始。各模式分别要求正例首条命中 ≥ 21/24，负例误召回 0/6，否则退出码非零。向量索引未就绪或检索降级也会失败。

延迟为预热后单并发、每题一次，不含 UI 防抖、远程 RPC、磁盘数据库或模型冷启动。CPU 与 RSS 只计基准进程，模型服务须单独测量。changes 是 SQLite 逻辑修改数，不是磁盘写入字节数。
