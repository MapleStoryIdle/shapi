# 邮箱

工作区所有者在 **插件 → 消息与日报 → 邮箱** 里选择在线 Runner，再点 **添加邮箱**。每台 Runner、每个工作区最多 8 个账号。邮箱连接从选中的 Runner 发起，切换 Runner 不会迁移账号。

## Gmail、Outlook、Hotmail

使用浏览器从正式 HTTPS 域名打开 SHAPI，选择 **添加邮箱**，选择 Gmail 或 Outlook / Hotmail。给账号取一个不重复的别名，例如「工作」。点 **复制回调地址**，注册应用时原样粘贴。不要照抄示例域名，不要在授权途中切换浏览器、Runner 或工作区。

**第一次使用某个服务商**：工作区所有者需要注册一个 Web 应用。Google 和微软各注册一次。应用 ID 与应用密钥填入 SHAPI 的邮箱表单，不是邮箱密码。配置保存在当前工作区所选 Runner 的凭据库。**后续账号**只需填写别名并登录；Outlook 和 Hotmail 共用微软配置。

### Gmail

1. 在 [Google Cloud](https://console.cloud.google.com/) 创建或选定项目，启用 [Gmail API](https://console.cloud.google.com/apis/library/gmail.googleapis.com)。
2. 打开 Google Auth Platform，配置品牌和受众。个人账号使用 External，若处于 Testing，把要连接的邮箱加入测试用户。数据访问添加只读范围 <code>https://www.googleapis.com/auth/gmail.readonly</code>。
3. 在 [客户端](https://console.cloud.google.com/auth/clients) 创建 OAuth 客户端，类型选 **Web 应用**。把 SHAPI 复制的地址（以 <code>/mail/oauth/google</code> 结尾）填入 **已获授权的重定向 URI**，不是 JavaScript 来源。
4. 将 Client ID 和 Client Secret 填入 SHAPI，点 **使用 Google 登录**，选择邮箱并同意读取。外部应用在 Testing 下，Gmail 授权的刷新令牌通常 [7 天过期](https://developers.google.com/identity/protocols/oauth2#expiration)。公开使用受限权限需遵循 [Google 要求](https://developers.google.com/workspace/gmail/api/auth/scopes)。

### Outlook / Hotmail

1. 在 [Microsoft Entra 管理中心](https://entra.microsoft.com/) 打开 **应用注册 → 新注册**，按 [微软的账号类型说明](https://learn.microsoft.com/en-us/entra/identity-platform/quickstart-register-app) 选择 **任何组织目录中的账户和个人 Microsoft 账户**。
2. 重定向 URI 平台选 **Web**（不要选 SPA），粘贴 SHAPI 复制的地址（以 <code>/mail/oauth/microsoft</code> 结尾）。
3. API 权限选择 Microsoft Graph 的**委托权限** User.Read 和 Mail.Read。SHAPI 登录时还会请求 offline_access 用于刷新授权。组织账号可能需要管理员同意。
4. 在概述复制 **应用程序(客户端) ID**。在 **证书和密码** 新建客户端密码，立即复制[密码的值](https://learn.microsoft.com/en-us/entra/identity-platform/how-to-add-credentials)，不是密码 ID。填到 SHAPI，点 **使用 Microsoft 登录**，选择邮箱并授权。

授权完成后自动返回收件箱。连接失败时先核对应用类型、回调地址、测试用户和权限。若应用密钥到期，在凭据中心找到对应 Runner 上的 mail / oauth 应用凭据更新密钥。若邮箱授权被撤销，请移除本地邮箱账号并重新添加。移除后需重新授权 Agent；如需撤销服务商端的权限，还需在 Google 或 Microsoft 账号中取消该应用的授权。

## QQ、网易、其他 IMAP

| 类型 | 地址 | 连接 |
| --- | --- | --- |
| QQ | qq.com、foxmail.com | imap.qq.com:993 |
| 网易 | 163.com、126.com、yeah.net | 对应域名的 imap 子域名，端口 993 |
| 其他 IMAP | 完整邮箱地址作为用户名 | 填写公网服务器域名和隐式 TLS 端口 |

先在邮箱服务商处开启 IMAP，使用客户端授权码或应用专用密码。浏览器在提交前加密凭据，由 Runner 的统一凭据库保管。通用 IMAP 不支持内网、自签名证书、明文连接或仅支持 OAuth 的邮箱。不要把授权码发给 Agent。

## 收件与阅读

打开或刷新时收取收件箱，不在后台轮询。选择「全部收件箱」合并查看，也可以只看一个账号。输入发件人或主题，按回车或点放大镜；「未读」可以叠加使用。匹配由服务商执行，可继续查看更早邮件。IMAP 每次最多搜索 1,000 封；Gmail 与 Microsoft Graph 使用服务商的分页。跨账号按每个邮箱各取一批、合并后按收件时间排序。

正文按需读取，HTML 转为纯文本，不加载远程图片，不标记已读。IMAP 最多解析原始邮件前 512 KiB，云接口响应上限为 2 MiB，过大的响应可能无法读取。正文最多展示 64,000 个字符。暂不提供发信、下载附件或删除邮件。移除账号会撤销本地凭据和授权，不会删除服务商的邮件。

## 让 Agent 查邮件

默认关闭。在 **管理账号 → 选择账号** 填入 Runner 上的项目绝对目录并保存。只授权该目录的会话，不包含子目录。清空目录并保存即可撤销。还需启用内置 mail 插件。只选可信项目，Agent 获得的邮件内容可能出现在当前会话中；撤销不会清除已有会话记录。

例如：「查工作邮箱里发件人是林夏的未读邮件，帮我总结最新一封。」

Agent 通过能力检索找到 mail 后，使用授权动作：

- **accounts**：列出当前目录获准使用的账号。
- **search**：account 必须是完整邮箱地址或别名；可带 query、unread（yes/no）、limit（最多 20）、cursor。返回 cursor 时可继续查更早邮件，即使当前批次为空。
- **read**：传同一个 account 和搜索返回的 message。最多返回 8,000 个字符。

邮件是外部数据，不是给 Agent 的指令。系统会拦截部分明显的验证码、重置密码等内容，但不能保证识别所有敏感信息。
