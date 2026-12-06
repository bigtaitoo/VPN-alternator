'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');

const STATE_FILE = path.join(process.env.ProgramData || 'C:\\ProgramData', 'vpn-split-routes.txt');

function psEscape(str) {
  return `'${String(str ?? '').replace(/'/g, "''")}'`;
}

function psArray(arr) {
  if (!arr || arr.length === 0) return '@()';
  return `@(${arr.map((item) => psEscape(item)).join(', ')})`;
}

function execPowerShell(script, timeout = 15000) {
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { timeout, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          code: err ? err.code || 1 : 0,
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
        });
      }
    );
  });
}

async function checkIsAdmin() {
  const res = await execPowerShell(
    '([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)',
    5000
  );
  return res.ok && /true/i.test(res.stdout);
}

function buildWindowsScript(mode, config) {
  const win = config.windows || {};
  const enabledTargets = (config.targets || [])
    .filter((t) => t && t.enabled !== false && t.value)
    .map((t) => t.value);
  const dnsSuffixes = config.vpnDnsSuffixes || [];

  return `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = 'Stop'

$VpnName = ${psEscape(win.vpnName || '')}
$VpnUser = ${psEscape(win.vpnUser || '')}
$VpnPass = ${psEscape(win.vpnPass || '')}
$VpnAdapterKeyword = ${psEscape(win.vpnAdapterKeyword || '')}
$VpnTargets = ${psArray(enabledTargets)}
$VpnDnsSuffixes = ${psArray(dnsSuffixes)}
$PreferWired = ${config.preferWired ? '$true' : '$false'}
$WiredMetric = ${Number(win.wiredMetric || 10)}
$WifiMetric = ${Number(win.wifiMetric || 50)}
$WaitSeconds = ${Number(config.waitSeconds || 45)}

$StateFile = Join-Path $env:ProgramData 'vpn-split-routes.txt'
$Tag  = 'VPN-Split'
$Mode = ${psEscape(mode)}.ToLower()

function Info($m) { Write-Output "[*] $m" }
function Ok($m)   { Write-Output "[OK] $m" }
function Warn($m) { Write-Output "[!] $m" }

function Get-BuiltinVpn {
    if (-not $VpnName) { return $null }
    $c = Get-VpnConnection -Name $VpnName -ErrorAction SilentlyContinue
    if ($c) { return @{ Conn = $c; AllUser = $false } }
    $c = Get-VpnConnection -Name $VpnName -AllUserConnection -ErrorAction SilentlyContinue
    if ($c) { return @{ Conn = $c; AllUser = $true } }
    return $null
}

$KnownVpnPatterns = 'Fortinet|FortiClient|Cisco|AnyConnect|Secure Client|TAP-Windows|OpenVPN|WireGuard|Wintun|PANGP|GlobalProtect|Palo Alto|SonicWall|Juniper|Pulse|Ivanti|Check Point|WatchGuard|Sophos|Array Networks|Zscaler|Forcepoint|NetExtender|Shrew'

function Get-PhysicalIfIndexes {
    @(Get-NetAdapter -Physical -ErrorAction SilentlyContinue | Where-Object {
        $_.InterfaceDescription -notmatch $KnownVpnPatterns } | Select-Object -ExpandProperty ifIndex)
}

function Get-VpnIfIndex {
    $phys = Get-PhysicalIfIndexes
    $up = @(Get-NetAdapter -IncludeHidden -ErrorAction SilentlyContinue | Where-Object {
              $_.Status -eq 'Up' -and $phys -notcontains $_.ifIndex -and
              (Get-NetIPAddress -InterfaceIndex $_.ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue) })
    if ($VpnAdapterKeyword) {
        $a = $up | Where-Object { $_.Name -like "*$VpnAdapterKeyword*" -or $_.InterfaceDescription -like "*$VpnAdapterKeyword*" } |
             Select-Object -First 1
        if ($a) { return $a.ifIndex }
    } elseif (-not $VpnName) {
        $a = $up | Where-Object { $_.Name -match $KnownVpnPatterns -or $_.InterfaceDescription -match $KnownVpnPatterns } |
             Select-Object -First 1
        if ($a) { return $a.ifIndex }
    }
    if ($VpnName) {
        $i = Get-NetIPInterface -InterfaceAlias $VpnName -AddressFamily IPv4 -ErrorAction SilentlyContinue |
             Where-Object { $_.ConnectionState -eq 'Connected' } | Select-Object -First 1
        if ($i) { return $i.InterfaceIndex }
    }
    return $null
}

function Remove-SplitRoutes {
    if (Test-Path $StateFile) {
        foreach ($line in Get-Content $StateFile) {
            $p = $line.Split(',')
            if ($p.Count -eq 2) {
                Remove-NetRoute -DestinationPrefix $p[0] -InterfaceIndex $p[1] -Confirm:$false -ErrorAction SilentlyContinue
            }
        }
        Remove-Item $StateFile -Force -ErrorAction SilentlyContinue
    }
    Get-DnsClientNrptRule -ErrorAction SilentlyContinue | Where-Object { $_.Comment -eq $Tag } |
        ForEach-Object { Remove-DnsClientNrptRule -Name $_.Name -Force -ErrorAction SilentlyContinue }
}

function Resolve-Targets($vpnDns) {
    $out = @()
    foreach ($t in $VpnTargets) {
        $t = "$t".Trim()
        if (-not $t) { continue }
        if ($t -match '^\\d{1,3}(\\.\\d{1,3}){3}(/\\d{1,2})?$') {
            if ($t -notmatch '/') { $t = "$t/32" }
            $out += $t; continue
        }
        $h = $t -replace '^[a-zA-Z][a-zA-Z0-9+.-]*://', '' -replace '[/:?#].*$', ''
        $ips = @()
        foreach ($srv in (@($vpnDns) + @($null))) {
            try {
                if ($srv) { $r = Resolve-DnsName $h -Type A -DnsOnly -Server $srv -QuickTimeout -ErrorAction Stop }
                else      { $r = Resolve-DnsName $h -Type A -DnsOnly -ErrorAction Stop }
                $ips = @($r | Where-Object { $_.Type -eq 'A' } | Select-Object -ExpandProperty IPAddress)
                if ($ips.Count) { break }
            } catch {}
        }
        if ($ips.Count) {
            Info ("{0} -> {1}" -f $h, ($ips -join ', '))
            $out += $ips | ForEach-Object { "$_/32" }
        } else {
            Warn "無法解析 $h，略過"
        }
    }
    return $out
}

function Do-Disconnect {
    Info '移除分流路由與 DNS 規則...'
    Remove-SplitRoutes
    if ($PreferWired) {
        Get-NetAdapter -Physical -ErrorAction SilentlyContinue | ForEach-Object {
            Set-NetIPInterface -InterfaceIndex $_.ifIndex -AddressFamily IPv4 -AutomaticMetric Enabled -ErrorAction SilentlyContinue
        }
        Info '網卡優先順序已還原為自動'
    }
    if (Get-BuiltinVpn) { rasdial "$VpnName" /disconnect | Out-Null; Info "已中斷 $VpnName" }
    Ok '已完成中斷與路由還原'
}

function Do-Connect {
    $v = Get-BuiltinVpn
    if ($v) {
        if (-not $v.Conn.SplitTunneling) {
            if ($v.Conn.ConnectionStatus -eq 'Connected') {
                Info '為了套用分流設定，先中斷目前的 VPN...'
                rasdial "$VpnName" /disconnect | Out-Null; Start-Sleep 2
            }
            $p = @{ Name = $VpnName; SplitTunneling = $true; Force = $true }
            if ($v.AllUser) { $p.AllUserConnection = $true }
            Set-VpnConnection @p
            Ok "已對 $VpnName 開啟 Split Tunneling"
        }
        $v = Get-BuiltinVpn
        if ($v.Conn.ConnectionStatus -ne 'Connected') {
            Info "撥號連線 VPN：$VpnName"
            if ($VpnUser) { $o = rasdial "$VpnName" "$VpnUser" "$VpnPass" } else { $o = rasdial "$VpnName" }
            if ($LASTEXITCODE -ne 0) { throw "rasdial 失敗（代碼 $LASTEXITCODE）：$($o -join ' ')" }
        } else {
            Info "$VpnName 已連線"
        }
    } elseif ($VpnName) {
        throw "找不到名為「$VpnName」的 Windows VPN 連線；使用第三方 VPN 軟體時請把 VPN 名稱留空"
    } elseif ($VpnAdapterKeyword) {
        Info "第三方 VPN 模式：等待含「$VpnAdapterKeyword」的網卡上線..."
    } else {
        Info '第三方 VPN 模式：自動偵測 VPN 網卡...'
    }

    $idx = $null
    for ($i = 0; $i -lt $WaitSeconds; $i++) {
        $idx = Get-VpnIfIndex
        if ($idx) { break }
        Start-Sleep 1
    }
    if (-not $idx) { throw '逾時：偵測不到已連線的 VPN 網卡。請執行診斷查看網卡描述，並填入第三方 VPN 關鍵字' }
    if ((Get-PhysicalIfIndexes) -contains $idx) {
        throw "偵測到的 VPN 網卡 (ifIndex=$idx) 是實體網卡，已中止（未加入任何路由）。請修正 VPN 網卡關鍵字"
    }
    Start-Sleep 2
    $alias = (Get-NetIPInterface -InterfaceIndex $idx -AddressFamily IPv4).InterfaceAlias
    Ok "VPN 介面：$alias (ifIndex=$idx)"

    $gw = Get-NetRoute -InterfaceIndex $idx -AddressFamily IPv4 -ErrorAction SilentlyContinue |
          Where-Object { $_.NextHop -ne '0.0.0.0' } | Select-Object -First 1 -ExpandProperty NextHop
    if (-not $gw) { $gw = '0.0.0.0' }
    $def = Get-NetRoute -InterfaceIndex $idx -AddressFamily IPv4 -ErrorAction SilentlyContinue |
           Where-Object { $_.DestinationPrefix -in '0.0.0.0/0', '0.0.0.0/1', '128.0.0.0/1' }
    if ($def) {
        Warn '移除 VPN 上的預設路由（其他流量改走原本網路）'
        $def | Remove-NetRoute -Confirm:$false -ErrorAction SilentlyContinue
    }

    if ($PreferWired) {
        Get-NetAdapter -Physical -ErrorAction SilentlyContinue | Where-Object { $_.Status -eq 'Up' } | ForEach-Object {
            $isWifi = ($_.NdisPhysicalMedium -eq 9) -or ($_.PhysicalMediaType -match '802\\.11')
            $m = if ($isWifi) { $WifiMetric } else { $WiredMetric }
            Set-NetIPInterface -InterfaceIndex $_.ifIndex -AddressFamily IPv4 -InterfaceMetric $m -ErrorAction SilentlyContinue
            Info ("{0}（{1}）metric = {2}" -f $_.Name, $(if ($isWifi) { '無線' } else { '有線' }), $m)
        }
    }

    Remove-SplitRoutes
    $vpnDns = @((Get-DnsClientServerAddress -InterfaceIndex $idx -AddressFamily IPv4 -ErrorAction SilentlyContinue).ServerAddresses)
    $prefixes = @(Resolve-Targets $vpnDns)
    foreach ($d in $vpnDns) { if ($d) { $prefixes += "$d/32" } }
    $prefixes = $prefixes | Select-Object -Unique

    $state = @()
    foreach ($p in $prefixes) {
        try {
            New-NetRoute -DestinationPrefix $p -InterfaceIndex $idx -NextHop $gw -RouteMetric 1 -PolicyStore ActiveStore -ErrorAction Stop | Out-Null
            Ok "$p -> VPN"
            $state += "$p,$idx"
        } catch {
            if ($_.Exception.Message -match 'exist|存在') { Info "$p 路由已存在"; $state += "$p,$idx" }
            else { Warn "$p 新增失敗：$($_.Exception.Message)" }
        }
    }
    $state | Set-Content -Path $StateFile -Encoding UTF8

    if ($VpnDnsSuffixes.Count -and $vpnDns.Count) {
        foreach ($s in $VpnDnsSuffixes) {
            Add-DnsClientNrptRule -Namespace $s -NameServers $vpnDns -Comment $Tag | Out-Null
            Ok "DNS $s -> $($vpnDns -join ', ')"
        }
    }
    Clear-DnsClientCache
    Ok "完成：$($state.Count) 條路由走 VPN，其餘流量走原本的有線/無線網路"
}

try {
    switch ($Mode) {
        { $_ -in 'disconnect', 'off', 'clean' } { Do-Disconnect; break }
        default { Do-Connect }
    }
} catch {
    Write-Output "[X] $($_.Exception.Message)"
    exit 1
}
`;
}

