# dsh-remote Configuration Reference

English | [中文](configuration.zh.md)

## Config Keys

| Key | Default | Mode | Description |
| --- | --- | --- | --- |
| `enabled` | `true` | volatile (live) | Enable or disable the LAN HTTP/WS listener. |
| `host` | `"auto"` | volatile (live) | `auto` (preferred private LAN IPv4), `0.0.0.0`, interface name (`en0`), or IP literal. |
| `port` | `3890` | volatile (live) | Listen port `0–65535` (`0` requests an OS-assigned port). |
| `cookieMaxAgeDays` | `30` | volatile (live) | Signed session cookie lifetime in days (`1–365`). |
| `qrTicketTtlMs` | `120000` | volatile (live) | Single-use QR ticket TTL in ms (`15000–600000`). |
| `printStartupQr` | `true` | volatile (live) | Print login URL and Unicode QR code at startup. |
| `navbarEntry` | `"auto"` | volatile (live) | Sidebar shortcut visibility: `auto` / `show` / `hide`. |
| `tlsMode` | `"off"` | volatile (live) | HTTPS mode: `off` / `self-signed` (local Root CA + dynamic IP SAN cert) / `custom` (PEM pair). |
| `tlsCert` | `""` | identity (restart) | PEM certificate chain path for `custom` mode. |
| `tlsKey` | `""` | identity (restart) | Unencrypted PEM private key path for `custom` mode. |
| `upstreamMode` | `"auto"` | identity (restart) | `auto` / `in-process` / `managed-web`. |
| `upstreamProfile` | `"web"` | identity (restart) | Profile name passed to `dsh --profile` in `managed-web`. |
| `dshBin` | `"dsh"` | identity (restart) | Command or path used to spawn the child in `managed-web`. |

## Environment Overrides

Used when the corresponding config key is omitted:

- `DSH_REMOTE_ENABLED` (`on`/`off`/`true`/`false`/`1`/`0`)
- `DSH_REMOTE_HOST`
- `DSH_REMOTE_PORT`
- `DSH_REMOTE_TLS_MODE` (`off`/`self-signed`/`custom`)
- `DSH_REMOTE_TLS_CERT`
- `DSH_REMOTE_TLS_KEY`
- `DSH_REMOTE_UPSTREAM_MODE`
- `DSH_REMOTE_UPSTREAM_PROFILE`
- `DSH_REMOTE_BIN`
- `DSH_REMOTE_UPSTREAM_CHILD=1` (internal recursion guard set on spawned children)

## `/remote` Slash Command

- `/remote status` — print state, mode, URL, and connected device count
- `/remote on` / `/remote off` — start or stop the LAN listener
- `/remote rotate` — rotate the access token and kick all devices
- `/remote kick [id|all]` — disconnect one or all devices
- `/remote qr` — display the login URL and Unicode QR code

## State File

`cookieSecret` and `accessToken` are persisted atomically with mode `0600` at `$DSH_HOME/dsh-remote-state.json`. Upstream `launchToken` values are never persisted.
