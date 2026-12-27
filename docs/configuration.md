# dsh-remote Configuration Reference

English | [中文](configuration.zh.md)

## Config Keys

| Key | Default | Mode | Description |
| --- | --- | --- | --- |
| `enabled` | `true` | volatile (live) | Enable or disable the LAN HTTP/WS listener. |
| `host` | `"auto"` | volatile (live) | `auto` (preferred private LAN IPv4), `0.0.0.0`, interface name (`en0`), or IP literal. Ignored when `tailscale` is on (the listener always binds all local IPv4 addresses in that mode). |
| `port` | `3890` | volatile (live) | Listen port `0–65535` (`0` requests an OS-assigned port). |
| `tailscale` | `false` | volatile (live) | Enable Tailscale MagicDNS mode (listen on `0.0.0.0`, advertise the MagicDNS hostname). Changing it restarts the listener and disconnects signed-in devices. |
| `tailscaleHost` | `""` | volatile (live) | Manually configured external hostname (bare hostname only). Empty means auto-detect. Changing it restarts the listener and disconnects signed-in devices. |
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
- `DSH_REMOTE_TAILSCALE`
- `DSH_REMOTE_TAILSCALE_HOST`
- `DSH_REMOTE_TLS_MODE` (`off`/`self-signed`/`custom`)
- `DSH_REMOTE_TLS_CERT`
- `DSH_REMOTE_TLS_KEY`
- `DSH_REMOTE_UPSTREAM_MODE`
- `DSH_REMOTE_UPSTREAM_PROFILE`
- `DSH_REMOTE_BIN`
- `DSH_REMOTE_UPSTREAM_CHILD=1` (internal recursion guard set on spawned children)

## `/remote` Slash Command

- `/remote status` — print state, mode, URL, TLS status, and connected device count
- `/remote on` / `/remote off` — start or stop the LAN listener
- `/remote rotate` — rotate the access token and kick all devices
- `/remote kick [id|all]` — disconnect one or all devices
- `/remote qr` — display the login URL and Unicode QR code

## Tailscale MagicDNS Mode

When `tailscale` is on, the QR code and login link use the machine's Tailscale MagicDNS hostname (for example `https://machine1.tailabcd.ts.net:3890/`), so a phone in the tailnet can scan and connect directly, including over cellular data.

### Prerequisites and behavior changes

- The listener binds all local IPv4 addresses (`0.0.0.0`), so both LAN and tailnet devices can connect. This binding applies whether or not the mode falls back to the LAN address. This version does not listen on IPv6.
- The QR code, login URL, and CA download URL use the MagicDNS hostname. The panel also lists a separate LAN address row, and **Other available addresses** includes the LAN IP.
- The `host` config key has no effect in this mode (including when falling back to the LAN address) and is greyed out in the panel.
- Changing `tailscale` or `tailscaleHost` restarts the listener and disconnects signed-in devices, same as `host` and `port`.
- With the mode off, the plugin behaves exactly as in 0.2.0.

### Exposure and firewall

The port is reachable from the LAN, from the tailnet, and from the IPv4 NICs of any other local VPN. If this machine has a public IPv4 address, the port is also reachable from the public internet. The tailnet includes not only your own devices but also shared nodes and coworkers in the same organization. Tailscale access control lists govern tailnet traffic only; other access relies on your router or host firewall.

### Auto-detection

- Runs at every startup and restart, with no polling. It invokes the local `tailscale status --json --peers=false`. Detection plus manual-hostname verification waits at most 2 seconds; on timeout it falls back to the LAN address.
- CLI lookup order:
  - macOS: `/Applications/Tailscale.app/Contents/MacOS/Tailscale`, `/opt/homebrew/bin/tailscale`, `/usr/local/bin/tailscale`, then `PATH`.
  - Linux: `/usr/bin/tailscale`, `/usr/local/bin/tailscale`, `/usr/sbin/tailscale`, then `PATH`.
  - Windows: `%ProgramFiles%\Tailscale\tailscale.exe`, `%ProgramFiles(x86)%\Tailscale\tailscale.exe`, then `PATH`.
- Adopted when Tailscale is running, MagicDNS is enabled, and the returned hostname is valid with a matching suffix. MagicDNS enablement is determined by the `MagicDNSEnabled` field returned by Tailscale; only when that field is absent, whether a MagicDNS suffix was returned is checked.
- The detection result is kept in-process and is used only for panel display and, when a later detection fails, to reuse the last successful result. Every startup or restart re-runs detection.
- If detection fails but this process succeeded earlier and that Tailscale IPv4 is still on a NIC, the previous name is kept and the panel marks **using the last detection result**.
- If the machine name changes while running, the listener does not restart automatically; the panel notes it takes effect after the next restart.

### Manual hostname

- Accepts a bare hostname only: no `https://`, no port, no path, no spaces.
- Verified before use: if it equals the detected name it is used directly; otherwise the system resolver resolves it and the result must be a Tailscale IPv4/IPv6 address or one of this machine's NIC addresses. If verification fails it is ignored, the detected name is used with a warning, and if no detected name exists it falls back to the LAN address. This is an intentionally conservative design.
- When the manual value differs from the detected one, the panel shows **detected X, using Y**.

### Troubleshooting

Every fallback to the LAN address carries one of these reason codes:

