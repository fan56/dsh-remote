# @aiwayds/dsh-remote

[English](README.md) | 中文

把**原汁原味的官方 DeepSeek Harness `web` 界面**安全地暴露到你的局域网，用 Chrome 等浏览器输入网址或扫码即可远程操作。

## 为什么用反向代理而不是重写网页？

- **完整官方 `web` profile 体验**：保留官方全部会话管理、流式输出、`ask-user` 提问、权限审批、工作区文件浏览、多模态上传与插件页面，无需再维护第二套前端。
- **双模式自动适配（Dual-Mode）**：
  - **`in-process` 模式**（运行在 `dsh --profile web` 内）：直接挂载到当前宿主的 `webServer`，通过临时内存 HMAC 鉴权头 + `ctx.connection.authentication` 注册官方认证提供方，零额外子进程。
  - **`managed-web` 模式**（运行在 `desktop` / `opentui` / `tui` 内）：插件在回环地址拉起受保护的 `dsh --profile web --no-open --host 127.0.0.1 --port 0` 子进程（带 `DSH_REMOTE_UPSTREAM_CHILD=1` 防递归保护），每个局域网设备在内存中持有独立的真实上游会话 Cookie，互不泄露。
- **局域网门禁与设备管理**：
  - 256 位随机访问令牌（`/?remote_token=...` 或登录页粘贴令牌/完整链接）。
  - 120 秒一次性扫码登录票据（URL fragment `#ticket`，POST 兑换后即失效）。
  - HMAC 签名 `HttpOnly; SameSite=Lax; Path=/` 会话 Cookie，Chrome 扫码/跳转直接进入。
  - 设备列表与实时踢下线（立即销毁该设备所有活跃 HTTP / SSE / WebSocket 套接字）。
  - 令牌轮换（可选立即踢出全部旧设备并轮换签名密钥）。

## 安装

```bash
# web / opentui / tui profile（本地路径）
dsh plugin --profile web add /Users/qingguee/repo/dsh-remote
```

**Desktop App 安装方式**（DSH CLI 保留了 `desktop` profile 给 Electron 应用独占管理）：
- 方式一：在 Desktop App 的 **插件** 页面填入本地路径 `/Users/qingguee/repo/dsh-remote` 安装；
- 方式二：在 `~/.dsh/profiles/desktop` 目录执行 `pnpm add file:/Users/qingguee/repo/dsh-remote`，并把 `"@aiwayds/dsh-remote"` 加入 `package.json` 的 `dsh.profile.bundles`。

安装后重启对应 DSH 宿主，即可在日志看到局域网地址与终端二维码，或在设置面板打开 **远程访问**。

## 使用说明

1. 打开手机或另一台电脑的 **Chrome**（与宿主机处于同一局域网或 Tailscale/VPN 网段）。
2. 在电脑端 DSH 的 **远程访问** 面板点击「生成一次性二维码」扫码，或复制「带令牌登录链接」打开。
3. 浏览器会获得签名会话 Cookie 并跳转到完整的官方 Web UI。

## 安全与 HTTPS 说明

- 支持三种 TLS 模式（`tlsMode`）：
  - **`off`（默认）**：局域网明文 HTTP，仅适合受信任家庭/办公内网。
  - **`self-signed`**：内置调用本机 `openssl` 在 `$DSH_HOME/dsh-remote-tls/` 生成持久化本地 Root CA，并按当前局域网 IP 动态签发带 IP/DNS SAN 的服务器证书（换 IP 自动重签）；启动后可通过 `/_remote_auth/ca.crt` 下载并在设备系统/浏览器中信任一次，即可在 Chrome 获得永久绿锁、安全上下文 API 与 `wss://`，同时会话 Cookie 自动附带 `Secure` 标记。
  - **`custom`**：使用自有 PEM 证书链（`tlsCert`）和无口令私钥（`tlsKey`），校验失败时拒绝启动，绝不回退明文 HTTP。
- 请勿在公共 Wi-Fi 或未受保护的公网直接暴露端口；跨网访问建议配合 Tailscale 或 HTTPS 反向代理。
- `managed-web` 模式下，独立子进程与当前 Desktop/TUI 共享 `~/.dsh` 会话存储；DSH 对每个会话采用单写入方锁，请避免在两端同时向同一个会话发送消息。
- 详细配置键、环境变量与 `/remote` 斜杠命令见 [docs/configuration.zh.md](docs/configuration.zh.md)。
