# dsh-remote 配置参考

[English](configuration.md) | 中文

## 配置键

| 键名 | 默认值 | 类型 / 生效方式 | 说明 |
| --- | --- | --- | --- |
| `enabled` | `true` | volatile（即刻生效） | 是否开启局域网 HTTP/WS 监听。 |
| `host` | `"auto"` | volatile（即刻生效） | `auto`（自动优选私有局域网 IPv4）、`0.0.0.0`、网卡名（如 `en0`）或具体 IP。 |
| `port` | `3890` | volatile（即刻生效） | 监听端口 `0–65535`（`0` 由系统分配空闲端口）。 |
| `cookieMaxAgeDays` | `30` | volatile（即刻生效） | 会话 Cookie 有效期（天，`1–365`）。 |
| `qrTicketTtlMs` | `120000` | volatile（即刻生效） | 一次性二维码有效期（ms，`15000–600000`）。 |
| `printStartupQr` | `true` | volatile（即刻生效） | 启动时在日志输出登录链接和终端二维码。 |
| `navbarEntry` | `"auto"` | volatile（即刻生效） | 侧栏入口：`auto` / `show` / `hide`。 |
| `tlsMode` | `"off"` | volatile（即刻生效） | HTTPS 模式：`off` / `self-signed`（本地 CA + 动态 SAN 证书） / `custom`（自带 PEM 证书与私钥）。 |
| `tlsCert` | `""` | identity（保存后重启） | `custom` 模式下的 PEM 证书链路径。 |
| `tlsKey` | `""` | identity（保存后重启） | `custom` 模式下的无口令 PEM 私钥路径。 |
| `upstreamMode` | `"auto"` | identity（保存后重启） | `auto` / `in-process` / `managed-web`。 |
| `upstreamProfile` | `"web"` | identity（保存后重启） | `managed-web` 传给 `dsh --profile` 的名称。 |
| `dshBin` | `"dsh"` | identity（保存后重启） | `managed-web` 启动子进程的命令或路径。 |

## 环境变量覆盖

当 `config:` 未显式设置对应键时读取：

- `DSH_REMOTE_ENABLED`（`on`/`off`/`true`/`false`/`1`/`0`）
- `DSH_REMOTE_HOST`
- `DSH_REMOTE_PORT`
- `DSH_REMOTE_TLS_MODE`（`off`/`self-signed`/`custom`）
- `DSH_REMOTE_TLS_CERT`
- `DSH_REMOTE_TLS_KEY`
- `DSH_REMOTE_UPSTREAM_MODE`
- `DSH_REMOTE_UPSTREAM_PROFILE`
- `DSH_REMOTE_BIN`
- `DSH_REMOTE_UPSTREAM_CHILD=1`（内部递归保护标记，子进程自动设置）

## `/remote` 命令

- `/remote status` — 查看运行状态、模式、网址、TLS 状态和在线设备数
- `/remote on` / `/remote off` — 启动或停止局域网监听
- `/remote rotate` — 轮换访问令牌并断开所有已登录设备
- `/remote kick [id|all]` — 断开指定或全部设备
- `/remote qr` — 输出当前登录链接与终端二维码

## 持久化与证书文件

- `$DSH_HOME/dsh-remote-state.json`（权限 `0600`，原子写入）：保存 `cookieSecret` 与 `accessToken`，不包含任何上游 `launchToken`。
- `$DSH_HOME/dsh-remote-tls/`：启用 `self-signed` 后创建，保存持久化本地 Root CA（`ca-cert.pem`、`ca-key.pem`）以及按局域网 IP 动态签发的服务器证书与私钥（私钥权限 `0600`）。

## 卸载

```bash
dsh plugin --profile <profile> remove @aiwayds/dsh-remote
```

Desktop App 请在 **插件** 页面卸载 `@aiwayds/dsh-remote`。卸载不会删除以下本地运行文件：

1. `$DSH_HOME/dsh-remote-state.json`（Cookie 签名密钥与访问令牌）
2. `$DSH_HOME/dsh-remote-tls/`（`self-signed` 生成的本地 Root CA 与服务器证书）

如不再需要可手动删除，并在已信任该 CA 的客户端设备上移除对应根证书。
