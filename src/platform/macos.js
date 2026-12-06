'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');

const STATE_FILE = '/var/tmp/vpn-split-routes.txt';

function shEscape(str) {
  return `'${String(str ?? '').replace(/'/g, `'\\''`)}'`;
}

function shArray(arr) {
  return `(${(arr || []).map((item) => shEscape(item)).join(' ')})`;
}

function execCmd(cmd, args = [], timeout = 10000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, maxBuffer: 2 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        code: err ? err.code || 1 : 0,
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
      });
    });
  });
}

function isRoot() {
  return typeof process.getuid === 'function' && process.getuid() === 0;
}

function buildMacScript(mode, config, realUser) {
  const mac = config.macos || {};
  const enabledTargets = (config.targets || [])
    .filter((t) => t && t.enabled !== false && t.value)
    .map((t) => t.value);
  const dnsSuffixes = config.vpnDnsSuffixes || [];

  return `#!/bin/bash
set -u
export PATH="/usr/sbin:/sbin:/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin:$PATH"

VPN_NAME=${shEscape(mac.vpnName || '')}
VPN_USER=${shEscape(mac.vpnUser || '')}
VPN_PASS=${shEscape(mac.vpnPass || '')}
VPN_SECRET=${shEscape(mac.vpnSecret || '')}
VPN_IFACE=${shEscape(mac.vpnIface || '')}
VPN_DNS=${shEscape(mac.vpnDns || '')}
VPN_TARGETS=${shArray(enabledTargets)}
VPN_DNS_SUFFIXES=${shArray(dnsSuffixes)}
PREFER_WIRED=${config.preferWired ? '1' : '0'}
WAIT_SECONDS=${Number(config.waitSeconds || 45)}
REAL_USER=${shEscape(realUser)}

STATE_FILE=${shEscape(STATE_FILE)}
TAG="# VPN-Split"
MODE=${shEscape(mode)}

log()  { printf '[*] %s\\n' "$*"; }
ok()   { printf '[OK] %s\\n' "$*"; }
warn() { printf '[!] %s\\n' "$*"; }
die()  { printf '[X] %s\\n' "$*"; exit 1; }

nc() {
  if [ -n "\${REAL_USER}" ] && [ "\${REAL_USER}" != "root" ]; then
    sudo -u "\${REAL_USER}" scutil --nc "$@"
  else
    scutil --nc "$@"
  fi
}
nc_status() { nc status "\${VPN_NAME}" 2>/dev/null | head -1; }

pick_physical() {
    local first="" wired="" wifi="" port dev gw
    while IFS='|' read -r port dev; do
        [ -z "\${dev}" ] && continue
        ifconfig "\${dev}" 2>/dev/null | grep -q 'status: active' || continue
        gw="$(ipconfig getoption "\${dev}" router 2>/dev/null || true)"
        [ -z "\${gw}" ] && gw="$(route -n get -ifscope "\${dev}" default 2>/dev/null | awk '/gateway:/{print $2}')"
        [ -z "\${gw}" ] && continue
        [ -z "\${first}" ] && first="\${dev}|\${gw}"
        case "\${port}" in
            Wi-Fi|AirPort) [ -z "\${wifi}" ] && wifi="\${dev}|\${gw}" ;;
            *)             [ -z "\${wired}" ] && wired="\${dev}|\${gw}" ;;
        esac
    done < <(networksetup -listnetworkserviceorder | sed -n 's/^(Hardware Port: \\(.*\\), Device: \\(.*\\))$/\\1|\\2/p')

    if [ "\${PREFER_WIRED}" = "1" ]; then
        if [ -n "\${wired}" ]; then echo "\${wired}"; else echo "\${wifi}"; fi
    else
        echo "\${first}"
    fi
}

nc_vpn_ip()  { nc status "\${VPN_NAME}" 2>/dev/null | awk '/IPv4 :/{f=1} f&&/Addresses :/{a=1;next} a&&/0 :/{print $3; exit}'; }
nc_vpn_dns() { nc status "\${VPN_NAME}" 2>/dev/null | awk '/DNS :/{f=1} f&&/ServerAddresses :/{a=1;next} a&&/0 :/{print $3; exit}'; }

iface_of_ip() {
    ifconfig 2>/dev/null | awk -v ip="$1" '/^[a-z0-9]+:/{sub(":","",$1); i=$1} $1=="inet" && $2==ip {print i; exit}'
}