| Reason | Meaning | What to do |
| --- | --- | --- |
| `cli-not-found` | Tailscale CLI was not found. | Install Tailscale or set `tailscaleHost`. |
| `cli-unsupported` | Tailscale is too old, does not understand `--peers`, or the output could not be parsed. | Upgrade Tailscale or set `tailscaleHost`. |
| `permission-denied` | The CLI cannot be executed due to permissions. | On Linux run `sudo tailscale set --operator=$USER`. |
| `timeout` | Detection timed out. | Run `/remote restart` to retry. |
| `not-running` | Tailscale is not running or not logged in. | Open the Tailscale client and sign in. |
| `magicdns-off` | MagicDNS is disabled on the tailnet. | Have the tailnet admin enable it under DNS settings. |
| `dnsname-missing` | The returned hostname is missing. | Set `tailscaleHost` manually. |
| `dnsname-invalid` | The returned hostname is invalid. | Set `tailscaleHost` manually. |
| `suffix-mismatch` | The returned hostname suffix does not match the tailnet. | Set `tailscaleHost` manually. |
| `no-ipv4` | No Tailscale IPv4 address was obtained. | Run `/remote restart`; check Tailscale connectivity. |
| `address-gone` | The Tailscale IPv4 is no longer on a local NIC; Tailscale may have stopped. | Start Tailscale and run `/remote restart`. |
| `bind-mismatch` | The address is not covered by the listener binding. | Run `/remote restart`. |

### Unreachable at runtime

If the advertised address becomes unreachable while running (for example Tailscale is turned off):

- `/remote status` marks the address unreachable with a reason, and the next line lists the other available addresses.
- `/remote qr` returns an error pointing at the available addresses, or prompts `/remote restart` to re-detect when none is available.
- Generating a one-time QR code in the panel fails with an error, and the panel shows an unreachable notice.
- The listener does not restart automatically and does not fall back to the LAN address automatically.

When an address is unreachable at runtime, the reason is one of these codes (these are runtime reachability reasons, separate from the fallback reasons above):

| Reason | Meaning |
| --- | --- |
| `not-running` | The service is not running. |
| `ipv6-uncovered` | The advertised address has only IPv6 while the service listens on IPv4 only. |
| `address-gone` | The Tailscale address is no longer on a local NIC; Tailscale may have stopped. |
| `bind-mismatch` | The address is not covered by the current listener binding. |

### Certificates and phone root CA

- When `tlsMode` is `self-signed`, the self-signed certificate SAN covers the MagicDNS hostname, the Tailscale IPv4, and the LAN IPv4. When the address set changes, it is re-signed automatically with the same CA, so phones do not need to reinstall the root certificate.
- A phone must install the plugin's root certificate once. These steps have **not yet been verified on physical devices**.
  - iOS: open `https://<hostname>:<port>/_remote_auth/ca.crt` in Safari to download; go to Settings → General → VPN & Device Management and install the profile; then go to Settings → General → About → Certificate Trust Settings and enable full trust for the plugin's root certificate.
  - Android: download the same URL in Chrome; go to Settings → Security → Encryption & credentials → Install a certificate → CA certificate and pick the downloaded file. Menu paths vary by vendor.
- When `tlsMode` is `off` while the mode is on, traffic is plain HTTP and the login token is unencrypted; the warning appears in the server status `warning` field, in `/remote status` output, in the startup log, and in both panel tabs.
- This feature does not automate `tailscale cert` or `tailscale serve`. Users who want to skip installing the root certificate on phones can run `tailscale cert` themselves and point the existing `tlsMode: custom` with `tlsCert` and `tlsKey` at the result; note that this requires HTTPS Certificates to be enabled on the tailnet, the certificate expires after 90 days and must be renewed manually, and the machine name enters public Certificate Transparency logs.

### Tested scope and privacy

- Tested only on macOS with the App Store version of Tailscale 1.106.4. The Linux and Windows CLI paths are written by convention and untested; set `tailscaleHost` manually if they do not work.
- The tailnet domain and machine name appear in QR codes, terminal output, and panel status. They are resolvable only inside the tailnet. Do not share these screenshots outside the tailnet.

### Two things not done

- No automation for `tailscale cert` (bring your own certificate via `tlsMode: custom`).
- No automation for `tailscale serve` (the plugin serves the port itself).

## State & TLS Files

- `$DSH_HOME/dsh-remote-state.json` (mode `0600`, atomic write): stores `cookieSecret` and `accessToken`. Upstream `launchToken` values are never persisted.
- `$DSH_HOME/dsh-remote-tls/`: created when `tlsMode` is `self-signed`; holds the persistent local Root CA (`ca-cert.pem`, `ca-key.pem`) and dynamically signed server leaf cert/key (keys are `0600`).

## Uninstall

```bash
dsh plugin --profile <profile> remove @aiwayds/dsh-remote
```

For Desktop App, remove `@aiwayds/dsh-remote` from the **Plugins** page. Removal does not delete local runtime files left in `$DSH_HOME`:

1. `$DSH_HOME/dsh-remote-state.json` (cookie secret & access token)
2. `$DSH_HOME/dsh-remote-tls/` (generated local Root CA & leaf certs, if `self-signed` was used)

Remove those files manually if you no longer need them, and remove any trusted local Root CA certificate from client devices.
