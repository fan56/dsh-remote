### [GitHub 仓库](https://github.com/fan56/dsh-remote)

通过局域网网址和二维码安全访问**完整的官方 DeepSeek Harness `web` 界面**，用 Chrome 即可远程操作。

### 核心能力

- 透明反向代理真实官方 Web UI（HTTP/1.1、SSE `/client-hmr`、WebSocket `/api/remote.mux`、文件上传与插件页面）。
- 双模式自动切换：`web` profile 使用 `in-process` 直连；`desktop` / `opentui` / `tui` 自动使用 `managed-web` 回环子进程。
- 256 位随机令牌登录 + 120 秒一次性扫码票据 + `HttpOnly; SameSite=Lax` 签名会话 Cookie（HTTPS 下自动带 `Secure`）。
- 原生支持 LAN HTTPS：`off` / `self-signed`（本地 CA 自动签发动态 IP SAN 证书，提供 `/_remote_auth/ca.crt` 下载信任）/ `custom`（自有 PEM 证书与私钥）。
- 面板实时查看在线设备、单台/全部踢下线、一键轮换令牌。

### 双模式说明

| 模式 | 适用宿主 | 机制 |
| --- | --- | --- |
| `in-process` | `dsh --profile web` | 直连当前宿主 `webServer` |
| `managed-web` | `desktop` / `opentui` / `tui` | 自动拉起回环 `dsh --profile web` 子进程 |

### 安装

在对应 profile 下安装并重启宿主，随后在左侧「远程访问」面板获取网址与二维码，或在对话中运行 `/remote status`。

更多配置见 [配置文档](https://github.com/fan56/dsh-remote/blob/main/docs/configuration.zh.md)。
