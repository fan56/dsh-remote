# Changelog

All notable changes to dsh-remote are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.3.0] - 2026-12-27

### Added
- **Tailscale MagicDNS mode.**
  - Two config keys: `tailscale` (boolean, default `false`, env `DSH_REMOTE_TAILSCALE`) and `tailscaleHost` (string, default `""`, env `DSH_REMOTE_TAILSCALE_HOST`). Changing either restarts the listener and disconnects signed-in devices.
  - Auto-detection via local `tailscale status --json --peers=false` at startup/restart (2s total budget, platform CLI lookup order, last-known-good fallback), plus verification of manually entered hostnames against the detected name or system resolution to Tailscale/local addresses.
  - Every start or restart re-detects Tailscale status; the in-process result is only used for panel display and as a last-known-good fallback when detection fails.
  - New `/remote status` fields: `tailscale`, `tailscaleMode`, `tailscalePlan`, `advertisedReachable`, `unreachableReason`, `ipv6Uncovered`, `lanOrigin`.
  - **Remote** panel controls and notices: Tailscale toggle, manual `tailscaleHost` input, unreachable address notice, and LAN/tailnet/local-VPN exposure warning.

### Changed
- In Tailscale mode, `/remote status` reports an unreachable advertised address with its reason and lists other available addresses, and `/remote qr` returns an error pointing at available addresses (or suggesting `/remote restart`) when the advertised address is unreachable.

## [0.2.0] - 2026-12-27

### Added
- **Adapt to DSH `0.4.0-rc.1` Plugin Detail `设置` tab (`plugins.bundle.config`):**
  - Register `plugins.bundle.config` under `@aiwayds/dsh-remote` sharing `RowPage` with `formSource` bound (no `standalone: true`), keeping `plugins.row.config` and the 3-effect contract intact.
  - Existing `navbarEntry` (`auto` / `show` / `hide`) continues to toggle the left-sidebar entry reactively.

### Changed
- Switch license from Apache-2.0 to Apache 2.0-NC (source-available, No Claude exclusion; see LICENSE).
- Bump CI/Release/Canary pinned DSH closure from `0.3.0-rc.4` to `0.4.0-rc.1`.

## [0.1.0] - 2026-12-25

### Added
- **Authentic official Web UI reverse proxy.** Exposes the real DeepSeek Harness `web` profile UI over your local network, forwarding HTTP/1.1, SSE (`/client-hmr`), WebSocket (`/api/remote.mux`), static assets, uploads, and plugin pages without reimplementing the frontend.
- **Automatic dual-mode upstream.**
  - `in-process` (inside `dsh --profile web`): attaches directly to the live `webServer` via an official `AuthenticationProvider` verified by an ephemeral in-memory HMAC header (`x-dsh-remote-proxy-auth`).
  - `managed-web` (inside `desktop` / `opentui` / `tui`): spawns a loopback `dsh --profile <upstreamProfile> --no-open --host 127.0.0.1 --port 0` child guarded by `DSH_REMOTE_UPSTREAM_CHILD=1`, resolves `dsh` cleanly even under minimal macOS GUI `PATH`, and caches one isolated upstream cookie jar per LAN device in memory.
- **Token and QR sign-in with device management.**
  - 256-bit random access token (`/?remote_token=...` or `/_remote_auth/login`).
  - Single-use 120s QR login tickets delivered via URL fragment (`/_remote_auth/qr#<ticket>`) and redeemed over POST `/_remote_auth/redeem`.
  - HMAC-signed `HttpOnly; SameSite=Lax; Path=/` session cookie (`dsh_remote_session`, automatically marked `; Secure` on HTTPS), outer CSRF/Origin fence, header sanitization, and loopback `Location` rewriting.
  - Connected device ledger with instant kick (immediately destroys active HTTP/SSE/WS sockets) and token rotation.
  - Atomic `0600` persistence for `cookieSecret` and `accessToken` at `$DSH_HOME/dsh-remote-state.json`.
- **Native LAN HTTPS (`tlsMode`).**
  - `off` (default): plain HTTP for trusted local networks.
  - `self-signed`: uses `openssl` to maintain a persistent local Root CA (`$DSH_HOME/dsh-remote-tls/ca-{cert,key}.pem`), dynamically signs SAN server certificates covering active LAN IPs + `127.0.0.1` + `::1` + `localhost` (auto re-signs when IPs change), and serves `/_remote_auth/ca.crt` for one-time client trust.
  - `custom`: validates user-supplied PEM certificate chain (`tlsCert`) and unencrypted private key (`tlsKey`) fail-closed via `tls.createSecureContext`.
- **Native DSH settings panel and `/remote` command.** Shared `RowPage` mounted in both Plugins row config and the standalone sidebar panel (light/dark tokens, inline SVG QR, HTTPS/CA download, device kick, token rotate, live volatile settings, and restart-aware identity settings), plus `/remote [status|on|off|rotate|kick [id|all]|qr]`.
- **Verification suite.** 26 unit tests covering auth, client, config, network, panel RPC, proxy, TLS, and upstream; `scripts/smoke-boot.mjs` real-host boot smoke; and `scripts/smoke-remote.mjs` end-to-end HTTP + HTTPS proxy smoke against a live `dsh --profile web` host.
