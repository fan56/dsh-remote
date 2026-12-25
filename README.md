# @aiwayds/dsh-remote

English | [中文](README.zh.md)

Expose the **authentic official DeepSeek Harness `web` profile UI** over your local network via an authenticating HTTP/1.1 + SSE + WebSocket reverse proxy, with token and QR sign-in designed for Chrome and other modern browsers.

## Features

- **Authentic Official Web UI**: Proxies the real DSH `web` frontend, `/plugins/*`, `/api/*`, SSE (`/client-hmr`), and WebSocket (`/api/remote.mux`) traffic verbatim — zero reimplemented chat UI.
- **Automatic Dual-Mode Upstream**:
  - **`in-process`** (inside `dsh --profile web`): attaches to the live `webServer` using an official `AuthenticationProvider` verified by an ephemeral in-memory HMAC header (`x-dsh-remote-proxy-auth`).
  - **`managed-web`** (inside `desktop`, `opentui`, `tui`): spawns a loopback `dsh --profile web --no-open --host 127.0.0.1 --port 0` child guarded by `DSH_REMOTE_UPSTREAM_CHILD=1`, caching one real upstream cookie jar per LAN device in memory.
- **LAN Auth & Device Control**:
  - 256-bit random access token (`/?remote_token=...` or pasted into `/_remote_auth/login`).
  - Single-use 120s QR login tickets (`/_remote_auth/qr#<ticket>` exchanged via POST `/_remote_auth/redeem`).
  - HMAC-signed `HttpOnly; SameSite=Lax; Path=/` cookie (`dsh_remote_session`).
  - Outer CSRF/Origin fence, upstream `Set-Cookie` stripping, client `Cookie` stripping, loopback `Location` rewriting.
  - Connected device list with instant kick (destroys active HTTP/SSE/WS sockets immediately) and token rotation.

## Install

```bash
# For web / opentui / tui profiles
dsh plugin --profile web add /Users/qingguee/repo/dsh-remote
```

**Desktop App** (DSH CLI reserves the `desktop` profile for Electron):
- Install `/Users/qingguee/repo/dsh-remote` from the Desktop App's **Plugins** page, or
- Run `pnpm add file:/Users/qingguee/repo/dsh-remote` inside `~/.dsh/profiles/desktop` and append `"@aiwayds/dsh-remote"` to `dsh.profile.bundles` in `package.json`.

Restart the host profile after installation. Open the **Remote** panel or run `/remote status` to view the access URL and QR code.

## Security & HTTPS

- Supports three LAN TLS modes (`tlsMode`):
  - **`off` (default)**: plain HTTP for trusted home/office LANs.
  - **`self-signed`**: uses `openssl` to maintain a persistent local Root CA under `$DSH_HOME/dsh-remote-tls/` and dynamically sign SAN server certificates covering your active LAN IPs (auto-resigned when IPs change). Serve `/_remote_auth/ca.crt` to install & trust once on client devices for a permanent padlock, secure-context APIs, and `wss://`, with `Secure` cookies enabled automatically.
  - **`custom`**: load your own PEM certificate chain (`tlsCert`) and unencrypted key (`tlsKey`). Fails closed on mismatch — never falls back to HTTP.
- Avoid exposing plain HTTP on untrusted public Wi-Fi; prefer HTTPS (`self-signed` / `custom`) or Tailscale.
- In `managed-web` mode, the loopback child shares session storage with the parent Desktop/TUI host. DSH enforces a single active writer per session — avoid sending messages to the same session from both windows at the same time.
- Full config schema, env overrides, and slash commands are documented in [docs/configuration.md](docs/configuration.md).
