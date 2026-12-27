/*
 * @aiwayds/dsh-remote — Browser settings panel (classic script, no bundler).
 *
 * Registers the same `RowPage` component into `plugins.row.config`,
 * `plugins.bundle.config`, and `main` (with `standalone: true` only on `main`),
 * plus a toggleable sidebar entry
 * in `sidebar.panellist`. Uses Scandinavian cool light/dark tokens switched via
 * `body[data-ds-dark-theme]`, container queries (`panel` / `topbar`), and
 * inline SVG QR codes rendered from server-provided path data.
 */
;(function () {
  var PACKAGE = '@aiwayds/dsh-remote'
  var PANEL_ID = 'dsh-remote'
  var ROW_KEY = PACKAGE + '#' + PANEL_ID
  var NS = 'dsh-remote'
  var RPC_NAMESPACE = 'dsh-remote'

  var VOLATILE_KEYS = [
    'enabled',
    'host',
    'port',
    'cookieMaxAgeDays',
    'qrTicketTtlMs',
    'printStartupQr',
    'navbarEntry',
    'tlsMode',
  ]
  var IDENTITY_KEYS = [
    'upstreamMode',
    'upstreamProfile',
    'dshBin',
    'tlsCert',
    'tlsKey',
  ]

  var zh = {
    panel: '远程访问',
    title: 'DSH 远程访问',
    subtitle: '将完整的官方 dsh web 界面通过局域网网址和二维码安全暴露给 Chrome 等浏览器。',
    summaryRunning: '运行中 · {url} · {count} 台设备',
    summaryStopped: '已停止',
    summaryError: '启动失败',
    tabConn: '连接与设备',
    tabSettings: '网络与设置',
    refresh: '刷新',
    refreshing: '刷新中…',
    restart: '重启服务',
    restarting: '重启中…',
    toggleOn: '开',
    toggleOff: '关',
    stateRunning: '运行中',
    stateStarting: '启动中',
    stateStopped: '已停止',
    stateError: '启动失败',
    stateUnknown: '状态未知',
    metricState: '服务状态',
    metricMode: '上游模式',
    metricDevices: '在线设备',
    metricPort: '监听端口',
    modeInProcess: 'in-process（当前宿主）',
    modeManagedWeb: 'managed-web（独立 web 子进程）',
    singleWriterNotice: '当前为 managed-web 模式：插件在本地回环地址启动独立的 dsh web 子进程，与当前桌面/终端共享会话存储；每个会话同一时间仅允许一个写入方，请避免在两端同时写入同一会话。',
    warningLabel: '网络提示',
    errorLabel: '服务异常',
    rpcUnavailable: '当前环境未提供 /api 面板连接能力，仍可查看静态说明或使用 /remote 命令。',
    formUnavailable: '当前宿主未提供实时配置表单（configForms），网络参数请通过配置文件或 /remote 调整。',
    sectionUnavailable: '面板渲染失败，请刷新页面或检查宿主版本。',
    cardAccess: '访问地址与登录令牌',
    cardQr: '扫码免输登录',
    cardDevices: '已登录设备',
    cardVolatile: '运行参数（修改即生效）',
    cardIdentity: '上游与启动模式（保存后重启生效）',
    accessUrlLabel: '局域网地址',
    tokenUrlLabel: '带令牌登录链接',
    candidateLabel: '其他可用地址',
    copyUrl: '复制地址',
    copyTokenUrl: '复制登录链接',
    copied: '已复制',
    copyFailed: '复制失败',
    revealToken: '显示',
    hideToken: '隐藏',
    rotateToken: '轮换令牌',
    rotateConfirm: '轮换会立即让所有已登录设备下线并作废旧链接，确定继续？',
    confirm: '确认',
    cancel: '取消',
    rotating: '轮换中…',
    rotated: '已轮换令牌并断开旧设备',
    qrModeToken: '固定令牌码',
    qrModeTicket: '一次性扫码（推荐）',
    qrGenerate: '生成一次性二维码',
    qrRegenerate: '重新生成',
    qrCancel: '作废二维码',
    qrHintToken: '扫码直接打开并携带可复用访问令牌；请勿转发截图。',
    qrHintTicket: '一次性凭据，扫码兑换后立即失效，不会暴露长期令牌。',
    qrUnavailable: '服务启动后可生成二维码。',
    qrExpires: '有效期至 {time}',
    noDevices: '暂无已登录设备。',
    kick: '踢出',
    kickConfirm: '确认断开 {label}？',
    kickAll: '全部踢出',
    kickAllConfirm: '确定断开全部 {count} 台设备？',
    kicked: '已断开设备',
    deviceColName: '设备',
    deviceColIp: 'IP / 方式',
    deviceColActive: '活跃连接 / 最近活动',
    deviceColAction: '操作',
    methodToken: '令牌',
    methodQr: '二维码',
    save: '保存',
    saving: '保存中…',
    saved: '已保存',
    conflictRetry: '配置已被其他端修改，请重试',
    notRunningUrl: '（未运行）',
    enabled: '启用远程访问',
    explain_enabled: '开启或关闭局域网 HTTP/WS 反向代理监听。',
    host: '监听网卡 / 地址',
    explain_host: 'auto 自动优选私有局域网 IPv4；也可填网卡名（如 en0）、0.0.0.0 或指定 IP。',
    hostAuto: 'auto（自动优选局域网 IPv4）',
    hostAll: '0.0.0.0（监听全部网卡）',
    hostCustom: '自定义 IP / 网卡名',
    port: '监听端口',
    explain_port: '范围 0–65535（0 由系统自动分配空闲端口）。',
    cookieMaxAgeDays: '会话 Cookie 有效期（天）',
    explain_cookieMaxAgeDays: '范围 1–365 天，使用 HttpOnly + SameSite=Lax。',
    qrTicketTtlMs: '一次性二维码有效期（ms）',
    explain_qrTicketTtlMs: '范围 15000–600000 ms，默认 120000（2 分钟）。',
    printStartupQr: '启动时打印终端二维码',
    explain_printStartupQr: '在启动日志输出访问链接与紧凑字符二维码。',
    navbarEntry: '侧栏入口显示',
    explain_navbarEntry: '控制左侧导航栏是否显示「远程访问」快捷入口。',
    navAuto: 'auto（默认显示）',
    navShow: 'show（始终显示）',
    navHide: 'hide（隐藏）',
    upstreamMode: '上游模式',
    explain_upstreamMode: 'auto 在 web profile 中直连当前宿主，在 desktop/opentui/tui 中自动拉起独立 web 子进程。',
    upstreamProfile: 'managed-web 使用的 profile',
    explain_upstreamProfile: '仅在 managed-web 模式下传给 dsh --profile 的名称（默认 web）。',
    dshBin: 'dsh 可执行文件路径',
    explain_dshBin: 'managed-web 启动子进程时使用的命令或绝对路径（默认 dsh）。',
    tlsMode: 'HTTPS / TLS 模式',
    explain_tlsMode: 'off 为明文 HTTP；self-signed 自动生成本地 Root CA 并按局域网 IP 签发 SAN 证书；custom 使用自定义 PEM 证书与私钥。',
    tlsOff: 'off（明文 HTTP）',
    tlsSelfSigned: 'self-signed（内置本地 CA）',
    tlsCustom: 'custom（自带证书/私钥）',
    tlsCert: 'TLS 证书链路径（PEM）',
    explain_tlsCert: '仅在 tlsMode 为 custom 时使用；需包含完整证书链。',
    tlsKey: 'TLS 私钥路径（PEM）',
    explain_tlsKey: '仅在 tlsMode 为 custom 时使用；需为无口令 PEM 私钥。',
    caCertLabel: '本地 Root CA 证书（HTTPS）',
    caCertCopy: '复制 CA 链接',
    caCertDownload: '下载 ca.crt',
    caCertHint: '首次用 Chrome 打开 HTTPS 可点「高级 → 继续前往」；若想永久绿锁并稳定启用 wss:// 与安全上下文 API，下载并信任一次 ca.crt 即可。',
  }

  var en = {
    panel: 'Remote',
    title: 'DSH Remote Access',
    subtitle: 'Expose the authentic official dsh web UI over your local network with token and QR sign-in.',
    summaryRunning: 'Running · {url} · {count} device(s)',
    summaryStopped: 'Stopped',
    summaryError: 'Error',
    tabConn: 'Access & Devices',
    tabSettings: 'Network & Settings',
    refresh: 'Refresh',
    refreshing: 'Refreshing…',
    restart: 'Restart',
    restarting: 'Restarting…',
    toggleOn: 'On',
    toggleOff: 'Off',
    stateRunning: 'Running',
    stateStarting: 'Starting',
    stateStopped: 'Stopped',
    stateError: 'Error',
    stateUnknown: 'Unknown',
    metricState: 'Status',
    metricMode: 'Upstream',
    metricDevices: 'Devices',
    metricPort: 'Port',
    modeInProcess: 'in-process (current host)',
    modeManagedWeb: 'managed-web (child web process)',
    singleWriterNotice: 'Running in managed-web mode: a loopback dsh web child shares session storage with this Desktop/TUI host. Each session allows only one active writer at a time — avoid editing the same session in both windows simultaneously.',
    warningLabel: 'Network warning',
    errorLabel: 'Service error',
    rpcUnavailable: 'The /api panel RPC bridge is unavailable in this host. Check config or use /remote.',
    formUnavailable: 'Live configForms projection is unavailable in this host. Edit patch config or use /remote.',
    sectionUnavailable: 'Panel failed to render. Reload the page or check host compatibility.',
    cardAccess: 'Access URL & Token',
    cardQr: 'QR Code Sign-in',
    cardDevices: 'Active Devices',
    cardVolatile: 'Runtime Settings (saved immediately)',
    cardIdentity: 'Upstream Settings (save & restart)',
    accessUrlLabel: 'LAN URL',
    tokenUrlLabel: 'Token login link',
    candidateLabel: 'Other reachable URLs',
    copyUrl: 'Copy URL',
    copyTokenUrl: 'Copy login link',
    copied: 'Copied',
    copyFailed: 'Copy failed',
    revealToken: 'Show',
    hideToken: 'Hide',
    rotateToken: 'Rotate token',
    rotateConfirm: 'Rotating disconnects all active devices and invalidates previous links. Continue?',
    confirm: 'Confirm',
    cancel: 'Cancel',
    rotating: 'Rotating…',
    rotated: 'Token rotated and old sessions disconnected',
    qrModeToken: 'Reusable token QR',
    qrModeTicket: 'One-time QR (recommended)',
    qrGenerate: 'Generate one-time QR',
    qrRegenerate: 'Regenerate',
    qrCancel: 'Cancel QR',
    qrHintToken: 'Encodes the reusable login token URL. Do not share screenshots.',
    qrHintTicket: 'Single-use ticket; redeemed once without exposing the long-lived token.',
    qrUnavailable: 'Start the service to generate a QR code.',
    qrExpires: 'Expires at {time}',
    noDevices: 'No devices signed in yet.',
    kick: 'Kick',
    kickConfirm: 'Disconnect {label}?',
    kickAll: 'Kick all',
    kickAllConfirm: 'Disconnect all {count} device(s)?',
    kicked: 'Device disconnected',
    deviceColName: 'Device',
    deviceColIp: 'IP / Auth',
    deviceColActive: 'Connections / Last seen',
    deviceColAction: 'Action',
    methodToken: 'Token',
    methodQr: 'QR',
    save: 'Save',
    saving: 'Saving…',
    saved: 'Saved',
    conflictRetry: 'Modified elsewhere — please retry',
    notRunningUrl: '(stopped)',
    enabled: 'Enable Remote Access',
    explain_enabled: 'Turn the LAN HTTP/WS reverse-proxy listener on or off.',
    host: 'Bind interface / host',
    explain_host: 'auto picks a private LAN IPv4 address; also accepts an interface name (e.g. en0), 0.0.0.0, or an IP literal.',
    hostAuto: 'auto (preferred LAN IPv4)',
    hostAll: '0.0.0.0 (all interfaces)',
    hostCustom: 'Custom IP / interface',
    port: 'Listen port',
    explain_port: 'Integer in 0–65535 (0 lets the OS pick a free port).',
    cookieMaxAgeDays: 'Session cookie lifetime (days)',
    explain_cookieMaxAgeDays: 'Integer in 1–365 days; uses HttpOnly + SameSite=Lax.',
    qrTicketTtlMs: 'One-time QR TTL (ms)',
    explain_qrTicketTtlMs: 'Integer in 15000–600000 ms (default 120000 = 2 min).',
    printStartupQr: 'Print terminal QR on start',
    explain_printStartupQr: 'Print the login URL and compact Unicode QR code to startup logs.',
    navbarEntry: 'Sidebar entry',
    explain_navbarEntry: 'Control whether the Remote shortcut appears in the left sidebar.',
    navAuto: 'auto (shown)',
    navShow: 'show (always)',
    navHide: 'hide',
    upstreamMode: 'Upstream mode',
    explain_upstreamMode: 'auto attaches in-process in web profile and spawns managed-web in desktop/opentui/tui.',
    upstreamProfile: 'Profile for managed-web',
    explain_upstreamProfile: 'Passed to dsh --profile in managed-web mode (default: web).',
    dshBin: 'dsh executable path',
    explain_dshBin: 'Command or absolute path used to spawn the managed web child (default: dsh).',
    tlsMode: 'HTTPS / TLS mode',
    explain_tlsMode: 'off uses plain HTTP; self-signed generates a persistent local Root CA and dynamic IP SAN certs; custom loads your PEM cert/key pair.',
    tlsOff: 'off (plain HTTP)',
    tlsSelfSigned: 'self-signed (local Root CA)',
    tlsCustom: 'custom (PEM cert & key)',
    tlsCert: 'TLS certificate chain path (PEM)',
    explain_tlsCert: 'Used only when tlsMode is custom; include full certificate chain.',
    tlsKey: 'TLS private key path (PEM)',
    explain_tlsKey: 'Used only when tlsMode is custom; must be an unencrypted PEM key.',
    caCertLabel: 'Local Root CA cert (HTTPS)',
    caCertCopy: 'Copy CA URL',
    caCertDownload: 'Download ca.crt',
    caCertHint: 'In Chrome you can bypass the first-visit warning, or install & trust ca.crt once for a permanent padlock and wss://.',
  }

  var CSS = [
    '.rm-page{--rm-bg:#F4F6F8;--rm-surface:#FFFFFF;--rm-surface-2:#EAEFF3;--rm-ink:#14212B;--rm-ink-2:#3E4E5B;--rm-ink-3:#566673;--rm-line:#D5DDE4;--rm-line-strong:#7F8F9C;--rm-accent:#0C5B66;--rm-accent-hover:#094A53;--rm-accent-ink:#FFFFFF;--rm-accent-soft:#DDEEF0;--rm-ok:#196A43;--rm-ok-bg:#E2F1E9;--rm-warn:#7E4A0D;--rm-warn-bg:#FBF0DC;--rm-danger:#A1242E;--rm-danger-bg:#F8E5E7;--rm-focus:#0C5B66;--rm-radius-sm:4px;--rm-radius-md:6px;--rm-radius-lg:8px;box-sizing:border-box;color:var(--rm-ink);background:var(--rm-bg);font-family:"SF Pro Text",-apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Noto Sans SC","Microsoft YaHei","Segoe UI",sans-serif;font-size:14px;line-height:1.6;-webkit-font-smoothing:antialiased}',
    'body[data-ds-dark-theme] .rm-page{--rm-bg:#121417;--rm-surface:#181C20;--rm-surface-2:#1E2429;--rm-ink:#E8EEF2;--rm-ink-2:#B7C3CB;--rm-ink-3:#93A2AD;--rm-line:#2A3238;--rm-line-strong:#5F6E79;--rm-accent:#74C7D0;--rm-accent-hover:#8ED4DB;--rm-accent-ink:#0A1B1E;--rm-accent-soft:#1B2E33;--rm-ok:#6FCB95;--rm-ok-bg:#14261C;--rm-warn:#E3AD63;--rm-warn-bg:#2A2115;--rm-danger:#F08A92;--rm-danger-bg:#2F1A1E;--rm-focus:#74C7D0}',
    '.rm-page-standalone{box-sizing:border-box;flex:1 1 0%;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;display:flex;flex-direction:column}',
    '.rm-page-standalone > *{flex-shrink:0}',
    '.rm-row{background:transparent}',
    '.rm-topbar{container-type:inline-size;container-name:topbar;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;padding:12px 24px;padding-top:calc(12px + var(--dsh-frame-top-clearance,0px));border-bottom:1px solid var(--rm-line);background:var(--rm-surface)}',
    '.rm-row .rm-topbar{padding:0 0 12px 0;background:transparent;border-bottom:1px solid var(--rm-line)}',
    '.rm-title-block{min-width:0}',
    '.rm-title-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
    '.rm-title{margin:0;font-size:18px;font-weight:650;color:var(--rm-ink)}',
    '.rm-subtitle{margin:2px 0 0;font-size:13px;color:var(--rm-ink-2)}',
    '.rm-chip{display:inline-flex;align-items:center;padding:2px 8px;border-radius:999px;font-size:12px;font-weight:550;background:var(--rm-accent-soft);color:var(--rm-accent);font-family:ui-monospace,"SF Mono",Menlo,monospace}',
    '.rm-tabs{display:inline-flex;gap:2px;padding:3px;border-radius:var(--rm-radius-md);background:var(--rm-surface-2);border:1px solid var(--rm-line)}',
    '.rm-tab{appearance:none;border:0;background:transparent;color:var(--rm-ink-2);font-size:13px;font-weight:550;padding:5px 12px;border-radius:var(--rm-radius-sm);cursor:pointer;transition:background-color 150ms cubic-bezier(0.2,0,0,1),color 150ms cubic-bezier(0.2,0,0,1)}',
    '.rm-tab[aria-selected="true"]{background:var(--rm-surface);color:var(--rm-ink);box-shadow:0 1px 2px rgba(0,0,0,.08)}',
    '.rm-tab:focus-visible,.rm-btn:focus-visible,.rm-switch:focus-visible,.rm-input:focus-visible,.rm-select:focus-visible{outline:2px solid var(--rm-focus);outline-offset:1px}',
    '.rm-content{container-type:inline-size;container-name:panel;width:100%;max-width:960px;margin:0 auto;padding:20px 24px 40px;box-sizing:border-box;display:flex;flex-direction:column;gap:16px}',
    '.rm-row .rm-content{padding:16px 0 0 0;max-width:960px}',
    '.rm-metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px}',
    '.rm-metric{background:var(--rm-surface);border:1px solid var(--rm-line);border-radius:var(--rm-radius-lg);padding:12px 14px;min-width:0}',
    '.rm-metric-label{font-size:12px;color:var(--rm-ink-3)}',
    '.rm-metric-val{margin-top:4px;font-size:15px;font-weight:650;color:var(--rm-ink);font-variant-numeric:tabular-nums;overflow-wrap:anywhere}',
    '.rm-card{background:var(--rm-surface);border:1px solid var(--rm-line);border-radius:var(--rm-radius-lg);padding:16px;min-width:0}',
    '.rm-card-head{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:12px}',
    '.rm-card-title{margin:0;font-size:15px;font-weight:650;color:var(--rm-ink)}',
    '.rm-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
    '.rm-btn{appearance:none;min-height:32px;padding:4px 12px;border-radius:var(--rm-radius-md);border:1px solid var(--rm-line-strong);background:var(--rm-surface);color:var(--rm-ink);font-size:13px;font-weight:550;cursor:pointer;transition:background-color 150ms cubic-bezier(0.2,0,0,1),border-color 150ms cubic-bezier(0.2,0,0,1),color 150ms cubic-bezier(0.2,0,0,1)}',
    '.rm-btn:hover:not(:disabled){background:var(--rm-surface-2)}',
    '.rm-btn:disabled{opacity:.55;cursor:not-allowed}',
    '.rm-btn-sm{min-height:28px;padding:3px 10px;font-size:12px}',
    '.rm-btn-primary{background:var(--rm-accent);border-color:var(--rm-accent);color:var(--rm-accent-ink)}',
    '.rm-btn-primary:hover:not(:disabled){background:var(--rm-accent-hover);border-color:var(--rm-accent-hover)}',
    '.rm-btn-danger{border-color:var(--rm-danger);color:var(--rm-danger);background:var(--rm-surface)}',
    '.rm-btn-danger:hover:not(:disabled){background:var(--rm-danger-bg)}',
    '.rm-badge{display:inline-flex;align-items:center;gap:6px;padding:2px 8px;border-radius:999px;font-size:12px;font-weight:550}',
    '.rm-ok{background:var(--rm-ok-bg);color:var(--rm-ok)}',
    '.rm-warn{background:var(--rm-warn-bg);color:var(--rm-warn)}',
    '.rm-err{background:var(--rm-danger-bg);color:var(--rm-danger)}',
    '.rm-muted{background:var(--rm-surface-2);color:var(--rm-ink-2)}',
    '.rm-notice{padding:10px 12px;border-radius:var(--rm-radius-md);font-size:13px;border:1px solid var(--rm-line);background:var(--rm-surface-2);color:var(--rm-ink-2)}',
    '.rm-notice-warn{border-color:var(--rm-warn);background:var(--rm-warn-bg);color:var(--rm-warn)}',
    '.rm-notice-err{border-color:var(--rm-danger);background:var(--rm-danger-bg);color:var(--rm-danger)}',
    '.rm-split{display:grid;grid-template-columns:minmax(0,1.25fr) minmax(0,0.85fr);gap:16px}',
    '.rm-kv{display:flex;flex-direction:column;gap:10px}',
    '.rm-kv-row{display:flex;flex-direction:column;gap:4px}',
    '.rm-kv-label{font-size:12px;color:var(--rm-ink-3);font-weight:600}',
    '.rm-url-box{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
    '.rm-mono{font-family:ui-monospace,"SF Mono",Menlo,Consolas,monospace;font-size:12px;background:var(--rm-bg);border:1px solid var(--rm-line);border-radius:var(--rm-radius-sm);padding:6px 8px;color:var(--rm-ink);overflow-wrap:anywhere;flex:1 1 200px;min-width:0}',
    '.rm-qr-wrap{display:flex;flex-direction:column;align-items:center;gap:10px;padding:12px;border:1px solid var(--rm-line);border-radius:var(--rm-radius-md);background:var(--rm-bg)}',
    '.rm-qr-svg{width:176px;height:176px;background:#FFFFFF;border-radius:6px;padding:6px;box-sizing:border-box}',
    '.rm-qr-hint{margin:0;font-size:12px;color:var(--rm-ink-2);text-align:center}',
    '.rm-table-wrap{overflow-x:auto}',
    '.rm-table{width:100%;border-collapse:collapse;font-size:13px}',
    '.rm-table th{text-align:left;font-size:12px;font-weight:600;color:var(--rm-ink-3);padding:8px 8px 8px 0;border-bottom:1px solid var(--rm-line)}',
    '.rm-table td{padding:10px 8px 10px 0;border-bottom:1px solid var(--rm-line);color:var(--rm-ink);vertical-align:top}',
    '.rm-field-row{display:grid;grid-template-columns:minmax(0,1fr) minmax(180px,260px) minmax(110px,160px);gap:4px 16px;padding:12px 0;border-top:1px solid var(--rm-line);align-items:start}',
    '.rm-field-row:first-of-type{border-top:0;padding-top:4px}',
    '.rm-field-name{font-size:13px;font-weight:600;color:var(--rm-ink)}',
    '.rm-field-desc{margin-top:2px;font-size:12px;color:var(--rm-ink-3)}',
    '.rm-field-ctrl{display:flex;flex-direction:column;gap:6px;min-width:0}',
    '.rm-field-ctrl-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
    '.rm-field-fb{font-size:12px;color:var(--rm-ink-2);padding-top:6px;overflow-wrap:anywhere}',
    '.rm-input,.rm-select{width:100%;min-height:34px;padding:5px 9px;border:1px solid var(--rm-line-strong);border-radius:var(--rm-radius-md);background:var(--rm-surface);color:var(--rm-ink);font-size:13px;box-sizing:border-box}',
    '.rm-switch{appearance:none;display:inline-flex;align-items:center;gap:8px;min-height:32px;padding:4px 12px;border-radius:999px;border:1px solid var(--rm-line-strong);background:var(--rm-surface-2);color:var(--rm-ink);font-size:13px;font-weight:600;cursor:pointer;transition:background-color 150ms cubic-bezier(0.2,0,0,1),border-color 150ms cubic-bezier(0.2,0,0,1),color 150ms cubic-bezier(0.2,0,0,1)}',
    '.rm-switch[aria-checked="true"]{background:var(--rm-accent);border-color:var(--rm-accent);color:var(--rm-accent-ink)}',
    '.rm-confirm{display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;padding:4px 8px;border-radius:var(--rm-radius-sm);background:var(--rm-warn-bg);color:var(--rm-warn);font-size:12px}',
    '.rm-empty{margin:0;font-size:13px;color:var(--rm-ink-3)}',
    '@container panel (max-width:900px){.rm-split{grid-template-columns:1fr}.rm-metrics{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}}',
    '@container panel (max-width:680px){.rm-field-row{grid-template-columns:1fr;gap:8px}.rm-card{padding:14px}.rm-metric{padding:10px 12px}.rm-metric-val{font-size:14px}}',
    '@container topbar (max-width:560px){.rm-topbar{padding:8px 16px;padding-top:calc(8px + var(--dsh-frame-top-clearance,0px))}.rm-tab{padding:4px 8px;font-size:12px}}',
    '@media (prefers-reduced-motion:reduce){.rm-page *,.rm-page *::before,.rm-page *::after{animation-duration:0.01ms!important;transition-duration:0.01ms!important;scroll-behavior:auto!important}}',
  ].join('\n')

  function readSnapshot(source) {
    if (!source || typeof source.getSnapshot !== 'function') return undefined
    try { return source.getSnapshot() } catch { return undefined }
  }

  function messageOf(error) {
    if (!error) return ''
    if (typeof error === 'string') return error
    if (typeof error.message === 'string') return error.message
    return ''
  }

  function fmt(template, vars) {
    var out = String(template || '')
    if (!vars) return out
    Object.keys(vars).forEach(function (key) {
      out = out.replaceAll('{' + key + '}', String(vars[key]))
    })
    return out
  }

  function maskTokenUrl(url) {
    if (!url) return ''
    try {
      var parsed = new URL(url)
      if (parsed.searchParams.has('remote_token')) {
        parsed.searchParams.set('remote_token', '••••••••••••')
      }
      return parsed.href
    } catch {
      return url
    }
  }

  function formatTime(ts) {
    if (typeof ts !== 'number' || !Number.isFinite(ts)) return '—'
    try {
      var d = new Date(ts)
      return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    } catch {
      return String(ts)
    }
  }

  function copyText(text) {
    try {
      if (globalThis.navigator && globalThis.navigator.clipboard && typeof globalThis.navigator.clipboard.writeText === 'function') {
        return globalThis.navigator.clipboard.writeText(text)
      }
    } catch { /* fall through */ }
    return Promise.reject(new Error('clipboard_unavailable'))
  }

  globalThis.__ModuleLoader__.load({
    id: PACKAGE,
    factory: function (require) {
      var React = require('react')
      var h = React.createElement
      var useState = React.useState
      var useEffect = React.useEffect
      var useRef = React.useRef

      function PanelIcon() {
        return h('svg', {
          width: 16,
          height: 16,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.8,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
        },
        h('circle', { cx: 12, cy: 12, r: 9 }),
        h('ellipse', { cx: 12, cy: 12, rx: 4, ry: 9 }),
        h('line', { x1: 3, y1: 12, x2: 21, y2: 12 }))
      }

      function safeT(t, key, fallback) {
        try {
          if (typeof t === 'function') {
            var res = t(key)
            if (typeof res === 'string' && res !== '' && res !== key) return res
          }
        } catch { /* fall back */ }
        return fallback !== undefined ? fallback : (zh[key] || en[key] || key)
      }

      function QrSvg(props) {
        var qr = props.qr
        if (!qr || typeof qr.path !== 'string' || typeof qr.viewBoxSize !== 'number') return null
        return h('svg', {
          className: 'rm-qr-svg',
          viewBox: '0 0 ' + String(qr.viewBoxSize) + ' ' + String(qr.viewBoxSize),
          shapeRendering: 'crispEdges',
          role: 'img',
          'aria-label': props.label || 'QR Code',
        },
        h('rect', { x: 0, y: 0, width: qr.viewBoxSize, height: qr.viewBoxSize, fill: '#FFFFFF' }),
        h('path', { d: qr.path, fill: '#14212B' }))
      }

      function SwitchButton(props) {
        var checked = props.checked === true
        return h('button', {
          type: 'button',
          role: 'switch',
          'aria-checked': checked,
          className: 'rm-switch',
          disabled: props.disabled === true,
          onClick: function () {
            if (typeof props.onToggle === 'function') props.onToggle(!checked)
          },
        }, checked ? props.labelOn : props.labelOff)
      }

      function summaryText(t, status) {
        if (!status || !status.state) return safeT(t, 'stateUnknown', 'Unknown')
        if (status.state === 'running') {
          return fmt(safeT(t, 'summaryRunning', 'Running · {url} · {count} device(s)'), {
            url: status.origin || '—',
            count: Array.isArray(status.devices) ? status.devices.length : 0,
          })
        }
        if (status.state === 'error') return safeT(t, 'summaryError', 'Error')
        return safeT(t, 'summaryStopped', 'Stopped')
      }

      function PageBody(props) {
        var t = props.t
        var rpc = props.rpc
        var formSource = props.formSource || props.form
        var standalone = props.standalone === true
        var tr = function (key, fallback) { return safeT(t, key, fallback) }

        var tabState = useState('conn')
        var activeTab = tabState[0]
        var setActiveTab = tabState[1]

        var statusState = useState(null)
        var status = statusState[0]
        var setStatus = statusState[1]

        var busyState = useState(false)
        var busy = busyState[0]
        var setBusy = busyState[1]

        var errState = useState('')
        var loadError = errState[0]
        var setLoadError = errState[1]

        var revealState = useState(false)
        var revealToken = revealState[0]
        var setRevealToken = revealState[1]

        var qrModeState = useState('ticket')
        var qrMode = qrModeState[0]
        var setQrMode = qrModeState[1]

        var noticeState = useState('')
        var notice = noticeState[0]
        var setNotice = noticeState[1]

        var confirmState = useState(null)
        var confirmTarget = confirmState[0]
        var setConfirmTarget = confirmState[1]

        var formSnapState = useState(function () { return readSnapshot(formSource) })
        var formSnap = formSnapState[0]
        var setFormSnap = formSnapState[1]

        var feedbackState = useState({})
        var feedback = feedbackState[0]
        var setFeedback = feedbackState[1]

        var idDraftState = useState({})
        var idDraft = idDraftState[0]
        var setIdDraft = idDraftState[1]

        var mountedRef = useRef(true)
        var loadSeqRef = useRef(0)

        var setFieldFb = function (key, msg) {
          setFeedback(function (prev) {
            var next = Object.assign({}, prev)
            next[key] = msg
            return next
          })
        }

        var loadStatus = function () {
          if (typeof rpc !== 'function') {
            setLoadError(tr('rpcUnavailable'))
            return Promise.resolve()
          }
          var seq = ++loadSeqRef.current
          setBusy(true)
          return Promise.resolve().then(function () {
            return rpc('status', {})
          }).then(function (data) {
            if (!mountedRef.current || seq !== loadSeqRef.current) return
            setStatus(data || null)
            setLoadError('')
            setIdDraft(function (prev) {
              if (Object.keys(prev).length > 0) return prev
              return {
                upstreamMode: (data && data.configuredMode) || 'auto',
                upstreamProfile: (data && data.upstreamProfile) || 'web',
                dshBin: 'dsh',
                tlsCert: '',
                tlsKey: '',
              }
            })
          }).catch(function (err) {
            if (!mountedRef.current || seq !== loadSeqRef.current) return
            setLoadError(messageOf(err) || tr('rpcUnavailable'))
          }).then(function () {
            if (mountedRef.current && seq === loadSeqRef.current) setBusy(false)
          })
        }

        useEffect(function () {
          mountedRef.current = true
          loadStatus()
          var off
          if (formSource && typeof formSource.subscribe === 'function') {
            try {
              off = formSource.subscribe(function () {
                if (mountedRef.current) setFormSnap(readSnapshot(formSource))
              })
            } catch { off = undefined }
          }
          return function () {
            mountedRef.current = false
            if (typeof off === 'function') off()
          }
        }, [])

        var callAction = function (endpoint, payload, doneMessage) {
          if (typeof rpc !== 'function') {
            setLoadError(tr('rpcUnavailable'))
            return Promise.resolve()
          }
          setBusy(true)
          setLoadError('')
          return Promise.resolve().then(function () {
            return rpc(endpoint, payload || {})
          }).then(function (data) {
            if (!mountedRef.current) return
            if (data && typeof data === 'object') {
              if (data.status) setStatus(data.status)
              else if (data.state) setStatus(data)
            }
            if (doneMessage) setNotice(doneMessage)
            setConfirmTarget(null)
          }).catch(function (err) {
            if (!mountedRef.current) return
            setLoadError(messageOf(err) || 'error')
          }).then(function () {
            if (mountedRef.current) setBusy(false)
          })
        }

        var mutateVolatile = function (key, value) {
          if (!formSource || typeof formSource.mutate !== 'function') {
            setFieldFb(key, tr('formUnavailable'))
            return Promise.resolve()
          }
          var snap = readSnapshot(formSource)
          var rev = snap && snap.revision !== undefined ? snap.revision : 0
          setFieldFb(key, tr('saving'))
          return Promise.resolve().then(function () {
            return formSource.mutate([{ op: 'set', path: [key], value: value }], rev)
          }).then(function (ok) {
            if (ok !== false) return true
            var latest = readSnapshot(formSource)
            var nextRev = latest && latest.revision !== undefined ? latest.revision : rev
            return formSource.mutate([{ op: 'set', path: [key], value: value }], nextRev)
          }).then(function (ok) {
            if (!mountedRef.current) return
            if (ok === false) {
              setFieldFb(key, tr('conflictRetry'))
            } else {
              setFormSnap(readSnapshot(formSource))
              setFieldFb(key, tr('saved'))
            }
          }).catch(function (err) {
            if (!mountedRef.current) return
            setFieldFb(key, messageOf(err) || 'error')
          })
        }

        var saveIdentity = function (key) {
          var value = idDraft[key]
          setFieldFb(key, tr('saving'))
          return Promise.resolve().then(function () {
            if (typeof rpc !== 'function') throw new Error(tr('rpcUnavailable'))
            return rpc('config/write', { key: key, value: value })
          }).then(function () {
            if (!mountedRef.current) return
            setFieldFb(key, tr('saved'))
          }).catch(function (err) {
            if (!mountedRef.current) return
            setFieldFb(key, messageOf(err) || 'error')
          })
        }

        var handleCopy = function (text, okLabel) {
          if (!text) return
          copyText(text).then(function () {
            if (mountedRef.current) setNotice(okLabel || tr('copied'))
          }).catch(function () {
            if (mountedRef.current) setNotice(tr('copyFailed'))
          })
        }

        var state = (status && status.state) || 'stopped'
        var stateLabel = state === 'running' ? tr('stateRunning')
          : state === 'starting' ? tr('stateStarting')
          : state === 'error' ? tr('stateError')
          : tr('stateStopped')
        var stateClass = state === 'running' ? 'rm-badge rm-ok'
          : state === 'starting' ? 'rm-badge rm-warn'
          : state === 'error' ? 'rm-badge rm-err'
          : 'rm-badge rm-muted'

        var modeText = status && status.upstreamMode === 'in-process'
          ? tr('modeInProcess')
          : status && status.upstreamMode === 'managed-web'
            ? tr('modeManagedWeb')
            : (status && status.configuredMode) || 'auto'

        var devices = (status && Array.isArray(status.devices)) ? status.devices : []
        var interfaces = (status && Array.isArray(status.interfaces)) ? status.interfaces : []
        var candidateUrls = (status && Array.isArray(status.candidateUrls)) ? status.candidateUrls : []
        var formVal = (formSnap && formSnap.value) || {}
        var qrTicket = status && status.qrTicket
        var tokenQr = status && status.tokenQr
        var tokenUrl = status && status.tokenLoginUrl
        var origin = status && status.origin
        var protocol = (status && status.protocol) || ((status && status.tlsMode && status.tlsMode !== 'off') ? 'https:' : 'http:')
        var caCertUrl = status && status.caCertUrl

        var topbar = h('header', { className: 'rm-topbar' },
          standalone ? h('div', { className: 'rm-title-block' },
            h('div', { className: 'rm-title-row' },
              h('h1', { className: 'rm-title' }, tr('title')),
              status && status.version ? h('span', { className: 'rm-chip' }, 'v' + status.version) : null),
            h('p', { className: 'rm-subtitle' }, tr('subtitle'))) : null,
          h('div', { className: 'rm-tabs', role: 'tablist', 'aria-label': tr('title') },
            h('button', {
              type: 'button',
              role: 'tab',
              'aria-selected': activeTab === 'conn',
              className: 'rm-tab',
              onClick: function () { setActiveTab('conn') },
            }, tr('tabConn')),
            h('button', {
              type: 'button',
              role: 'tab',
              'aria-selected': activeTab === 'settings',
              className: 'rm-tab',
              onClick: function () { setActiveTab('settings') },
            }, tr('tabSettings'))))

        var connPanel = h('div', { role: 'tabpanel', style: { display: 'flex', flexDirection: 'column', gap: '16px' } },
          h('div', { className: 'rm-metrics' },
            h('div', { className: 'rm-metric' },
              h('div', { className: 'rm-metric-label' }, tr('metricState')),
              h('div', { className: 'rm-metric-val' },
                h('span', { className: stateClass }, stateLabel),
                ' ',
                h('span', { className: protocol === 'https:' ? 'rm-badge rm-ok' : 'rm-badge rm-muted' }, protocol === 'https:' ? 'HTTPS' : 'HTTP'))),
            h('div', { className: 'rm-metric' },
              h('div', { className: 'rm-metric-label' }, tr('metricMode')),
              h('div', { className: 'rm-metric-val' }, modeText)),
            h('div', { className: 'rm-metric' },
              h('div', { className: 'rm-metric-label' }, tr('metricDevices')),
              h('div', { className: 'rm-metric-val' }, String(devices.length))),
            h('div', { className: 'rm-metric' },
              h('div', { className: 'rm-metric-label' }, tr('metricPort')),
              h('div', { className: 'rm-metric-val' }, status && status.port ? String(status.port) : '—'))),
          loadError ? h('div', { className: 'rm-notice rm-notice-err', role: 'alert' }, loadError) : null,
          status && status.error ? h('div', { className: 'rm-notice rm-notice-err', role: 'alert' }, tr('errorLabel') + '：' + status.error) : null,
          status && status.warning ? h('div', { className: 'rm-notice rm-notice-warn' }, tr('warningLabel') + '：' + status.warning) : null,
          status && status.singleWriterNote ? h('div', { className: 'rm-notice' }, tr('singleWriterNotice')) : null,
          notice ? h('div', { className: 'rm-notice' }, notice) : null,
          h('div', { className: 'rm-split' },
            h('section', { className: 'rm-card' },
              h('div', { className: 'rm-card-head' },
                h('h2', { className: 'rm-card-title' }, tr('cardAccess')),
                h('div', { className: 'rm-actions' },
                  h(SwitchButton, {
                    checked: state === 'running' || (status ? status.enabled === true : false),
                    disabled: busy,
                    labelOn: tr('toggleOn'),
                    labelOff: tr('toggleOff'),
                    onToggle: function (next) { callAction('toggle', { enabled: next }) },
                  }),
                  h('button', {
                    type: 'button',
                    className: 'rm-btn rm-btn-sm',
                    disabled: busy,
                    onClick: function () { callAction('restart', {}) },
                  }, busy ? tr('restarting') : tr('restart')),
                  h('button', {
                    type: 'button',
                    className: 'rm-btn rm-btn-sm',
                    disabled: busy,
                    onClick: function () { loadStatus() },
                  }, busy ? tr('refreshing') : tr('refresh')))),
              h('div', { className: 'rm-kv' },
                h('div', { className: 'rm-kv-row' },
                  h('span', { className: 'rm-kv-label' }, tr('accessUrlLabel')),
                  h('div', { className: 'rm-url-box' },
                    h('code', { className: 'rm-mono' }, origin || tr('notRunningUrl')),
                    h('button', {
                      type: 'button',
                      className: 'rm-btn rm-btn-sm',
                      disabled: !origin,
                      onClick: function () { handleCopy(origin, tr('copied')) },
                    }, tr('copyUrl')))),
                h('div', { className: 'rm-kv-row' },
                  h('span', { className: 'rm-kv-label' }, tr('tokenUrlLabel')),
                  h('div', { className: 'rm-url-box' },
                    h('code', { className: 'rm-mono' }, tokenUrl ? (revealToken ? tokenUrl : maskTokenUrl(tokenUrl)) : tr('notRunningUrl')),
                    h('button', {
                      type: 'button',
                      className: 'rm-btn rm-btn-sm',
                      disabled: !tokenUrl,
                      onClick: function () { setRevealToken(!revealToken) },
                    }, revealToken ? tr('hideToken') : tr('revealToken')),
                    h('button', {
                      type: 'button',
                      className: 'rm-btn rm-btn-sm rm-btn-primary',
                      disabled: !tokenUrl,
                      onClick: function () { handleCopy(tokenUrl, tr('copied')) },
                    }, tr('copyTokenUrl')))),
                caCertUrl ? h('div', { className: 'rm-kv-row' },
                  h('span', { className: 'rm-kv-label' }, tr('caCertLabel')),
                  h('div', { className: 'rm-url-box' },
                    h('code', { className: 'rm-mono' }, caCertUrl),
                    h('a', {
                      className: 'rm-btn rm-btn-sm',
                      href: caCertUrl,
                      target: '_blank',
                      rel: 'noopener noreferrer',
                      style: { textDecoration: 'none', display: 'inline-flex', alignItems: 'center' },
                    }, tr('caCertDownload')),
                    h('button', {
                      type: 'button',
                      className: 'rm-btn rm-btn-sm',
                      onClick: function () { handleCopy(caCertUrl, tr('copied')) },
                    }, tr('caCertCopy'))),
                  h('span', { className: 'rm-field-desc' }, tr('caCertHint'))) : null,
                candidateUrls.length > 1 ? h('div', { className: 'rm-kv-row' },
                  h('span', { className: 'rm-kv-label' }, tr('candidateLabel')),
                  h('div', { className: 'rm-actions' }, candidateUrls.map(function (u) {
                    return h('button', {
                      key: u,
                      type: 'button',
                      className: 'rm-btn rm-btn-sm',
                      onClick: function () { handleCopy(u, tr('copied')) },
                    }, u)
                  }))) : null,
                h('div', { className: 'rm-actions', style: { marginTop: '4px' } },
                  confirmTarget === 'rotate'
                    ? h('span', { className: 'rm-confirm' },
                      tr('rotateConfirm'),
                      h('button', {
                        type: 'button',
                        className: 'rm-btn rm-btn-sm rm-btn-danger',
                        disabled: busy,
                        onClick: function () { callAction('rotate-token', { revokeSessions: true }, tr('rotated')) },
                      }, busy ? tr('rotating') : tr('confirm')),
                      h('button', {
                        type: 'button',
                        className: 'rm-btn rm-btn-sm',
                        onClick: function () { setConfirmTarget(null) },
                      }, tr('cancel')))
                    : h('button', {
                      type: 'button',
                      className: 'rm-btn rm-btn-sm rm-btn-danger',
                      disabled: busy,
                      onClick: function () { setConfirmTarget('rotate') },
                    }, tr('rotateToken'))))),
            h('section', { className: 'rm-card' },
              h('div', { className: 'rm-card-head' },
                h('h2', { className: 'rm-card-title' }, tr('cardQr')),
                h('div', { className: 'rm-tabs' },
                  h('button', {
                    type: 'button',
                    className: 'rm-tab',
                    'aria-selected': qrMode === 'ticket',
                    onClick: function () { setQrMode('ticket') },
                  }, tr('qrModeTicket')),
                  h('button', {
                    type: 'button',
                    className: 'rm-tab',
                    'aria-selected': qrMode === 'token',
                    onClick: function () { setQrMode('token') },
                  }, tr('qrModeToken')))),
              qrMode === 'ticket'
                ? h('div', { className: 'rm-qr-wrap' },
                  qrTicket && qrTicket.qr ? h(QrSvg, { qr: qrTicket.qr, label: tr('qrModeTicket') }) : null,
                  h('p', { className: 'rm-qr-hint' },
                    qrTicket ? fmt(tr('qrExpires'), { time: formatTime(qrTicket.expiresAt) }) + ' · ' + tr('qrHintTicket')
                      : (state === 'running' ? tr('qrHintTicket') : tr('qrUnavailable'))),
                  h('div', { className: 'rm-actions' },
                    h('button', {
                      type: 'button',
                      className: 'rm-btn rm-btn-sm rm-btn-primary',
                      disabled: busy || state !== 'running',
                      onClick: function () { callAction('qr-ticket', { action: 'create' }) },
                    }, qrTicket ? tr('qrRegenerate') : tr('qrGenerate')),
                    qrTicket ? h('button', {
                      type: 'button',
                      className: 'rm-btn rm-btn-sm',
                      disabled: busy,
                      onClick: function () { callAction('qr-ticket', { action: 'cancel' }) },
                    }, tr('qrCancel')) : null))
                : h('div', { className: 'rm-qr-wrap' },
                  tokenQr ? h(QrSvg, { qr: tokenQr, label: tr('qrModeToken') }) : null,
                  h('p', { className: 'rm-qr-hint' }, tokenQr ? tr('qrHintToken') : tr('qrUnavailable'))))),
          h('section', { className: 'rm-card' },
            h('div', { className: 'rm-card-head' },
              h('h2', { className: 'rm-card-title' }, tr('cardDevices')),
              devices.length > 0 ? (
                confirmTarget === 'kick-all'
                  ? h('span', { className: 'rm-confirm' },
                    fmt(tr('kickAllConfirm'), { count: devices.length }),
                    h('button', {
                      type: 'button',
                      className: 'rm-btn rm-btn-sm rm-btn-danger',
                      disabled: busy,
                      onClick: function () { callAction('kick-all', {}, tr('kicked')) },
                    }, tr('confirm')),
                    h('button', {
                      type: 'button',
                      className: 'rm-btn rm-btn-sm',
                      onClick: function () { setConfirmTarget(null) },
                    }, tr('cancel')))
                  : h('button', {
                    type: 'button',
                    className: 'rm-btn rm-btn-sm rm-btn-danger',
                    disabled: busy,
                    onClick: function () { setConfirmTarget('kick-all') },
                  }, tr('kickAll'))
              ) : null),
            devices.length === 0
              ? h('p', { className: 'rm-empty' }, tr('noDevices'))
              : h('div', { className: 'rm-table-wrap' },
                h('table', { className: 'rm-table' },
                  h('thead', null, h('tr', null,
                    h('th', null, tr('deviceColName')),
                    h('th', null, tr('deviceColIp')),
                    h('th', null, tr('deviceColActive')),
                    h('th', null, tr('deviceColAction')))),
                  h('tbody', null, devices.map(function (dev) {
                    var confirmKey = 'kick:' + dev.id
                    return h('tr', { key: dev.id },
                      h('td', null, dev.deviceLabel || dev.id),
                      h('td', null, (dev.ip || 'unknown') + ' · ' + (dev.authMethod === 'qr' ? tr('methodQr') : tr('methodToken'))),
                      h('td', null, String(dev.activeConnections || 0) + ' · ' + formatTime(dev.lastSeenAt)),
                      h('td', null, confirmTarget === confirmKey
                        ? h('span', { className: 'rm-confirm' },
                          fmt(tr('kickConfirm'), { label: dev.deviceLabel || dev.id }),
                          h('button', {
                            type: 'button',
                            className: 'rm-btn rm-btn-sm rm-btn-danger',
                            disabled: busy,
                            onClick: function () { callAction('kick-device', { deviceId: dev.id }, tr('kicked')) },
                          }, tr('confirm')),
                          h('button', {
                            type: 'button',
                            className: 'rm-btn rm-btn-sm',
                            onClick: function () { setConfirmTarget(null) },
                          }, tr('cancel')))
                        : h('button', {
                          type: 'button',
                          className: 'rm-btn rm-btn-sm rm-btn-danger',
                          disabled: busy,
                          onClick: function () { setConfirmTarget(confirmKey) },
                        }, tr('kick'))))
                  }))))))

        var renderFieldRow = function (key, control) {
          return h('div', { key: key, className: 'rm-field-row' },
            h('div', null,
              h('div', { className: 'rm-field-name' }, tr(key)),
              h('div', { className: 'rm-field-desc' }, tr('explain_' + key))),
            h('div', { className: 'rm-field-ctrl' }, control),
            h('div', { className: 'rm-field-fb' }, feedback[key] || ''))
        }

        var currentHost = formVal.host !== undefined ? String(formVal.host) : 'auto'
        var hostOptions = [
          { value: 'auto', label: tr('hostAuto') },
          { value: '0.0.0.0', label: tr('hostAll') },
        ].concat(interfaces.map(function (iface) {
          return { value: iface.address, label: iface.name + ' (' + iface.address + ' · ' + iface.kind + ')' }
        }))
        var hostInOptions = hostOptions.some(function (opt) { return opt.value === currentHost })

        var settingsPanel = h('div', { role: 'tabpanel', style: { display: 'flex', flexDirection: 'column', gap: '16px' } },
          !formSource ? h('div', { className: 'rm-notice' }, tr('formUnavailable')) : null,
          h('section', { className: 'rm-card' },
            h('div', { className: 'rm-card-head' }, h('h2', { className: 'rm-card-title' }, tr('cardVolatile'))),
            renderFieldRow('enabled', h(SwitchButton, {
              checked: formVal.enabled !== undefined ? formVal.enabled === true : (status ? status.enabled === true : true),
              disabled: !formSource,
              labelOn: tr('toggleOn'),
              labelOff: tr('toggleOff'),
              onToggle: function (next) { mutateVolatile('enabled', next) },
            })),
            renderFieldRow('host', h('div', { className: 'rm-field-ctrl' },
              h('select', {
                className: 'rm-select',
                value: hostInOptions ? currentHost : '__custom__',
                disabled: !formSource,
                onChange: function (e) {
                  var v = e.target.value
                  if (v !== '__custom__') mutateVolatile('host', v)
                },
              },
              hostOptions.map(function (opt) { return h('option', { key: opt.value, value: opt.value }, opt.label) }),
              h('option', { value: '__custom__' }, tr('hostCustom'))),
              h('input', {
                className: 'rm-input',
                type: 'text',
                defaultValue: currentHost,
                disabled: !formSource,
                onBlur: function (e) {
                  var v = e.target.value.trim()
                  if (v && v !== currentHost) mutateVolatile('host', v)
                },
              }))),
            renderFieldRow('port', h('input', {
              className: 'rm-input',
              type: 'number',
              min: 0,
              max: 65535,
              defaultValue: formVal.port !== undefined ? String(formVal.port) : '3890',
              disabled: !formSource,
              onBlur: function (e) {
                var n = Number(e.target.value)
                if (Number.isInteger(n) && n >= 0 && n <= 65535) mutateVolatile('port', n)
              },
            })),
            renderFieldRow('cookieMaxAgeDays', h('input', {
              className: 'rm-input',
              type: 'number',
              min: 1,
              max: 365,
              defaultValue: formVal.cookieMaxAgeDays !== undefined ? String(formVal.cookieMaxAgeDays) : '30',
              disabled: !formSource,
              onBlur: function (e) {
                var n = Number(e.target.value)
                if (Number.isInteger(n) && n >= 1 && n <= 365) mutateVolatile('cookieMaxAgeDays', n)
              },
            })),
            renderFieldRow('qrTicketTtlMs', h('input', {
              className: 'rm-input',
              type: 'number',
              min: 15000,
              max: 600000,
              step: 5000,
              defaultValue: formVal.qrTicketTtlMs !== undefined ? String(formVal.qrTicketTtlMs) : '120000',
              disabled: !formSource,
              onBlur: function (e) {
                var n = Number(e.target.value)
                if (Number.isInteger(n) && n >= 15000 && n <= 600000) mutateVolatile('qrTicketTtlMs', n)
              },
            })),
            renderFieldRow('printStartupQr', h(SwitchButton, {
              checked: formVal.printStartupQr !== false,
              disabled: !formSource,
              labelOn: tr('toggleOn'),
              labelOff: tr('toggleOff'),
              onToggle: function (next) { mutateVolatile('printStartupQr', next) },
            })),
            renderFieldRow('navbarEntry', h('select', {
              className: 'rm-select',
              value: formVal.navbarEntry || 'auto',
              disabled: !formSource,
              onChange: function (e) { mutateVolatile('navbarEntry', e.target.value) },
            },
            h('option', { value: 'auto' }, tr('navAuto')),
            h('option', { value: 'show' }, tr('navShow')),
            h('option', { value: 'hide' }, tr('navHide')))),
            renderFieldRow('tlsMode', h('select', {
              className: 'rm-select',
              value: formVal.tlsMode || (status && status.tlsMode) || 'off',
              disabled: !formSource,
              onChange: function (e) { mutateVolatile('tlsMode', e.target.value) },
            },
            h('option', { value: 'off' }, tr('tlsOff')),
            h('option', { value: 'self-signed' }, tr('tlsSelfSigned')),
            h('option', { value: 'custom' }, tr('tlsCustom'))))),
          h('section', { className: 'rm-card' },
            h('div', { className: 'rm-card-head' }, h('h2', { className: 'rm-card-title' }, tr('cardIdentity'))),
            renderFieldRow('upstreamMode', h('div', { className: 'rm-field-ctrl-row' },
              h('select', {
                className: 'rm-select',
                value: idDraft.upstreamMode || (status && status.configuredMode) || 'auto',
                onChange: function (e) {
                  var v = e.target.value
                  setIdDraft(function (prev) { return Object.assign({}, prev, { upstreamMode: v }) })
                },
              },
              h('option', { value: 'auto' }, 'auto'),
              h('option', { value: 'in-process' }, 'in-process'),
              h('option', { value: 'managed-web' }, 'managed-web')),
              h('button', {
                type: 'button',
                className: 'rm-btn rm-btn-sm rm-btn-primary',
                onClick: function () { saveIdentity('upstreamMode') },
              }, tr('save')))),
            renderFieldRow('upstreamProfile', h('div', { className: 'rm-field-ctrl-row' },
              h('input', {
                className: 'rm-input',
                type: 'text',
                value: idDraft.upstreamProfile !== undefined ? idDraft.upstreamProfile : ((status && status.upstreamProfile) || 'web'),
                onChange: function (e) {
                  var v = e.target.value
                  setIdDraft(function (prev) { return Object.assign({}, prev, { upstreamProfile: v }) })
                },
              }),
              h('button', {
                type: 'button',
                className: 'rm-btn rm-btn-sm rm-btn-primary',
                onClick: function () { saveIdentity('upstreamProfile') },
              }, tr('save')))),
            renderFieldRow('dshBin', h('div', { className: 'rm-field-ctrl-row' },
              h('input', {
                className: 'rm-input',
                type: 'text',
                value: idDraft.dshBin !== undefined ? idDraft.dshBin : 'dsh',
                onChange: function (e) {
                  var v = e.target.value
                  setIdDraft(function (prev) { return Object.assign({}, prev, { dshBin: v }) })
                },
              }),
              h('button', {
                type: 'button',
                className: 'rm-btn rm-btn-sm rm-btn-primary',
                onClick: function () { saveIdentity('dshBin') },
              }, tr('save')))),
            renderFieldRow('tlsCert', h('div', { className: 'rm-field-ctrl-row' },
              h('input', {
                className: 'rm-input',
                type: 'text',
                value: idDraft.tlsCert !== undefined ? idDraft.tlsCert : '',
                placeholder: '/path/to/fullchain.pem',
                onChange: function (e) {
                  var v = e.target.value
                  setIdDraft(function (prev) { return Object.assign({}, prev, { tlsCert: v }) })
                },
              }),
              h('button', {
                type: 'button',
                className: 'rm-btn rm-btn-sm rm-btn-primary',
                onClick: function () { saveIdentity('tlsCert') },
              }, tr('save')))),
            renderFieldRow('tlsKey', h('div', { className: 'rm-field-ctrl-row' },
              h('input', {
                className: 'rm-input',
                type: 'text',
                value: idDraft.tlsKey !== undefined ? idDraft.tlsKey : '',
                placeholder: '/path/to/privkey.pem',
                onChange: function (e) {
                  var v = e.target.value
                  setIdDraft(function (prev) { return Object.assign({}, prev, { tlsKey: v }) })
                },
              }),
              h('button', {
                type: 'button',
                className: 'rm-btn rm-btn-sm rm-btn-primary',
                onClick: function () { saveIdentity('tlsKey') },
              }, tr('save'))))))

        return h('div', {
          className: standalone ? 'rm-page rm-page-standalone' : 'rm-page rm-row',
          'data-host': standalone ? 'main' : 'row',
        },
        topbar,
        h('div', { className: 'rm-content' },
          activeTab === 'conn' ? connPanel : settingsPanel))
      }

      function RowPage(props) {
        if (props && props.view === 'summary') {
          return summaryText(props.t, props.status)
        }
        try {
          return h(PageBody, props || {})
        } catch {
          return h('div', { className: 'rm-page rm-row' },
            h('div', { className: 'rm-notice rm-notice-err' }, safeT(props && props.t, 'sectionUnavailable')))
        }
      }

      var inject = ['slots', 'locale', 'connection']

      function apply(ctx) {
        var t = ctx.locale.bind(NS)
        // Effect 1: i18n dictionaries.
        ctx.effect(function () {
          return ctx.locale.register(NS, { zh: zh, en: en })
        }, PACKAGE + ': dictionaries')

        // Effect 2: scoped stylesheet.
        ctx.effect(function () {
          var doc = globalThis.document
          if (doc === undefined) return
          var style = doc.createElement('style')
          style.dataset.plugin = PACKAGE
          style.textContent = CSS
          doc.head.append(style)
          return function () { style.remove() }
        }, PACKAGE + ': panel style')

        var rpc = function (endpoint, payload) {
          var connection = ctx.connection
          if (connection === undefined || !connection.rpc || typeof connection.rpc.call !== 'function') {
            return Promise.reject(new Error('ctx.connection.rpc is unavailable in this deployment'))
          }
          return Promise.resolve(connection.rpc.call('/api', RPC_NAMESPACE + '/' + endpoint, payload || {})).then(function (result) {
            if (!result || result.ok === undefined || result.ok === false) {
              throw new Error(messageOf(result && result.error) || (endpoint + ' was refused'))
            }
            return result.value
          })
        }

        var actions = { t: t, rpc: rpc }

        ctx.slots.inject('plugins.row.config', function () {
          return ctx.slots.register({
            name: 'plugins.row.config',
            key: ROW_KEY,
            locale: NS,
            inject: function () { return actions },
          }, RowPage)
        })

        var formListeners = new Set()
        var formSource
        var setFormSource = function (next) {
          formSource = next
          formListeners.forEach(function (listener) {
            try { listener() } catch { /* contained */ }
          })
        }
        var readForms = function (forms) {
          try { return forms && typeof forms.get === 'function' ? forms.get(PANEL_ID) : undefined }
          catch { return undefined }
        }
        setFormSource(readForms(typeof ctx.get === 'function' ? ctx.get('configForms') : ctx.configForms))
        if (typeof ctx.inject === 'function') {
          ctx.inject(['configForms'], function (formsCtx) {
            setFormSource(readForms(formsCtx.configForms))
            return function () { setFormSource(undefined) }
          })
        }
        var formSourceFace = {
          getSnapshot: function () { return readSnapshot(formSource) },
          subscribe: function (listener) {
            formListeners.add(listener)
            var off = formSource && typeof formSource.subscribe === 'function'
              ? formSource.subscribe(listener)
              : undefined
            return function () {
              formListeners.delete(listener)
              if (typeof off === 'function') off()
            }
          },
          mutate: function (ops, revision) {
            if (!formSource || typeof formSource.mutate !== 'function') return Promise.resolve(false)
            return formSource.mutate(ops, revision)
          },
        }

        ctx.slots.inject('plugins.bundle.config', function () {
          return ctx.slots.register({
            name: 'plugins.bundle.config',
            key: PACKAGE,
            locale: NS,
            inject: function () { return Object.assign({}, actions, { formSource: formSourceFace }) },
          }, RowPage)
        })

        ctx.slots.inject('main', function () {
          return ctx.slots.register({
            name: 'main',
            key: PANEL_ID,
            locale: NS,
            inject: function () { return Object.assign({}, actions, { formSource: formSourceFace, standalone: true }) },
          }, RowPage)
        })

        // Effect 3: sidebar shortcut entry (always visible unless navbarEntry === 'hide').
        ctx.effect(function () {
          var dispose = null
          var registerSidebar = function () {
            var inner
            var outer = ctx.slots.inject('sidebar.panellist', function () {
              inner = ctx.slots.register({
                name: 'sidebar.panellist',
                id: PANEL_ID,
                order: 25,
                label: function () { return t('panel') },
                locale: NS,
              }, PanelIcon)
              return inner
            })
            return function () {
              [outer, inner].forEach(function (fn) {
                if (typeof fn === 'function') {
                  try { fn() } catch { /* contained */ }
                }
              })
            }
          }
          var evaluate = function () {
            var navbarEntry = 'auto'
            try {
              var snap = readSnapshot(formSourceFace)
              navbarEntry = (snap && snap.value && snap.value.navbarEntry) || 'auto'
            } catch {
              navbarEntry = 'auto'
            }
            var want = navbarEntry !== 'hide'
            if (want && dispose === null) {
              dispose = registerSidebar()
            } else if (!want && dispose !== null) {
              dispose()
              dispose = null
            }
          }
          evaluate()
          var unsubscribe
          try {
            unsubscribe = formSourceFace.subscribe(function () { evaluate() })
          } catch {
            unsubscribe = undefined
          }
          return function () {
            if (typeof unsubscribe === 'function') unsubscribe()
            if (dispose !== null) {
              dispose()
              dispose = null
            }
          }
        }, PACKAGE + ': sidebar entry')
      }

      return { inject: inject, apply: apply }
    },
  })
})()
