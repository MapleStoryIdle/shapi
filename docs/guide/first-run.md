# SHAPI 完整版 · 首次配置

适用于 [完整包 1.0.49 / Runner 1.1.204](https://github.com/MapleStoryIdle/shapi/releases/tag/full-v1.0.49-r1.1.204)。一个程序包含 Hub、内置 Web、CLI 和 Runner。运行成品不需要安装 Bun 或 Node.js。想用哪个 AI 助手，就在运行 Runner 的机器上单独安装、登录对应的 CLI。

下面先在**一台个人电脑**上跑通。完成的标志：浏览器能登录、机器在线、能从指定目录开始会话。已经有 Hub？跳到第 4 步，使用管理员提供的 HTTPS 地址和你自己的工作区。

## 1. 选包、校验、解压

在 [Release 下载页](https://github.com/MapleStoryIdle/shapi/releases/tag/full-v1.0.49-r1.1.204) 下载对应文件和 `SHA256SUMS`，放到同一空目录。不要把 GitHub 页面底部的 Source code 当作可执行包。

| 电脑 | 下载 |
| --- | --- |
| Mac · Apple 芯片 | [shapi-full-macos-arm64.tar.gz](https://github.com/MapleStoryIdle/shapi/releases/download/full-v1.0.49-r1.1.204/shapi-full-macos-arm64.tar.gz) |
| Mac · Intel | [shapi-full-macos-x64.tar.gz](https://github.com/MapleStoryIdle/shapi/releases/download/full-v1.0.49-r1.1.204/shapi-full-macos-x64.tar.gz) |
| Linux · x86_64，glibc | [shapi-full-linux-x64.tar.gz](https://github.com/MapleStoryIdle/shapi/releases/download/full-v1.0.49-r1.1.204/shapi-full-linux-x64.tar.gz) |
| Linux · aarch64，glibc | [shapi-full-linux-arm64.tar.gz](https://github.com/MapleStoryIdle/shapi/releases/download/full-v1.0.49-r1.1.204/shapi-full-linux-arm64.tar.gz) |
| Windows · x64 | [shapi-full-windows-x64.zip](https://github.com/MapleStoryIdle/shapi/releases/download/full-v1.0.49-r1.1.204/shapi-full-windows-x64.zip) |

macOS / Linux：在下载目录打开终端。按表修改文件名。校验不通过就停止，不要执行。

```sh
uname -m
pkg=shapi-full-macos-arm64.tar.gz
grep -F "  $pkg" SHA256SUMS | shasum -a 256 -c - && tar -xzf "$pkg"
```

Linux 没有 `shasum` 时，用 `sha256sum -c -` 替换 `shasum -a 256 -c -`。解压后：

```sh
cd shapi-full
./shapi --version
```

Windows PowerShell：

```powershell
$pkg = "shapi-full-windows-x64.zip"
$sum = (Get-FileHash $pkg -Algorithm SHA256).Hash.ToLowerInvariant()
if (-not ((Get-Content SHA256SUMS) -contains "$sum  $pkg")) { throw "SHA256 mismatch" }
Expand-Archive $pkg -DestinationPath .
cd shapi-full
.\shapi.exe --version
```

预期显示 `SHAPI version: 1.0.49`。这是完整程序版本，Runner 单独计版。发布包没有厂商公证或商业代码签名，请核对下载来源与校验值。

## 2. 第一个终端：仅在本机临时开放注册

进入解压后的 `shapi-full` 目录。保持终端运行。以下示例固定使用 `127.0.0.1:3006`，不要在开放注册时改为公网监听、转发端口或开启隧道。共享电脑应改用管理员控制的注册方式。

macOS / Linux：

```sh
HAPI_PUBLIC_URL=http://127.0.0.1:3006 HAPI_REGISTRATION_MODE=open ./shapi hub --host 127.0.0.1 --port 3006
```

Windows PowerShell：

```powershell
$env:HAPI_PUBLIC_URL="http://127.0.0.1:3006"
$env:HAPI_REGISTRATION_MODE="open"
.\shapi.exe hub --host 127.0.0.1 --port 3006
```

浏览器打开 [本机健康检查](http://127.0.0.1:3006/health)，应看到 `status` 为 `ok`。终端输出可能含敏感信息，不要公开完整截图。

## 3. 第二个终端：注册一次，然后关闭注册

另开终端，进入同一目录。只执行一次。Windows 下把 `./shapi` 换成 `.\shapi.exe`。

```sh
./shapi workspace register --hub http://127.0.0.1:3006 --name personal
```

立即将打印的 **spw 开头的工作区凭据**保存到密码管理器。凭据只显示一次。不要发到聊天、提交到仓库或写入命令行历史。

回到第一个终端，按 Ctrl+C 停止 Hub，保持相同的系统用户和数据目录，改用以下命令长期运行。**不要再次创建工作区。**

```sh
HAPI_PUBLIC_URL=http://127.0.0.1:3006 HAPI_REGISTRATION_MODE=closed ./shapi hub --host 127.0.0.1 --port 3006
```

Windows PowerShell：

```powershell
$env:HAPI_REGISTRATION_MODE="closed"
.\shapi.exe hub --host 127.0.0.1 --port 3006
```

## 4. 登录 Web、配对 Runner

在浏览器打开 [本机 Hub](http://127.0.0.1:3006/)，用工作区凭据登录。第二个终端执行：

```sh
./shapi runner pair --hub http://127.0.0.1:3006 --name my-computer
```

按终端提示打开同一个 Hub 的 `/pair` 页面，输入配对码。只确认自己刚发起、机器名正确的请求。配对成功后，Runner 自动保管自己的凭据，**不能把 spw 当 Runner 密钥**。

如果 Hub 在其他服务器，所有命令和浏览器都使用同一个 `https://你的域名`，不要用本机地址。不要把 Hub 的数据目录复制到其他机器。

## 5. 启动并验证

第二个终端，选择自己的项目目录，示例用一个空目录验证：

```sh
export HAPI_API_URL=http://127.0.0.1:3006
mkdir -p "$HOME/shapi-projects"
./shapi runner start --workspace-root "$HOME/shapi-projects"
./shapi runner status
```

Windows PowerShell：

```powershell
$env:HAPI_API_URL="http://127.0.0.1:3006"
New-Item -ItemType Directory -Force "$HOME\shapi-projects" | Out-Null
.\shapi.exe runner start --workspace-root "$HOME\shapi-projects"
.\shapi.exe runner status
```

看到 `Runner is running` 后，刷新 Web，确认机器在线。点击「新建」，选机器、项目和已经登录的模型，发送「只回复 OK，不修改文件」。没有登录 AI 工具时，可先验证机器在线和目录浏览。

`--workspace-root` 限制文件浏览范围，不是命令执行沙箱。请用普通用户运行，只授权可信设备。后续见 [日常使用与排错](./using-shapi.md)。
