### 觉得有用？[去 GitHub 点个 Star](https://github.com/fan56/dsh-remote/stargazers) · 关注作者[小红书主页](https://xhslink.cn/o/Qf1iWPJZiM)

![dsh-remote 功能预览](preview.zh.svg)

通过局域网网址和二维码安全访问完整的官方 DeepSeek Harness `web` 界面，用 Chrome 即可远程操作。

## 亮点

- **完整官方 `web` 界面**：透明反向代理真实官方前端、SSE（`/client-hmr`）、WebSocket（`/api/remote.mux`）、文件上传与插件页面。
- **双模式自动适配**：`web` profile 使用 `in-process` 直连；`desktop` / `opentui` / `tui` 自动使用 `managed-web` 回环子进程。
- **令牌与扫码登录**：256 位随机访问令牌 + 120 秒一次性扫码票据 + `HttpOnly; SameSite=Lax` 签名会话 Cookie（HTTPS 下自动带 `Secure`）。
- **原生局域网 HTTPS**：支持 `off` / `self-signed`（本地 CA 动态签发 IP SAN 证书，提供 `/_remote_auth/ca.crt` 下载信任）/ `custom`（自有 PEM 证书与私钥）。
- **设备管理**：面板实时查看在线设备、单台/全部踢下线、一键轮换令牌。
- **Tailscale MagicDNS 访问**：可选的 Tailscale 模式会改用本机 MagicDNS 域名（`https://machine1.tailabcd.ts.net:<端口>/`）生成二维码和登录链接，手机在 tailnet 里或使用流量都能扫码直达。

## 双模式

| 模式 | 适用宿主 | 机制 |
| --- | --- | --- |
| `in-process` | `dsh --profile web` | 直连当前宿主 `webServer` |
| `managed-web` | `desktop` / `opentui` / `tui` | 自动拉起回环 `dsh --profile web` 子进程 |

## 安装

要求 dsh >= 0.3.0-rc.1 与 Node.js >= 24.22.3。

```bash
dsh plugin --profile web add @aiwayds/dsh-remote
```

Desktop App 请在 **插件** 页面安装 `@aiwayds/dsh-remote`。安装后重启宿主。

## 开启

| 场景 | 做什么 |
| --- | --- |
| 手机扫码 | 打开 **远程访问** 面板（或 `/remote qr`），用 Chrome 扫码登录 |
| 通过 Tailscale 扫码 | 在 **远程访问** 面板打开 `tailscale`，用 tailnet 里的手机扫码 |
| 电脑浏览器打开 | 在 **远程访问** 面板复制登录链接，或运行 `/remote status` |
| 开启局域网 HTTPS | 将 `tlsMode` 设为 `self-signed`，下载并信任 `/_remote_auth/ca.crt` |
| 踢下线与轮换 | 在面板操作，或使用 `/remote kick [id\|all]`、`/remote rotate` |

更多配置与卸载说明见 [配置文档](https://github.com/fan56/dsh-remote/blob/main/docs/configuration.zh.md)。