is_physical() { case "$1" in en*|bridge*|awdl*|llw*) return 0 ;; *) return 1 ;; esac; }

detect_vpn_iface() {
    local i last="" vip
    if [ -n "\${VPN_IFACE}" ]; then
        ifconfig "\${VPN_IFACE}" 2>/dev/null | grep -q 'inet [0-9]' && echo "\${VPN_IFACE}"
        return
    fi
    if [ -n "\${VPN_NAME}" ]; then
        vip="$(nc_vpn_ip)"
        if [ -n "\${vip}" ]; then
            i="$(iface_of_ip "\${vip}")"
            if [ -n "\${i}" ]; then echo "\${i}"; return; fi
        fi
        i="$(nc status "\${VPN_NAME}" 2>/dev/null | awk '/InterfaceName/{print $3; exit}')"
        if [ -n "\${i}" ] && ! is_physical "\${i}"; then echo "\${i}"; return; fi
    fi
    for i in $(ifconfig -l); do
        case "\${i}" in
            utun*|ppp*|ipsec*) ifconfig "\${i}" 2>/dev/null | grep -q 'inet [0-9]' && last="\${i}" ;;
        esac
    done
    echo "\${last}"
}

detect_vpn_dns() {
    local d
    if [ -n "\${VPN_DNS}" ]; then echo "\${VPN_DNS}"; return; fi
    if [ -n "\${VPN_NAME}" ]; then
        d="$(nc_vpn_dns)"
        if [ -n "\${d}" ]; then echo "\${d}"; return; fi
    fi
    is_physical "\${VIF}" && return
    scutil --dns 2>/dev/null | awk -v ifc="(\${VIF})" '
        /^resolver #/       { ns="" }
        /nameserver\\[0\\]/   { ns=$3 }
        /if_index/ && index($0, ifc) && ns != "" { print ns; exit }'
}

resolve_host() {
    local h="$1" ips=""
    if [ -n "\${VDNS:-}" ]; then
        ips="$(dig +short +time=2 +tries=1 A "\${h}" @"\${VDNS}" 2>/dev/null | grep -E '^[0-9]+(\\.[0-9]+){3}$' || true)"
    fi
    [ -z "\${ips}" ] && ips="$(dig +short +time=2 +tries=1 A "\${h}" 2>/dev/null | grep -E '^[0-9]+(\\.[0-9]+){3}$' || true)"
    [ -z "\${ips}" ] && ips="$(dscacheutil -q host -a name "\${h}" 2>/dev/null | awk '/ip_address:/{print $2}' | grep -E '^[0-9]+(\\.[0-9]+){3}$' || true)"
    echo "\${ips}"
}

