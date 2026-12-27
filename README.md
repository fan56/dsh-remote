<div align="center">
  <img src="icon.svg" width="72" height="72" alt="dsh-remote icon">

  # dsh-remote

  **Expose the authentic official [dsh](https://github.com/deepseek-ai/deepseek-harness) `web` UI over your local network with HTTPS, token, and QR sign-in.**

  [![npm version](https://img.shields.io/npm/v/@aiwayds/dsh-remote.svg?label=npm)](https://www.npmjs.com/package/@aiwayds/dsh-remote)
  [![CI](https://github.com/fan56/dsh-remote/actions/workflows/ci.yml/badge.svg)](https://github.com/fan56/dsh-remote/actions/workflows/ci.yml)
  [![requires dsh](https://img.shields.io/badge/dsh-%3E%3D0.3.0--rc.1-2A7BFF.svg)](https://github.com/deepseek-ai/deepseek-harness)

  [English](README.md) | [简体中文](README.zh.md)
</div>

<div align="center">
  <h3>Found it useful? <a href="https://github.com/fan56/dsh-remote/stargazers">Give it a Star on GitHub</a><br>Follow the author on <a href="https://xhslink.cn/o/Qf1iWPJZiM">Xiaohongshu</a></h3>
</div>

## Highlights

- **Authentic official web UI.** Reverse-proxies the real DSH `web` frontend, plugins, SSE (`/client-hmr`), and WebSocket (`/api/remote.mux`) traffic verbatim — zero reimplemented chat UI.
- **Automatic dual-mode upstream.** Uses `in-process` inside `dsh --profile web` (zero extra process), and automatically spawns a guarded loopback `dsh --profile web` child inside `desktop`, `opentui`, and `tui`.
- **Token and QR sign-in.** 256-bit access token, 120s single-use QR tickets (URL fragment redeemed via POST), and HMAC-signed `HttpOnly; SameSite=Lax` cookies (`Secure` when HTTPS is on).
- **Native LAN HTTPS.** `off` (default), `self-signed` (local Root CA + dynamic IP SAN certificates with `/_remote_auth/ca.crt` download), or `custom` (your own PEM cert/key, fail-closed).
- **Device control.** Native **Remote** settings panel and `/remote` slash command to inspect online devices, kick any device immediately (drops active HTTP/SSE/WS sockets), and rotate tokens.
- **Tailscale MagicDNS access.** Optional Tailscale mode advertises this machine's MagicDNS hostname (`https://machine1.tailabcd.ts.net:<port>/`) so phones in the tailnet or on cellular data can scan and connect.

## Install

Requires **dsh >= 0.3.0-rc.1** and **Node.js >= 24.22.3**.

**Web / OpenTUI / TUI**

```bash
dsh plugin --profile web add @aiwayds/dsh-remote
```

**Desktop App**

DSH reserves the `desktop` profile for the Electron app: open the **Plugins** page in DeepSeek Harness Desktop and install `@aiwayds/dsh-remote` (or add it under `~/.dsh/profiles/desktop` and append `"@aiwayds/dsh-remote"` to `dsh.profile.bundles`).

Restart the host profile after installing.

## Turn it on

| Scenario | What to do |
| --- | --- |
| Scan from phone | Open the **Remote** panel (or run `/remote qr`) and scan the one-time QR code with Chrome |
| Scan over Tailscale | Turn on `tailscale` in the **Remote** panel (or set `DSH_REMOTE_TAILSCALE=1`), then scan the QR code with a phone in the tailnet |
| Open from another laptop | Copy the token login URL from the **Remote** panel or run `/remote status` |
| Enable LAN HTTPS | Set `tlsMode` to `self-signed` in the **Remote** panel, download `/_remote_auth/ca.crt`, and trust it once on client devices |
| Manage devices & tokens | Use the **Remote** panel or `/remote kick [id\|all]`, `/remote rotate`, `/remote off`, `/remote on` |

## Tailscale MagicDNS

Turn on `tailscale` in the **Remote** panel to serve the QR code and login link over your tailnet's MagicDNS hostname, with automatic detection and a manual `tailscaleHost` fallback. See the [configuration reference](docs/configuration.md) for exposure, troubleshooting, and certificate details.

## More details

- **Config keys, env overrides, slash commands, state/TLS files, and uninstall** — [English](docs/configuration.md) · [简体中文](docs/configuration.zh.md)
- **Release history** — [CHANGELOG.md](CHANGELOG.md)
- **Network safety** — Avoid exposing plain HTTP on untrusted public Wi-Fi; prefer `tlsMode: self-signed` / `custom` or Tailscale.
- **Session locking (`managed-web`)** — The loopback child shares `~/.dsh` session storage with the parent Desktop/TUI host. Avoid sending messages to the same session from both windows at the same time.

<div align="center">
  <h3>Found it useful? <a href="https://github.com/fan56/dsh-remote/stargazers">Give it a Star on GitHub</a><br>Follow the author on <a href="https://xhslink.cn/o/Qf1iWPJZiM">Xiaohongshu</a></h3>
</div>

---

Licensed under the [Apache 2.0-NC License](./LICENSE) (identifier: LicenseRef-Apache-2.0-NC; NC = No Claude, not Non-Commercial). Source-available, not OSI-approved open source. The license text comes from [try-works/apachenc](https://github.com/try-works/apachenc) with its optional automated-agent notice removed. Copyright 2026 fan56.
