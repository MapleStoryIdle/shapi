# API 服务接入

**服务模板**（登记前核对，不是可提交的请求体）：

| 字段 | 示例或规则 |
| --- | --- |
| 名称、用途 | Orders，按订单号查发货状态 |
| 范围 | 工作区、Runner、环境、允许访问的项目 |
| 来源 | https://orders.example.com/v1；文档 /openapi.json |
| 身份 | 服务端只读；仅记录凭据引用类型和归属 |
| 验证 | GET /orders，最小分页，核对字段、状态及敏感列 |
| 回退 | 恢复旧地址、权限或停用新入口，单独核实凭据撤销 |

1. `shapi api list`、`shapi api info Orders --metadata` 查本地登记与继承。缺连接时使用现有管理入口「插件 → API 服务」，不虚构写入命令。先确认共享范围：同一工作区和 Runner 的其他项目也可能使用；项目专用凭据不能挪作共享。
2. 核对 HTTPS 来源、路径前缀和权限。只查数据用服务端只读身份。地址、名称和描述不能含认证信息；认证由 Runner 注入。没有授权不探测远端。
3. 允许读取文档时用 `shapi api info Orders --search orders` 和 `shapi api info Orders --operation 'GET /orders'`。没有机器可读定义时核对可信接口说明或客户端代码。不能凭相似接口猜参数。
4. 确认只读、访问范围和字段后再请求。例如仅当目标支持这些参数时：

```sh
printf '%s' '{"path":"/orders","query":{"page":1,"limit":1}}' |
  shapi api request Orders --input-stdin
```

核对 HTTP 状态、业务状态、字段、分页和脱敏。不要跟随到新来源；不要以其他身份绕过拒绝。写操作不是验收探针；需要逐次批准时按当前提示确认原输入，结果未知先查目标状态。
