# dsh-remote 配置参考

[English](configuration.md) | 中文

## 配置键

| 键名 | 默认值 | 类型 / 生效方式 | 说明 |
| --- | --- | --- | --- |
| `enabled` | `true` | volatile（即刻生效） | 是否开启局域网 HTTP/WS 监听。 |
| `host` | `"auto"` | volatile（即刻生效） | `auto`（自动优选私有局域网 IPv4）、`0.0.0.0`、网卡名（如 `en0`）或具体 IP。开启 `tailscale` 后不生效（该模式下始终监听本机所有 IPv4 地址）。 |
| `port` | `3890` | volatile（即刻生效） | 监听端口 `0–65535`（`0` 由系统分配空闲端口）。 |
| `tailscale` | `false` | volatile（即刻生效） | 是否启用 Tailscale MagicDNS 模式（监听 `0.0.0.0`，对外使用 MagicDNS 域名）。修改后重启监听并断开已登录设备。 |
| `tailscaleHost` | `""` | volatile（即刻生效） | 手填的对外域名（只接受裸主机名），空串表示自动检测。修改后重启监听并断开已登录设备。 |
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
- `DSH_REMOTE_TAILSCALE`
- `DSH_REMOTE_TAILSCALE_HOST`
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

## Tailscale MagicDNS 模式

开启 `tailscale` 后，二维码和登录链接改用本机的 Tailscale MagicDNS 域名（例如 `https://machine1.tailabcd.ts.net:3890/`），手机在 tailnet 里扫码直达，在外面用流量也能连。

### 前提与行为变化

- 服务监听本机所有 IPv4 地址（`0.0.0.0`），局域网和 tailnet 里的设备都能连接；退回局域网地址时同样如此。本版本不监听 IPv6。
- 二维码、登录链接、CA 下载链接改用 MagicDNS 域名。面板里另列一行局域网地址，「其他可用地址」里也有局域网 IP。
- 现有的 `host` 配置项在这个模式下始终不生效（包括退回局域网地址时），面板里置灰。
- 修改 `tailscale` 或 `tailscaleHost` 会重启监听并断开已登录设备，和 `host`、`port` 一样。
- 模式关闭时，插件行为和 0.2.0 完全一致。

### 暴露面与防火墙

这个端口可以被局域网、tailnet，以及本机其他 VPN 的 IPv4 网卡访问。如果本机有公网 IPv4 地址，这个端口在公网上也能访问。tailnet 里不只有自己的设备，还有被共享出来的节点和同组织的成员。Tailscale 的访问控制列表只管 tailnet 流量，其余访问靠路由器或主机防火墙。

### 自动检测

- 每次启动和重启时都做一次，不轮询。调用本机的 `tailscale status --json --peers=false`。检测加手填域名的核验总等待不超过 2 秒，超时就退回局域网地址。
- 命令行查找顺序：
  - macOS：`/Applications/Tailscale.app/Contents/MacOS/Tailscale`、`/opt/homebrew/bin/tailscale`、`/usr/local/bin/tailscale`，最后才查 `PATH`。
  - Linux：`/usr/bin/tailscale`、`/usr/local/bin/tailscale`、`/usr/sbin/tailscale`，最后查 `PATH`。
  - Windows：`%ProgramFiles%\Tailscale\tailscale.exe`、`%ProgramFiles(x86)%\Tailscale\tailscale.exe`，最后查 `PATH`。
- 采用条件：Tailscale 在运行、MagicDNS 已开启（以 Tailscale 返回的 `MagicDNSEnabled` 为准，该字段缺失时才看是否返回了 MagicDNS 后缀）、返回的域名合法且后缀匹配。
- 检测结果保存在进程内，只用于面板展示，以及在本次检测失败时沿用上一次成功的结果；每次启动或重启都会重新检测。
- 检测失败但本进程之前成功过，且那时的 Tailscale IPv4 还在网卡上，就继续用之前的名字，面板标「用的是上次的检测结果」。
- 运行中机器名变了不会自动重启，面板提示下次重启后生效。

### 手填域名

- 只接受裸主机名，不带 `https://`、端口、路径、空格。
- 用之前先核验：等于检测到的名字就直接用；否则用系统解析器解析，结果必须是 Tailscale 的 IPv4 或 IPv6，或者本机任一网卡地址。核验不过就不用它，退回检测到的名字并给警告；连检测名也没有就退回局域网地址。这是有意的保守设计。
- 手填和检测到的不一致时，面板显示「检测到 X，实际使用 Y」。

### 故障排查

