# SHAPI Android

轻量 WebView 客户端（Android 8.0 / API 26 起）。Hub 和 Runner 仍在原机器上运行。
安装后输入可信的 HTTPS Hub 根地址（可带端口），在网页中正常登录。连接后记住地址；
页面随 Hub 更新。系统返回手势先退网页历史，在首页可以切换 Hub 或退出。
切换地址不会注销原站点；共用设备请先在网页退出，必要时清除应用数据。

- 系统文件选择器、相机拍照、同站 HTTPS 下载和 SHAPI 的 Blob 文件导出（最多 64 MiB）。
  每次保存均须用户选择目标。只申请网络权限，不申请广泛存储或相机权限。
- 不内置服务器地址、登录凭据或原生脚本接口；不接受明文 HTTP、自签名证书例外、
  带令牌的登录链接或任意自定义协议。外站 HTTPS 点击交给系统浏览器。
- 非离线客户端；不包含原生推送。建议使用最新 Android System WebView。

## 预览包

在 GitHub Actions 的 **Build SHAPI full packages** 选择 **test**。
运行结束后下载一天内有效的 **android-apk**，解压并校验 android.sha256，
安装 shapi-android-test.apk。包名以 .preview 结尾，不影响正式版。
每次 test 都用新的临时签名，安装下一次预览包前需要卸载旧预览版（会清除其本地数据）。

## 本地构建

Linux / macOS，JDK 17 或 21、Android SDK Platform 35、Build Tools 35.0.0、
Node 20+、zip、OpenSSL。配置 JAVA_HOME、PATH 和 ANDROID_HOME。自仓库根目录运行：

```sh
bash android/build.sh test 1
bash android/sign.sh test
```

输出 android/out/shapi-android-test.apk。脚本运行地址校验与下载协议测试，
检查清单、权限、包名、对齐和签名。正式版配置见 docs/agents/release.md。
提交前请用真机验证首次连接、重启免填、错误证书、登录、软键盘、深浅色、
系统返回、文件上传、拍照和导出文件。测试签名不能用于正式发布。
