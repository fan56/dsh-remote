### Found it useful? [Give it a Star on GitHub](https://github.com/fan56/dsh-remote/stargazers) · Follow the author on [Xiaohongshu](https://xhslink.cn/o/Qf1iWPJZiM)

![dsh-remote feature preview](preview.svg)

Expose the authentic official DeepSeek Harness `web` UI over your local network with HTTPS, token, and QR sign-in for Chrome and modern browsers.

## Highlights

- **Authentic official web UI.** Transparent HTTP/1.1, SSE (`/client-hmr`), and WebSocket (`/api/remote.mux`) reverse proxy to the real DSH frontend and plugins.
- **Automatic dual-mode upstream.** Uses `in-process` inside `dsh --profile web`, and spawns a guarded loopback `dsh --profile web` child inside `desktop` / `opentui` / `tui`.
- **Token and QR sign-in.** 256-bit access token, 120s single-use QR tickets, and HMAC-signed `HttpOnly; SameSite=Lax` cookies (`Secure` when HTTPS is active).
- **Native LAN HTTPS.** Supports `off`, `self-signed` (local Root CA + dynamic IP SAN certs with `/_remote_auth/ca.crt` download), and `custom` (PEM cert/key pair).
- **Device control.** Live toggle, NIC/port selection, QR generation, instant device kick, and token rotation from the **Remote** panel or `/remote`.
- **Tailscale MagicDNS access.** Optional Tailscale mode advertises this machine's MagicDNS hostname (`https://machine1.tailabcd.ts.net:<port>/`) so phones in the tailnet or on cellular data can scan and connect.

## Dual Mode

| Mode | Hosts | Mechanism |
| --- | --- | --- |
| `in-process` | `dsh --profile web` | Attaches to the current `webServer` |
| `managed-web` | `desktop` / `opentui` / `tui` | Spawns a guarded loopback `dsh --profile web` child |

## Install

Requires dsh >= 0.3.0-rc.1 and Node.js >= 24.22.3.

```bash
dsh plugin --profile web add @aiwayds/dsh-remote
```

For Desktop App, install `@aiwayds/dsh-remote` from the **Plugins** page. Restart the host after installing.

## Turn it on

| Scenario | What to do |
| --- | --- |
| Scan from phone | Open the **Remote** panel (or `/remote qr`) and scan with Chrome |
| Scan over Tailscale | Turn on `tailscale` in the **Remote** panel and scan the QR code from a phone in the tailnet |
| Open from laptop | Copy the token login URL from **Remote** or run `/remote status` |
| Enable LAN HTTPS | Set `tlsMode` to `self-signed` and trust `/_remote_auth/ca.crt` once |
| Kick or rotate | Use the **Remote** panel or `/remote kick [id\|all]`, `/remote rotate` |

Full configuration reference and uninstall steps: [configuration docs](https://github.com/fan56/dsh-remote/blob/main/docs/configuration.md).