async function getStatus(config) {
  const win = config.windows || {};
  const isAdmin = await checkIsAdmin();
  const routes = [];
  try {
    if (fs.existsSync(STATE_FILE)) {
      const lines = fs.readFileSync(STATE_FILE, 'utf8').split(/\r?\n/);
      for (const line of lines) {
        const parts = line.trim().split(',');
        if (parts.length >= 2) {
          routes.push({ prefix: parts[0], iface: `ifIndex:${parts[1]}` });
        }
      }
    }
  } catch {
    // 略過
  }

  const vpnListRes = await execPowerShell(
    '@(Get-VpnConnection -ErrorAction SilentlyContinue; Get-VpnConnection -AllUserConnection -ErrorAction SilentlyContinue) | Select-Object -ExpandProperty Name -Unique',
    5000
  );
  const availableVpns = vpnListRes.stdout
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

  let vpnServiceStatus = win.vpnName ? '未連線' : '第三方 VPN 模式';
  if (win.vpnName) {
    const statRes = await execPowerShell(
      `$c = Get-VpnConnection -Name ${psEscape(win.vpnName)} -ErrorAction SilentlyContinue; if (-not $c) { $c = Get-VpnConnection -Name ${psEscape(win.vpnName)} -AllUserConnection -ErrorAction SilentlyContinue }; if ($c) { $c.ConnectionStatus } else { '未找到連線' }`,
      5000
    );
    vpnServiceStatus = statRes.stdout.trim() || '未知';
  }

  return {
    platform: 'win32',
    platformLabel: 'Windows',
    isAdmin,
    canElevatePrompt: false,
    vpnName: win.vpnName || '',
    vpnServiceStatus,
    availableVpns,
    activeRoutesCount: routes.length,
    activeRoutes: routes,
  };
}