remove_split() {
    local p ifc f
    if [ -f "\${STATE_FILE}" ]; then
        while read -r p ifc; do
            [ -n "\${p}" ] && route -n delete -net "\${p}" -interface "\${ifc}" >/dev/null 2>&1 || true
        done < "\${STATE_FILE}"
        rm -f "\${STATE_FILE}"
    fi
    if [ -d /etc/resolver ]; then
        for f in /etc/resolver/*; do
            [ -f "\${f}" ] && grep -q "^\${TAG}" "\${f}" && rm -f "\${f}" || true
        done
    fi
    dscacheutil -flushcache 2>/dev/null || true
    killall -HUP mDNSResponder 2>/dev/null || true
}

do_disconnect() {
    log "移除分流路由與 DNS 規則..."
    remove_split
    if [ -n "\${VPN_NAME}" ] && nc list 2>/dev/null | grep -q "\\"\${VPN_NAME}\\""; then
        nc stop "\${VPN_NAME}" >/dev/null 2>&1 && log "已中斷 \${VPN_NAME}" || true
    else
        log "第三方 VPN 請用該軟體自行中斷"
    fi
    ok "已完成中斷與路由還原"
}

do_connect() {
    remove_split

    local phys PDEV PGW
    phys="$(pick_physical)"
    [ -z "\${phys}" ] && die "找不到可用的有線或 Wi-Fi 網路"
    PDEV="\${phys%%|*}"; PGW="\${phys##*|}"
    ok "一般流量使用：\${PDEV}（閘道 \${PGW}）"

    if [ -n "\${VPN_NAME}" ]; then
        nc list 2>/dev/null | grep -q "\\"\${VPN_NAME}\\"" || die "找不到 VPN 服務「\${VPN_NAME}」（請執行診斷確認名稱）"
        if [ "$(nc_status)" != "Connected" ]; then
            log "連線 VPN：\${VPN_NAME}"
            local args=()
            [ -n "\${VPN_USER}" ]   && args+=(--user "\${VPN_USER}")
            [ -n "\${VPN_PASS}" ]   && args+=(--password "\${VPN_PASS}")
            [ -n "\${VPN_SECRET}" ] && args+=(--secret "\${VPN_SECRET}")
            nc start "\${VPN_NAME}" "\${args[@]}" || die "VPN 啟動失敗"
            local i=0
            while [ "$(nc_status)" != "Connected" ] && [ \${i} -lt "\${WAIT_SECONDS}" ]; do sleep 1; i=$((i+1)); done
            [ "$(nc_status)" = "Connected" ] || die "逾時：VPN 沒有連上（狀態：$(nc_status)）"
        else
            log "\${VPN_NAME} 已連線"
        fi
    else
        log "第三方 VPN 模式：請確認 VPN 軟體已連線，正在偵測 VPN 介面..."
    fi

    VIF=""
    local i=0
    while [ -z "\${VIF}" ] && [ \${i} -lt "\${WAIT_SECONDS}" ]; do
        VIF="$(detect_vpn_iface)"
        [ -z "\${VIF}" ] && { sleep 1; i=$((i+1)); }
    done
    [ -z "\${VIF}" ] && die "逾時：偵測不到 VPN 介面，請先連線 VPN 或執行診斷檢查介面名稱"
    if is_physical "\${VIF}" || [ "\${VIF}" = "\${PDEV}" ]; then
        die "偵測到的 VPN 介面 \${VIF} 是實體網卡，已中止（未加入任何路由）"
    fi
    sleep 2
    ok "VPN 介面：\${VIF}（$(ifconfig "\${VIF}" | awk '/inet /{print $2; exit}')）"

    route -n delete -net 0.0.0.0/1   -interface "\${VIF}" >/dev/null 2>&1 || true
    route -n delete -net 128.0.0.0/1 -interface "\${VIF}" >/dev/null 2>&1 || true
    local cur n=0
    cur="$(route -n get default 2>/dev/null | awk '/interface:/{print $2}')"
    if [ "\${cur}" != "\${PDEV}" ]; then
        [ "\${cur}" = "\${VIF}" ] && warn "移除 VPN 上的預設路由（其他流量改走 \${PDEV}）"
        while [ "\${cur}" != "\${PDEV}" ] && [ \${n} -lt 3 ]; do
            route -n delete default >/dev/null 2>&1 || true
            route -n add default "\${PGW}" >/dev/null 2>&1 || true
            cur="$(route -n get default 2>/dev/null | awk '/interface:/{print $2}')"
            n=$((n+1))
        done
        [ "\${cur}" = "\${PDEV}" ] && ok "預設路由 -> \${PDEV} (\${PGW})" || warn "預設路由目前為 \${cur}，未能改到 \${PDEV}"
    fi

    VDNS="$(detect_vpn_dns || true)"
    [ -n "\${VDNS}" ] && log "VPN DNS：\${VDNS}"

    local prefixes=() t h ip
    if [ \${#VPN_TARGETS[@]} -gt 0 ]; then
      for t in "\${VPN_TARGETS[@]}"; do
          t="$(echo "\${t}" | tr -d '[:space:]')"
          [ -z "\${t}" ] && continue
          if echo "\${t}" | grep -Eq '^[0-9]+(\\.[0-9]+){3}(/[0-9]+)?$'; then
              case "\${t}" in */*) ;; *) t="\${t}/32" ;; esac
              prefixes+=("\${t}"); continue
          fi
          h="$(echo "\${t}" | sed -E 's|^[a-zA-Z][a-zA-Z0-9+.-]*://||; s|[/:?#].*$||')"
          local ips; ips="$(resolve_host "\${h}")"
          if [ -n "\${ips}" ]; then
              log "\${h} -> $(echo \${ips} | tr ' ' ',')"
              for ip in \${ips}; do prefixes+=("\${ip}/32"); done
          else
              warn "無法解析 \${h}，略過"
          fi
      done
    fi
    [ -n "\${VDNS}" ] && prefixes+=("\${VDNS}/32")

    : > "\${STATE_FILE}"
    local count=0 p
    if [ \${#prefixes[@]} -gt 0 ]; then
      for p in $(printf '%s\\n' "\${prefixes[@]}" | sort -u); do
          route -n delete -net "\${p}" >/dev/null 2>&1 || true
          if route -n add -net "\${p}" -interface "\${VIF}" >/dev/null 2>&1; then
              ok "\${p} -> VPN (\${VIF})"
              echo "\${p} \${VIF}" >> "\${STATE_FILE}"
              count=$((count+1))
          else
              warn "\${p} 新增失敗"
          fi
      done
    fi

    if [ \${#VPN_DNS_SUFFIXES[@]} -gt 0 ]; then
        if [ -n "\${VDNS}" ]; then
            mkdir -p /etc/resolver
            local s
            for s in "\${VPN_DNS_SUFFIXES[@]}"; do
                s="\${s#.}"
                printf '%s\\nnameserver %s\\n' "\${TAG}" "\${VDNS}" > "/etc/resolver/\${s}"
                ok "DNS \${s} -> \${VDNS}"
            done
        else
            warn "偵測不到 VPN DNS，請在設定中填入自訂 VPN DNS"
        fi
    fi
    dscacheutil -flushcache 2>/dev/null || true
    killall -HUP mDNSResponder 2>/dev/null || true

    ok "完成：\${count} 條路由走 VPN，其餘流量走 \${PDEV}"
}

case "\${MODE}" in
    disconnect|off|clean) do_disconnect ;;
    *)                    do_connect ;;
esac
`;
}

async function getStatus(config) {
  const mac = config.macos || {};
  const routes = [];
  try {
    if (fs.existsSync(STATE_FILE)) {
      const lines = fs.readFileSync(STATE_FILE, 'utf8').split(/\r?\n/);
      for (const line of lines) {
        const parts = line.trim().split(/\s+/);
        if (parts.length >= 2) {
          routes.push({ prefix: parts[0], iface: parts[1] });
        }
      }
    }
  } catch {
    // 略過讀取錯誤
  }

  let vpnServiceStatus = '未知';
  if (mac.vpnName) {
    const res = await execCmd('scutil', ['--nc', 'status', mac.vpnName], 5000);
    vpnServiceStatus = (res.stdout.split(/\r?\n/)[0] || '').trim() || '未找到服務';
  } else {
    vpnServiceStatus = '第三方 VPN 模式';
  }

  const ncList = await execCmd('scutil', ['--nc', 'list'], 5000);
  const availableVpns = [];
  for (const line of ncList.stdout.split(/\r?\n/)) {
    const m = line.match(/"([^"]+)"/);
    if (m) availableVpns.push(m[1]);
  }

  return {
    platform: 'darwin',
    platformLabel: 'macOS',
    isAdmin: isRoot(),
    canElevatePrompt: true,
    vpnName: mac.vpnName || '',
    vpnServiceStatus,
    availableVpns,
    activeRoutesCount: routes.length,
    activeRoutes: routes,
  };
}

async function runDiagnostics(config, onLog) {
  const mac = config.macos || {};
  const sections = [];

  onLog('info', '開始收集 macOS 網路診斷資訊...');
  const ncList = await execCmd('scutil', ['--nc', 'list']);
  sections.push(`===== scutil --nc list =====\n${ncList.stdout.trim() || '(無)'}`);

  if (mac.vpnName) {
    const ncStat = await execCmd('scutil', ['--nc', 'status', mac.vpnName]);
    sections.push(`===== scutil --nc status ${mac.vpnName} =====\n${ncStat.stdout.trim() || '(無)'}`);
  }

  const ifcfg = await execCmd('ifconfig', []);
  const ifaceSummary = [];
  let currentIface = '';
  for (const line of ifcfg.stdout.split(/\r?\n/)) {
    const header = line.match(/^([a-z0-9]+):/);
    if (header) currentIface = header[1];
    const inet = line.match(/^\s+inet\s+(\d+\.\d+\.\d+\.\d+)/);
    if (inet && currentIface) ifaceSummary.push(`${currentIface}: ${inet[1]}`);
  }
  sections.push(`===== 介面與 IPv4 =====\n${ifaceSummary.join('\n') || '(無)'}`);

  const routeTable = await execCmd('netstat', ['-rn', '-f', 'inet']);
  sections.push(`===== IPv4 路由表 =====\n${routeTable.stdout.trim()}`);

  const dnsOut = await execCmd('scutil', ['--dns']);
  const dnsFiltered = dnsOut.stdout
    .split(/\r?\n/)
    .filter((l) => /resolver #|nameserver|if_index|domain/.test(l))
    .slice(0, 40)
    .join('\n');
  sections.push(`===== DNS =====\n${dnsFiltered || '(無)'}`);

  let stateText = '(無)';
  try {
    if (fs.existsSync(STATE_FILE)) {
      stateText = fs.readFileSync(STATE_FILE, 'utf8').trim() || '(無)';
    }
  } catch {
    stateText = '(無法讀取)';
  }
  sections.push(`===== 分流狀態檔 (${STATE_FILE}) =====\n${stateText}`);

  const report = sections.join('\n\n');
  onLog('ok', 'macOS 網路診斷完成');
  return { ok: true, report };
}

function emitParsedLine(line, onLog) {
  const text = String(line || '').trim();
  if (!text) return;
  if (text.startsWith('[OK]')) onLog('ok', text.replace(/^\[OK\]\s*/, ''));
  else if (text.startsWith('[!]')) onLog('warn', text.replace(/^\[!\]\s*/, ''));
  else if (text.startsWith('[X]')) onLog('error', text.replace(/^\[X\]\s*/, ''));
  else if (text.startsWith('[*]')) onLog('info', text.replace(/^\[\*\]\s*/, ''));
  else onLog('info', text);
}

async function runAction(mode, config, onLog) {
  if (mode === 'diag') {
    return runDiagnostics(config, onLog);
  }

  const realUser = process.env.SUDO_USER || os.userInfo().username || '';
  const scriptContent = buildMacScript(mode, config, realUser);
  const tmpFile = path.join(os.tmpdir(), `vpn-split-${crypto.randomBytes(6).toString('hex')}.sh`);
  fs.writeFileSync(tmpFile, scriptContent, { mode: 0o700 });

  const cleanup = () => {
    try {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    } catch {
      // 略過
    }
  };

  if (isRoot()) {
    onLog('info', `以管理者權限執行 macOS ${mode} 作業...`);
    return new Promise((resolve) => {
      const child = spawn('/bin/bash', [tmpFile], { stdio: ['ignore', 'pipe', 'pipe'] });
      let buf = '';
      child.stdout.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() || '';
        lines.forEach((l) => emitParsedLine(l, onLog));
      });
      child.stderr.on('data', (chunk) => {
        chunk
          .toString('utf8')
          .split(/\r?\n/)
          .filter(Boolean)
          .forEach((l) => onLog('warn', l));
      });
      child.on('close', (code) => {
        if (buf.trim()) emitParsedLine(buf, onLog);
        cleanup();
        resolve({ ok: code === 0, code });
      });
      child.on('error', (err) => {
        cleanup();
        onLog('error', `執行失敗：${err.message}`);
        resolve({ ok: false, error: err.message });
      });
    });
  }

  // 非 root 時透過 macOS 原生管理者授權對話框執行
  onLog('info', '正在請求 macOS 管理者權限（請於系統視窗輸入密碼或使用 Touch ID）...');
  const appleScript = `do shell script "/bin/bash " & quoted form of "${tmpFile}" with administrator privileges`;

  return new Promise((resolve) => {
    execFile('osascript', ['-e', appleScript], { maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      cleanup();
      const outText = String(stdout || '');
      outText
        .split(/\r?\n|\r/)
        .filter(Boolean)
        .forEach((l) => emitParsedLine(l, onLog));

      if (err) {
        const errMsg = String(stderr || err.message || '').trim();
        if (/User canceled|-128/i.test(errMsg)) {
          onLog('warn', '使用者已取消管理者授權');
        } else if (errMsg) {
          errMsg
            .split(/\r?\n|\r/)
            .filter(Boolean)
            .forEach((l) => emitParsedLine(l, onLog));
        }
        resolve({ ok: false, error: errMsg || '執行失敗' });
        return;
      }
      resolve({ ok: true, code: 0 });
    });
  });
}

module.exports = {
  getStatus,
  runAction,
  runDiagnostics,
  buildMacScript,
};
