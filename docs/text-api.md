# SHAPI 文本 API

在运行 **Runner** 的电脑上设置，每台电脑独立。提示词优化、手动和定时日报、会话总结、接力摘要、任务拆解均调用这里的服务。生成这些文字不会创建 Codex 会话；确认接力、派发任务和 Agent 执行仍沿用 Codex。文本服务出错不会自动切到其他服务或 CLI。

## 界面配置

在 SHAPI 打开 **设置 → 服务与集成 → 文本 API**。需要已支持此功能的 Hub/Web 和在线 Runner（1.1.51 起）。如果有多台电脑，先选运行任务的那台。

1. 选「本机 Magpie」可直接使用已有认证。也可选「自定义 API」，填写基础地址、协议、API Key 和默认模型。无需认证时勾选「无需密钥」。
2. 按需展开「高级设置」调整流式输出、推理强度，或为不同任务指定单独的模型。
3. 「测试连接」用当前表单的默认模型发送一条固定短消息，不带聊天记录，不保存改动，可能产生费用。返回耗时，最多等待 20 秒。点「保存」才会写入该电脑，下一次请求生效。

新密钥需通过 HTTPS 或 localhost 页面填写，浏览器用目标 Runner 的公钥加密后提交。界面不会读回密钥。地址和协议不变时留空可沿用原密钥（包括手动配置的环境变量或密钥文件）；更换地址或协议需要重新输入。切回 Magpie 并保存会替换自定义配置。

界面新填的密钥保存在 Runner 本机的 `$HAPI_HOME/text-api.json` 中（文件权限 600，密钥字段为明文），请勿分享这个文件。若希望密钥与配置分开管理，使用下方的 `apiKeyFile` 或 `apiKeyEnv`。

## 命令行查看和测试

```sh
shapi text-api status
shapi text-api init
shapi text-api test
```

- `status` 查看配置文件路径和模型，不请求模型，不输出密钥。
- `init` 在 `$HAPI_HOME/text-api.json`（默认 `~/.hapi/text-api.json`）生成一份本机配置，不覆盖已有文件。
- `test` 发送一条固定测试文本，不使用会话记录，可能产生费用。

没有配置文件时默认使用本机 Magpie。Runner 从 `$CODEX_HOME/config.toml`（默认 `~/.codex/config.toml`）读取 `model_providers.magpie` 的本机地址和认证信息，不需要复制密钥。恢复默认时可将 JSON 改为：

```json
{
    "provider": "magpie",
    "model": "gpt-6.2-sol"
}
```

## 换用 OpenAI 兼容服务

将 JSON 替换为以下内容，改成自己的地址、模型和密钥文件路径：

```json
{
    "provider": "openai-compatible",
    "protocol": "chat-completions",
    "baseUrl": "https://example.com/v1",
    "apiKeyFile": "/absolute/path/to/text-api.key",
    "model": "your-default-model",
    "models": {
        "optimize": "your-fast-model",
        "plan": "your-planning-model"
    },
    "stream": true
}
```

- `baseUrl` 是基础地址，不含最后的接口路径。协议填 `responses`（追加 `/responses`）或 `chat-completions`（追加 `/chat/completions`）。远程地址要求 HTTPS；本机回环地址可用 HTTP。不允许重定向。
- `apiKeyFile` 使用绝对路径，文件只写密钥，不含 Bearer 前缀，建议权限 600。也可改为 `"apiKeyEnv": "MY_TEXT_API_KEY"`，两者只选一个。变量需在 Runner 进程环境中；仅在当前终端 export 不会改变已启动的 Runner。服务无需认证时可省略。自定义服务不会继承 Magpie 的认证信息。
- `models` 可省略，按需覆盖 `optimize`、`daily`、`summary`、`handoff`、`plan`。Magpie 拆解任务默认使用规划器选择的模型；自定义服务默认使用其 `model`。执行步骤的 Agent 模型独立设置。
- 不支持流式响应时设 `"stream": false`。自定义接口默认不传推理强度，可按需设置 `effort` 为 `low`、`medium`、`high` 或 `xhigh`。
- 修改 JSON 或密钥文件后，**下一次请求生效**。无效配置会报错，不会把数据转发给备用服务。

更换服务前请确认其数据处理规则：提示词默认仅带草稿，勾选上下文后额外附带最近最多 6 条可见对话；日报使用限长的活动记录，摘要使用选取的对话片段，拆解使用任务目标。请勿把密钥写进提示词、聊天或项目仓库。