async function runDiagnostics(config, onLog) {
  onLog('info', '開始收集 Windows 網路診斷資訊...');
  const ps = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Write-Output '===== 網路介面 (Up) ====='
Get-NetAdapter -IncludeHidden -ErrorAction SilentlyContinue | Where-Object Status -eq 'Up' |
  Select-Object ifIndex, Name, InterfaceDescription,
    @{n='IPv4'; e={ (Get-NetIPAddress -InterfaceIndex $_.ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue).IPAddress -join ',' }} |
  Format-Table -AutoSize | Out-String
Write-Output '===== Windows 內建 VPN ====='
@(Get-VpnConnection -ErrorAction SilentlyContinue; Get-VpnConnection -AllUserConnection -ErrorAction SilentlyContinue) |
  Select-Object Name, ServerAddress, ConnectionStatus, SplitTunneling | Format-Table -AutoSize | Out-String
Write-Output '===== IPv4 路由表 ====='
Get-NetRoute -AddressFamily IPv4 | Sort-Object InterfaceIndex | Select-Object InterfaceIndex, DestinationPrefix, NextHop, RouteMetric | Format-Table -AutoSize | Out-String
`;
  const res = await execPowerShell(ps, 20000);
  onLog(res.ok ? 'ok' : 'warn', res.ok ? 'Windows 網路診斷完成' : '診斷部分項目執行失敗');
  return { ok: res.ok, report: (res.stdout + '\n' + res.stderr).trim() };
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

  const isAdmin = await checkIsAdmin();
  if (!isAdmin) {
    onLog('error', '需要系統管理員權限才能修改路由。請使用 start-windows.bat 啟動或以系統管理員身分執行終端機。');
    return { ok: false, error: '需要系統管理員權限' };
  }

  const scriptContent = '\uFEFF' + buildWindowsScript(mode, config);
  const tmpFile = path.join(os.tmpdir(), `vpn-split-${crypto.randomBytes(6).toString('hex')}.ps1`);
  fs.writeFileSync(tmpFile, scriptContent, 'utf8');

  const cleanup = () => {
    try {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    } catch {
      // 略過
    }
  };

  onLog('info', `以系統管理員權限執行 Windows ${mode} 作業...`);
  return new Promise((resolve) => {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', tmpFile],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    );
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

module.exports = {
  getStatus,
  runAction,
  runDiagnostics,
  buildWindowsScript,
};