每次退回局域网地址都会带上以下原因代码之一：

| 原因 | 含义 | 处理办法 |
| --- | --- | --- |
| `cli-not-found` | 没找到 Tailscale 命令行。 | 安装 Tailscale 或手填 `tailscaleHost`。 |
| `cli-unsupported` | Tailscale 版本过旧或不识别 `--peers` 参数，或输出无法解析。 | 升级 Tailscale 或手填 `tailscaleHost`。 |
| `permission-denied` | 没权限执行命令行。 | Linux 可执行 `sudo tailscale set --operator=$USER`。 |
| `timeout` | 检测超时。 | 运行 `/remote restart` 重试。 |
| `not-running` | Tailscale 未运行或未登录。 | 到客户端登录。 |
| `magicdns-off` | tailnet 没开 MagicDNS。 | 管理员到 DNS 设置里开启。 |
| `dnsname-missing` | 返回的域名缺失。 | 手动设置 `tailscaleHost`。 |
| `dnsname-invalid` | 返回的域名非法。 | 手动设置 `tailscaleHost`。 |
| `suffix-mismatch` | 返回的域名后缀与 tailnet 不匹配。 | 手动设置 `tailscaleHost`。 |
| `no-ipv4` | 没拿到 Tailscale IPv4。 | 运行 `/remote restart` 并检查 Tailscale 连接状态。 |
| `address-gone` | Tailscale IPv4 不在本机网卡上，Tailscale 可能已停止。 | 启动 Tailscale 后运行 `/remote restart`。 |
| `bind-mismatch` | 地址没有被监听覆盖。 | 运行 `/remote restart`。 |

### 运行中地址不可达

运行中地址不可达时（例如 Tailscale 被关掉）：

- `/remote status` 把该地址标成不可达并写原因，下一行列出可用的其他地址。
- `/remote qr` 返回错误，提示可用地址；没有可用地址时提示运行 `/remote restart` 重新检测。
- 面板里生成一次性二维码会失败并显示错误，面板显示不可达提示。
- 不会自动重启，不会自动把地址切回局域网。

运行中地址不可达时，原因代码为以下之一（这些是运行期不可达的原因，与前面退回局域网地址的原因分开）：

| 原因 | 含义 |
| --- | --- |
| `not-running` | 服务未运行。 |
| `ipv6-uncovered` | 对外地址只有 IPv6 而服务只监听 IPv4。 |
| `address-gone` | 本机网卡上已没有 Tailscale 地址，Tailscale 可能已停止。 |
| `bind-mismatch` | 地址没有被当前监听覆盖。 |

### 证书与手机根证书

- `tlsMode` 为 `self-signed` 时，自签证书的 SAN 里会加上 MagicDNS 域名、Tailscale IPv4、局域网 IPv4。地址集合变了会自动用同一个 CA 重签，手机不用重装根证书。
- 手机第一次要安装插件的根证书。以下步骤**尚未在真机验证**。
  - iOS：用 Safari 打开 `https://<域名>:<端口>/_remote_auth/ca.crt` 下载；设置 → 通用 → VPN 与设备管理 → 安装描述文件；再到设置 → 通用 → 关于本机 → 证书信任设置，对插件的根证书打开完全信任。
  - Android：用 Chrome 下载同一个地址；设置 → 安全 → 加密与凭据 → 安装证书 → CA 证书，选下载的文件。各厂商菜单路径不同。
- `tlsMode` 为 `off` 且模式开启时是明文 HTTP，登录令牌不加密；服务端状态里的 `warning`、`/remote status` 的输出和启动日志都会带一句明文警告，面板两个页签也都显示。
- 本功能不做 `tailscale cert` 和 `tailscale serve` 的自动化。想要手机免装根证书的用户可以自己运行 `tailscale cert` 拿到证书，再用现有的 `tlsMode: custom` 加 `tlsCert`、`tlsKey` 指过去；注意这要求 tailnet 开启 HTTPS Certificates、证书 90 天要手动续、机器名会进入公开的证书透明账本。

### 已测试范围与隐私

- 只在 macOS 的 App Store 版 Tailscale 1.106.4 上测过。Linux 和 Windows 的命令行路径是按惯例写的，没有实测，不行就手填 `tailscaleHost`。
- 二维码、终端打印、面板状态里会出现 tailnet 域名和机器名，它们只在 tailnet 内能解析。别把截图外传。

### 不做的两件事

- 不自动化 `tailscale cert`（想要自己的证书请用 `tlsMode: custom`）。
- 不自动化 `tailscale serve`（端口由插件自己监听）。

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
