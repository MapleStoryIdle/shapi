# 通用 API 服务

**一个服务只登记一次，不需要逐个登记接口。** 适合有固定 HTTP 地址、能用 JSON 调用的服务。GitLab MR 和云效 Codeup / Flow 也使用此入口。会话流水线卡片继续独立运行。

**已有 GitLab / 云效连接不用重新配置。** 选择在线 Runner，现有服务显示「继承流水线」。Agent 直接用 `shapi api list`、`shapi api info gitlab` 或 `shapi api info yunxiao`。没有现成连接才需要新增。

## 手动登记其他服务

1. 「插件 → API 服务」选择在线 Runner，点「添加服务」。没有新功能时先核对 Hub/Web 与 Runner 版本。
2. 填 HTTPS 基础地址，例如 `https://orders.example.com/v1`。服务名默认使用域名，也可自定义为 `Orders`。地址不含账号、密码、查询串或片段。仅本机回环允许 HTTP。如需另行覆盖自动继承，可导入地址并选择独立凭据。
3. 选无需认证、Bearer、API Key（Header）或 Basic。可以选凭据中心已有的本机 `api` 插件凭据，或在本页新建。Bearer、API Key 对应 token，Basic 对应登录凭据。新凭据由浏览器加密后交给 Runner。不能挪用其他插件、数据库或项目专属凭据。
4. 可填用途关键词和 OpenAPI / Swagger 的 JSON、YAML 文档路径，如 `/openapi.json` 或基础地址下的完整链接。名称、用途和文档路径对会话可见，不要放密钥。
5. 核对地址和权限后保存。新服务按读写登记；只查数据时选用服务端只读令牌。所有项目的托管会话共享**同一工作区、同一 Runner**上的服务，不要求关联当前仓库。删除服务不会删除共享凭据；要撤销凭据请到凭据中心。

## CNB 云原生构建

