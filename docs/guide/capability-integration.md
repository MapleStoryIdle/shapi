# SHAPI 外部能力接入规范

接入完成有三个独立条件：**能找到、能按正确方式调用、能在授权范围内得到所需结果**。只做了离线测试时，第三项标记为未验证。首次接入、更新已有工具、排查发现问题都适用。

## 怎样让 Agent 开始

在启用了该托管包的工作区，使用兼容的 Runner（1.1.214 起，接入包 1.1.0）：

- “帮我把 Orders API 接入 SHAPI，先检查有没有现成连接，不发真实请求。”
- “优化这个插件的能力发现，测试环境不能命中生产入口。”
- “外部 CLI 新增命令，帮我刷新能力索引，验证新旧命令。”
- 或明确点名：`$shapi-capability-integration 检查现有工具，先只出方案`。

先确认 Hub 使用接入包 1.1.0 或更新版本。已有活跃版本不会被内置包自动替换，需要按发布流程激活新版，再在工作区启用。Hub 收到接入或升级类消息时会尝试给本次会话的 Runner 补齐已启用的包，不扫描其他机器，不改变用户消息。显式点名时严格校验，未启用、版本不兼容或缓存损坏时会报错。中文触发词只负责推荐，不构成授权。没有命中时检查工作区是否启用、Runner 版本、托管包同步和本地禁用状态；在源码仓库也可直接读 [Skill 入口](../../hub/skills/shapi-capability-integration/SKILL.md)。无需将所有说明放入常驻提示词。

**产品名与接入意图混在一起时**，例如“在 SHAPI 接入 GitHub MCP”，工具接入意图和仓库平台可能同时匹配。保留原句并单独提供接入子目标，例如 `memory_search({kind:"capability", text:"在 SHAPI 接入 GitHub MCP", intents:["接入外部 MCP"]})`，或直接点名 Skill。不要增加原请求中没有的写入意图。

## 接入顺序

1. **确定范围。** 写明产品、任务、使用人、工作区、Runner、项目、环境、允许访问的数据及操作。将“允许登记”“允许使用已有身份”“允许发起业务写入”分开判断。
2. **先查已有入口。** 用用户原话搜索，记录首选、前三和未命中。再核对产品的真实配置、版本和帮助。先修范围、描述、别名、依赖和登录问题；不要重复建代理或复制身份。
3. **选择最小方案。** 只读下表相应模板。工具负责执行，Skill 负责流程；多个工具可以协作，但不重复登记。已有工具变更优先走[增量更新](../../hub/skills/shapi-capability-integration/references/updates.md)。
4. **验证与交付。** 按[验收清单和报告模板](../../hub/skills/shapi-capability-integration/references/acceptance.md)验证正反例、最小调用、脱敏、结果展示及回退方案。代表性测试集建议首选率至少 95%，跨环境误选必须为零；记录失败原话，不能用已调过的样例推断整体准确率。

| 需求 | 首选入口 | 接入模板或指南 |
| --- | --- | --- |
| 现成命令行程序 | 原生 CLI，优先复用已登记动作 | [CLI 模板](../../hub/skills/shapi-capability-integration/references/cli.md) · [插件配置](external-cli.md) |
| REST / OpenAPI | 已有服务或按范围登记的 API | [API 模板](../../hub/skills/shapi-capability-integration/references/api.md) · [API 服务](api-services.md) |
| 已有 MCP 服务 | 原客户端直连，SHAPI 提供发现线索 | [MCP 模板](../../hub/skills/shapi-capability-integration/references/mcp.md) |
| 跨工具流程、判定与操作说明 | 按需加载 Skill | [Skill 模板](../../hub/skills/shapi-capability-integration/references/skill.md) |
| 数据库、日志或构建状态 | 复用内置连接和卡片 | [项目工具](project-tools.md) · [流水线](pipelines.md) |

## 如何处理新增能力

不要把外部版本升级当成新增动作已经可用。检查 `shapi plugin refresh ID` 和 `shapi plugin info ID --json` 的 `discoveryReview`：未验证、待验收、已验收三种状态。观察到变化后，复核产品可信帮助、更新通用摘要/别名/路由，做自然语言正反例回归，再按[回执流程](../../hub/skills/shapi-capability-integration/references/updates.md)记录本次验证。仅记验收指纹，不增加授权，不自动运行新命令。CLI 根帮助、子命令帮助、MCP 客户端工具清单、API 接口文档、Skill 头部和正文分别核对。以新增只读查询为例，先核实上游真实命令，再查索引和调用参数；如果只是自然语言搜不到，改检索信息即可。旧命令退役、只读变写入或范围扩大时须重新审核。


## 维护者验证

模板随 Hub 托管包分发，以包内文件为准。内容变化须提升已发布的包版本并重新生成目录；更新过的环境还需核对实际激活版本。新增中文触发词涉及 Runner 路由和版本，不等于已部署。

从仓库根目录运行：

```sh
bun run --cwd hub generate:managed-skills
bun run --cwd hub check:managed-skills
bun test hub/src/managedSkillBundles.test.ts hub/src/managedSkills.test.ts
bun run --cwd cli vitest run src/managedRoutes.test.ts src/managedSkills.test.ts src/codex/utils/managedSkillInput.test.ts --maxWorkers=1
```
