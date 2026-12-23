# CLI 接入与发现优化

**交付模板**：工具 ID / 版本 / 来源与指纹 / 目标 Runner / 代表任务与反例 / 已有动作 / 登录方式（只写类型）/ 变更前后元数据 / 测试结果。

## 已有优先

在目标 Runner 的托管会话执行。以下 `sample` 是占位 ID，先查 `shapi --version` 和当前命令帮助。不要复制示例的账号、环境或版本。

```sh
shapi plugin search "查询制品版本" --diagnostics
shapi plugin info sample --json
```

- 已登记：核对状态、版本、动作、环境、替代关系和可见范围。已停用或受限时先说明，不重复导入。
- 未登记：用 `shapi plugin discover --json`（必要时 `--offset 20`）和 `shapi plugin inspect sample --json` 核对来源。仅在用户要求接入、确认来源可信且目标唯一时 `shapi plugin import sample --json`。**登记即启用**，不是只预览。再读一次 info。
- `cli-profile` 是产品介绍，`executable:false` 不等于所有动作不可用。从返回的 actions 选确切动作。优先固定的只读动作；需要原生子命令时，检查实际动作名和授权，不能假定叫 native 或 run。

## 只改发现元数据

摘要写用户任务和最有用的子命令（≤160 字）；别名写不同叫法（≤8 条）；关键词写有区分度的短语（≤32 条），每条别名或关键词 ≤40 字。不塞完整参数、私有信息或“查一下”等泛词。生产、测试和通用入口按实际用途选 production、test 或 any。限定环境的关键词只在对应环境直接推荐；未指明环境时仍可能按别名召回，执行前要核对。

下面仅示意**新**配置。先保存原值；数组整体替换，已有项要合并去重。REV、PROFILE_REV 来自最近一次 info 的 revision、profileRevision（后者缺失才取 0）。仅执行需要的步骤。

```sh
printf '%s' '{"summary":"查询制品版本和构建状态","aliases":["构建号","制品追溯"]}' |
  shapi plugin update sample --input-stdin --rev "$REV" --profile-rev "$PROFILE_REV"
shapi plugin info sample --json
# 用刚读回的两个版本重新赋值，再改路由
printf '%s' '{"keywords":["制品版本","构建记录"],"environment":"production"}' |
  shapi plugin routing sample --input-stdin --rev "$REV" --profile-rev "$PROFILE_REV"
shapi plugin info sample --json
```

冲突先重新比较；未知结果先读回。未指定的字段不改。不要为提高命中率改变授权、关闭其他插件或跨环境替换。回滚时用当前版本和已保存的原值恢复对应字段，不能用 null 代替未知旧值。

## 核对调用

```sh
shapi plugin help sample "$ACTION" --json
shapi plugin doctor sample --json
```

也可使用返回的 nextLookup，或单独请求 `memory_search({kind:"capability", pluginId:"sample", actionId:"动作名", detail:"usage"})`，不要混入搜索参数。按实际 usage 调用：

- 原生 argv：`shapi plugin run sample "$ACTION" --rev "$REV" -- --help`。先确认该程序的帮助不会执行业务，再查目标子命令的帮助。只用帮助明确支持的只读或 dry-run 形式。
- 结构化动作：`printf '%s' '{"service":"demo"}' | shapi plugin run sample plan --rev "$REV" --input-stdin --json`。仅适用于有此 schema 的动作，不把 argv 和结构化输入混用。

`plugin doctor` 查登记健康；插件自己的 doctor 查依赖，二者不同。终端成功而 Runner 失败时，先比对实际执行用户、依赖路径、配置目录、工作目录和受控登录。能指定路径时用经过核对的绝对路径，保留文件权限；不要输出环境变量全集、扩大系统 PATH 或复制凭据。子命令索引是线索，不会自动创建独立动作。
