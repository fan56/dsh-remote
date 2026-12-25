### [GitHub Repository](https://github.com/fan56/dsh-remote)

Expose the **authentic official DeepSeek Harness `web` UI** over your local network with token and QR sign-in for Chrome and modern browsers.

### Highlights

- Transparent HTTP/1.1, SSE (`/client-hmr`), and WebSocket (`/api/remote.mux`) reverse proxy to the real DSH Web UI.
- Automatic dual-mode upstream: `in-process` inside `dsh --profile web`, `managed-web` loopback child inside `desktop` / `opentui` / `tui`.
- 256-bit random token login, 120s single-use QR tickets, and HMAC-signed `HttpOnly; SameSite=Lax` cookies (`Secure` when HTTPS is active).
- Native LAN HTTPS modes: `off`, `self-signed` (local Root CA + dynamic IP SAN certs with `/_remote_auth/ca.crt` download), and `custom` (PEM cert/key pair).
- Settings panel for live toggle, NIC/port selection, QR code generation, device kick, and token rotation.

### Dual Mode

| Mode | Hosts | Mechanism |
| --- | --- | --- |
| `in-process` | `dsh --profile web` | Attaches to the current `webServer` |
| `managed-web` | `desktop` / `opentui` / `tui` | Spawns a guarded loopback `dsh --profile web` child |

### Install

Install into your target profile, restart the host, then open **Remote** in the sidebar or run `/remote status`.

Full configuration reference: [configuration docs](https://github.com/fan56/dsh-remote/blob/main/docs/configuration.md).