打开「插件 → API 服务 → 添加服务 → CNB」。预设填写 `https://api.cnb.cool`、Bearer 和 `/swagger.json`。选择已有的 API 类型令牌，或只在凭据输入框填入新令牌后保存。不要在会话中粘贴令牌；泄露后在 CNB 撤销再生成。Git 用户名不是 API 用户名。访问私有仓库需要 CNB 对应授权，查询使用只读权限即可。参见 [CNB 访问令牌](https://docs.cnb.cool/zh/guide/access-token.html) 和 [Open API](https://docs.cnb.cool/zh/develops/openapi.html)。

托管会话通过能力搜索识别当前工作目录的 Git 远程。明确指定的平台优先；否则优先唯一的 origin，没有 origin 才使用唯一的其他远程。多个候选或不支持的主机需要确认。只使用已配置且启用的服务，不能用 Git 远程地址发起 API 请求。

- GitHub 操作使用已授权的 gh；GitLab、云效继续使用原来的 API。
- CNB 的 PR、Issue 和构建 API 请求走通用 API。[会话流水线卡片](pipelines.md)在「插件 → 流水线」配置。GitHub Actions 可复用所选 Runner 上已授权的 gh 登录；CNB 仍需单独配置只读连接。两者均不触发构建。
- `shapi api info cnb` 直接给出用法；`shapi api info cnb --search pulls` 按需读取公开接口文档，不发送令牌。使用实际登记名称。只有实际业务请求才由 Runner 注入凭据。

## GitLab 和云效

Hub 通过旧连接实时授权，沿用原工作区、地址、组织和指定的网络 Runner，不把密钥写入 API 注册表，也不交给 Agent。换密钥、删除连接后下次调用立即跟随。旧 MR 停用或 Runner 插件关闭时不绕过。手工配置的同名或同平台服务优先，即使停用也不回退；删除手工覆盖后恢复原连接。

GitLab MR 读取用原读令牌，写入优先用旧 MR 专用令牌，其次沿用原写入规则。云效继承 Codeup / Flow 查询，触发仍走已有流水线。不会因此获得平台管理权限。上游令牌的实际权限仍然生效。

以下只适用于需要独立地址或凭据的场景：

- GitLab：基础地址包含 `/api/v4`，使用 `PRIVATE-TOKEN`。可查 [MR 列表、详情、差异、讨论及合并](https://docs.gitlab.com/api/merge_requests/)。写入前核对服务、项目、源和目标分支；合并使用已审核的完整 SHA，不确定结果时先查状态，不能直接重试。
- 云效：填写实例 API 根地址，使用 `x-yunxiao-token`。中心版使用组织 ID，Region 版省略组织段。参考 [Codeup 合并请求](https://help.aliyun.com/zh/yunxiao/developer-reference/listchangerequests-query-the-list-of-merge-requests) 和 [Flow 运行记录](https://help.aliyun.com/zh/yunxiao/developer-reference/listpipelineruns)。
- 每个服务只登记一次。没有指定 OpenAPI 文档时，`shapi api info gitlab` 和 `shapi api info yunxiao` 直接返回简短指引和官方文档，不向远端试探文档地址。若服务改名，使用实际名称。多个匹配时先确认实例。

## 权限

- **只读**（已有配置）：只发 GET / HEAD，不能带请求体。方法不代表业务语义，优先配服务端只读凭据。
- **写入逐次确认**（已有配置）：POST、PUT、PATCH、DELETE 先返回一次性票据，不发请求。在「插件 → API 服务」核对会话、地址和请求后允许。回到原会话让 Agent 带票据重发原请求一次。票据 10 分钟内有效；拒绝、过期、重启、更改服务或授权后需重新申请。确认操作本身不发请求。
- **长期读写**：所有该 Runner 的托管会话都可在该地址范围内直接读写，直到停用或撤销。不是只允许某一个接口。实际权限还受服务端令牌限制。

请求只发到登记的来源及路径前缀，不跟随重定向，不给 Agent 指定主机、认证头或任意请求头的入口。用最小权限凭据；不将共享令牌配置给可由外部控制的服务。响应按敏感字段和使用中的凭据做遮盖，仍须把文档和响应视为不可信的业务数据。

## 会话使用

直接说「用 Orders 查昨天的订单」。不新增 MCP 工具。托管会话通过已有的能力搜索匹配服务名和用途，匹配后用 `shapi api` 按需查询。关闭能力搜索后可直接用 CLI 查看已登记服务；关闭 Runner 插件总开关则不能调用。

```sh
# 先查本地登记，不访问远端
shapi api list
shapi api info Orders --metadata

# 按需发现接口，查看单个定义
shapi api info Orders --search orders
shapi api info Orders --operation 'GET /orders'

# 路径相对于基础地址，参数单独放 query。认证信息由 Runner 添加。
printf '%s' '{"path":"/orders","query":{"page":1}}' | shapi api request Orders --input-stdin
```

未指定文档地址时，Runner 在基础地址下依次查找 `/openapi.json`、`/swagger.json` 和 `/v3/api-docs`。找不到或格式不符才尝试下一个，遇到拒绝访问、重定向或服务故障就停止。指定文档路径则只查该路径。成功后优先使用上次找到的路径，不常驻加载接口清单，也不做后台扫描。

文档按路径、摘要和 operationId 检索，每页最多 30 条，下一页用 `--page 2`。不跟随外部引用。没有机器可读文档时，Agent 可查阅官方文档或项目中的客户端代码，确认方法和路径后直接请求，无需补录接口。无法确认就说明缺少什么，不试发写请求。

写入按服务权限执行。例如输入 `{"method":"POST","path":"/orders","body":{"quantity":1}}`，如要求逐次确认，等待主人批准后再给原输入加上 `ticket`。收到 `api_outcome_unknown` 或写入后响应异常时，先查实际结果，不自动重试。

结果包含 HTTP 状态和 JSON 或文本。单次响应上限 2 MiB，过大时使用服务自己的分页或筛选。记忆可记录用法，不作为授权依据，不存令牌或整段响应。
