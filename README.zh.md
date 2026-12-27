<div align="center">
  <img src="icon.svg" width="72" height="72" alt="dsh-remote icon">

  # dsh-remote

  **把原汁原味的官方 [dsh](https://github.com/deepseek-ai/deepseek-harness) `web` 界面暴露到局域网，支持 HTTPS、令牌与二维码登录。**

  [![npm version](https://img.shields.io/npm/v/@aiwayds/dsh-remote.svg?label=npm)](https://www.npmjs.com/package/@aiwayds/dsh-remote)
  [![CI](https://github.com/fan56/dsh-remote/actions/workflows/ci.yml/badge.svg)](https://github.com/fan56/dsh-remote/actions/workflows/ci.yml)
  [![requires dsh](https://img.shields.io/badge/dsh-%3E%3D0.3.0--rc.1-2A7BFF.svg)](https://github.com/deepseek-ai/deepseek-harness)

  [English](README.md) | [简体中文](README.zh.md)
</div>

<div align="center">
  <h3>觉得有用？<a href="https://github.com/fan56/dsh-remote/stargazers">去 GitHub 点个 Star</a><br>关注作者：<a href="https://xhslink.cn/o/Qf1iWPJZiM">小红书</a></h3>
</div>

## 亮点

- **完整官方 `web` 界面**：透明反向代理真实 DSH 前端、插件页面、SSE（`/client-hmr`）与 WebSocket（`/api/remote.mux`），无需维护第二套界面。
- **双模式自动适配**：在 `dsh --profile web` 内走 `in-process` 直连（零额外子进程）；在 `desktop` / `opentui` / `tui` 内自动拉起带防递归保护的回环 `dsh --profile web` 子进程。
- **令牌与扫码登录**：256 位随机访问令牌、120 秒一次性扫码票据（URL fragment 通过 POST 兑换），签发 `HttpOnly; SameSite=Lax` 的 HMAC 会话 Cookie（HTTPS 下自动附带 `Secure`）。
- **原生局域网 HTTPS**：支持 `off`（默认）、`self-signed`（本地 Root CA 动态签发 IP SAN 证书，提供 `/_remote_auth/ca.crt` 一次信任）与 `custom`（自有 PEM 证书与私钥，失败不回退 HTTP）。
- **设备管理**：内置 **远程访问** 设置面板与 `/remote` 斜杠命令，支持查看在线设备、实时踢下线（立即断开 HTTP/SSE/WS 连接）与一键轮换令牌。
- **Tailscale MagicDNS 访问**：可选的 Tailscale 模式会改用本机 MagicDNS 域名（`https://machine1.tailabcd.ts.net:<端口>/`）生成二维码和登录链接，手机在 tailnet 里或使用流量都能扫码直达。

## 安装

要求 **dsh >= 0.3.0-rc.1** 与 **Node.js >= 24.22.3**。

**Web / OpenTUI / TUI**

```bash
dsh plugin --profile web add @aiwayds/dsh-remote
```

**Desktop App**

DSH 将 `desktop` profile 留给 Electron 应用独占管理：在 DeepSeek Harness Desktop 的 **插件** 页面搜索或填入 `@aiwayds/dsh-remote` 安装（或在 `~/.dsh/profiles/desktop` 安装后将其加入 `dsh.profile.bundles`）。

安装后重启对应宿主。

## 开启

| 场景 | 做什么 |
| --- | --- |
| 手机扫码 | 打开 **远程访问** 面板（或运行 `/remote qr`），用 Chrome 扫码登录 |
| 通过 Tailscale 扫码 | 在 **远程访问** 面板打开 `tailscale`（或设置 `DSH_REMOTE_TAILSCALE=1`），用 tailnet 里的手机扫码 |
| 另一台电脑打开 | 在 **远程访问** 面板复制登录链接，或运行 `/remote status` |
| 开启局域网 HTTPS | 在面板将 `tlsMode` 设为 `self-signed`，下载 `/_remote_auth/ca.crt` 并在客户端系统信任一次 |
| 设备与开关管理 | 在面板操作，或使用 `/remote kick [id\|all]`、`/remote rotate`、`/remote off`、`/remote on` |

## Tailscale MagicDNS

在 **远程访问** 面板打开 `tailscale`，即可用 tailnet 的 MagicDNS 域名生成二维码和登录链接，支持自动检测，也可手填 `tailscaleHost`。暴露面、故障排查和证书说明见[配置参考](docs/configuration.zh.md)。

## 更多细节

- **配置键、环境变量、斜杠命令、状态/证书文件与卸载** — [简体中文](docs/configuration.zh.md) · [English](docs/configuration.md)
- **更新日志** — [CHANGELOG.md](CHANGELOG.md)
- **网络安全** — 请勿在公共 Wi-Fi 暴露明文 HTTP；建议开启 `tlsMode: self-signed` / `custom` 或配合 Tailscale 使用。
- **会话锁说明（`managed-web`）** — 回环子进程与当前 Desktop/TUI 共享 `~/.dsh` 会话存储，请避免在两端同时向同一会话发送消息。

<div align="center">
  <h3>觉得有用？<a href="https://github.com/fan56/dsh-remote/stargazers">去 GitHub 点个 Star</a><br>关注作者：<a href="https://xhslink.cn/o/Qf1iWPJZiM">小红书</a></h3>
</div>

---

本项目基于 [Apache 2.0-NC 许可证](./LICENSE) 发布（标识：LicenseRef-Apache-2.0-NC；NC 指 No Claude，不是 Non-Commercial）。该许可证为 source-available 许可，不是 OSI 认可的开源许可证。许可证文本取自 [try-works/apachenc](https://github.com/try-works/apachenc)，仅删去了其中可选的自动化代理提示段。Copyright 2026 fan56。
