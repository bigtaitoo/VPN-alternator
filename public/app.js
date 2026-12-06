'use strict';

const state = {
  version: '1.1',
  platform: 'darwin',
  config: null,
  status: null,
  busy: false,
  resolveCache: {},
};

const $ = (id) => document.getElementById(id);

function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.add('hidden'), 2800);
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await res.json();
  if (!res.ok && !data.error) {
    throw new Error(`HTTP ${res.status}`);
  }
  return data;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function typeLabel(type) {
  if (type === 'ip') return '<span class="type-tag type-ip">IP</span>';
  if (type === 'cidr') return '<span class="type-tag type-cidr">網段</span>';
  return '<span class="type-tag type-domain">網址/網域</span>';
}

function renderStatus() {
  const s = state.status;
  if (!s) return;

  $('versionBadge').textContent = `v${state.version}`;
  $('osBadge').textContent = s.platformLabel || s.platform;

  const adminEl = $('adminBadge');
  if (s.isAdmin) {
    adminEl.textContent = '管理者權限：已取得';
    adminEl.className = 'pill pill-ok';
  } else if (s.canElevatePrompt) {
    adminEl.textContent = '執行時自動請求授權';
    adminEl.className = 'pill pill-warn';
  } else {
    adminEl.textContent = '需以系統管理員啟動';
    adminEl.className = 'pill pill-warn';
  }

  const vpnEl = $('vpnStateBadge');
  const connected = /connected/i.test(s.vpnServiceStatus || '') && !/disconnected/i.test(s.vpnServiceStatus || '');
  vpnEl.textContent = s.vpnName ? `VPN (${s.vpnName})：${s.vpnServiceStatus}` : s.vpnServiceStatus;
  vpnEl.className = connected ? 'pill pill-ok' : 'pill pill-neutral';

  $('activeRoutesCount').textContent = String(s.activeRoutesCount || 0);

  const list = $('activeRoutesList');
  const routes = s.activeRoutes || [];
  if (routes.length === 0) {
    list.innerHTML = '<div class="empty-hint">目前尚未套用分流路由</div>';
  } else {
    list.innerHTML = routes
      .map(
        (r) =>
          `<div class="route-item"><span>${escapeHtml(r.prefix)}</span><span class="route-iface">→ ${escapeHtml(r.iface)}</span></div>`
      )
      .join('');
  }

  // 更新系統偵測到的 VPN 服務下拉選單
  const selectEl = s.platform === 'win32' ? $('winVpnSelect') : $('macVpnSelect');
  if (selectEl) {
    const vpns = s.availableVpns || [];
    selectEl.innerHTML =
      '<option value="">快速選擇...</option>' +
      vpns.map((name) => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`).join('');
  }
}

function renderTargets() {
  const tbody = $('targetsBody');
  const targets = state.config?.targets || [];
  if (targets.length === 0) {
    tbody.innerHTML = '<tr><td colspan="5" class="empty-hint">尚未設定任何目標，請於上方新增 IP、網段或網址</td></tr>';
    return;
  }

  tbody.innerHTML = targets
    .map((item, idx) => {
      const resolved = state.resolveCache[item.value];
      let resolveHtml = '';
      if (resolved) {
        if (resolved.ok) {
          resolveHtml = `<div class="resolve-hint">→ ${escapeHtml(resolved.ips.join(', '))}</div>`;
        } else {
          resolveHtml = `<div class="resolve-hint resolve-error">${escapeHtml(resolved.error || '解析失敗')}</div>`;
        }
      }
      return `
        <tr class="${item.enabled === false ? 'row-disabled' : ''}">
          <td>
            <input type="checkbox" data-action="toggle" data-idx="${idx}" ${item.enabled !== false ? 'checked' : ''} />
          </td>
          <td>${typeLabel(item.type)}</td>
          <td><span class="target-value-code">${escapeHtml(item.value)}</span></td>
          <td>
            <div>${escapeHtml(item.note || '')}</div>
            ${resolveHtml}
          </td>
          <td>
            <div class="row-actions">
              <button class="btn btn-ghost btn-sm" data-action="resolve" data-idx="${idx}" type="button">解析</button>
              <button class="btn btn-danger btn-sm" data-action="delete" data-idx="${idx}" type="button">刪除</button>
            </div>
          </td>
        </tr>
      `;
    })
    .join('');
}

function renderConfigForm() {
  const c = state.config;
  if (!c) return;
  $('macVpnName').value = c.macos?.vpnName || '';
  $('macVpnUser').value = c.macos?.vpnUser || '';
  $('macVpnPass').value = c.macos?.vpnPass || '';
  $('macVpnSecret').value = c.macos?.vpnSecret || '';
  $('macVpnIface').value = c.macos?.vpnIface || '';
  $('macVpnDns').value = c.macos?.vpnDns || '';

  $('winVpnName').value = c.windows?.vpnName || '';
  $('winVpnUser').value = c.windows?.vpnUser || '';
  $('winVpnPass').value = c.windows?.vpnPass || '';
  $('winAdapterKeyword').value = c.windows?.vpnAdapterKeyword || '';
  $('winWiredMetric').value = c.windows?.wiredMetric ?? 10;
  $('winWifiMetric').value = c.windows?.wifiMetric ?? 50;

  $('vpnDnsSuffixes').value = (c.vpnDnsSuffixes || []).join(', ');
  $('preferWired').checked = Boolean(c.preferWired);
  $('waitSeconds').value = c.waitSeconds ?? 45;
}

function collectConfigFromForm() {
  const suffixes = $('vpnDnsSuffixes')
    .value.split(/[,\n]/)
    .map((s) => s.trim())
    .filter(Boolean);

  return {
    ...state.config,
    vpnDnsSuffixes: suffixes,
    preferWired: $('preferWired').checked,
    waitSeconds: Number($('waitSeconds').value) || 45,
    macos: {
      vpnName: $('macVpnName').value.trim(),
      vpnUser: $('macVpnUser').value,
      vpnPass: $('macVpnPass').value,
      vpnSecret: $('macVpnSecret').value,
      vpnIface: $('macVpnIface').value.trim(),
      vpnDns: $('macVpnDns').value.trim(),
    },
    windows: {
      vpnName: $('winVpnName').value.trim(),
      vpnUser: $('winVpnUser').value,
      vpnPass: $('winVpnPass').value,
      vpnAdapterKeyword: $('winAdapterKeyword').value.trim(),
      wiredMetric: Number($('winWiredMetric').value) || 10,
      wifiMetric: Number($('winWifiMetric').value) || 50,
    },
  };
}

function switchOsTab(tab) {
  const isMac = tab === 'macos';
  $('tabMac').classList.toggle('active', isMac);
  $('tabWin').classList.toggle('active', !isMac);
  $('panelMac').classList.toggle('hidden', !isMac);
  $('panelWin').classList.toggle('hidden', isMac);
}

function setBusy(busy) {
  state.busy = busy;
  ['btnConnect', 'btnRefresh', 'btnDisconnect', 'btnDiag'].forEach((id) => {
    $(id).disabled = busy;
  });
}

function appendLog(entry) {
  const consoleEl = $('logConsole');
  const div = document.createElement('div');
  div.className = 'log-line';
  const cls =
    entry.level === 'ok'
      ? 'log-ok'
      : entry.level === 'warn'
        ? 'log-warn'
        : entry.level === 'error'
          ? 'log-error'
          : 'log-info';
  div.innerHTML = `<span class="log-time">[${escapeHtml(entry.time)}]</span><span class="${cls}">${escapeHtml(entry.message)}</span>`;
  consoleEl.appendChild(div);
  consoleEl.scrollTop = consoleEl.scrollHeight;
}

async function saveCurrentConfig(silent = false) {
  const next = collectConfigFromForm();
  const res = await api('/api/config', {
    method: 'PUT',
    body: JSON.stringify(next),
  });
  if (res.ok) {
    state.config = res.config;
    renderTargets();
    if (!silent) showToast('設定已儲存');
  }
}

async function loadInfo() {
  const data = await api('/api/info');
  state.version = data.version || '1.1';
  state.config = data.config;
  state.status = data.status;
  state.platform = data.status?.platform || 'darwin';
  setBusy(Boolean(data.busy));
  renderStatus();
  renderTargets();
  renderConfigForm();
  switchOsTab(state.platform === 'win32' ? 'windows' : 'macos');
}

function connectLogStream() {
  const es = new EventSource('/api/logs/stream');
  es.onmessage = (ev) => {
    try {
      appendLog(JSON.parse(ev.data));
    } catch {
      // 略過
    }
  };
}

async function runMode(mode) {
  if (state.busy) return;
  setBusy(true);
  try {
    const currentConfig = collectConfigFromForm();
    const res = await api('/api/action', {
      method: 'POST',
      body: JSON.stringify({ mode, config: currentConfig }),
    });
    if (res.status) {
      state.status = res.status;
      renderStatus();
    }
    if (mode === 'diag' && res.report) {
      $('diagOutput').textContent = res.report;
      $('diagModal').classList.remove('hidden');
    } else if (res.ok) {
      showToast('作業執行完成');
    } else {
      showToast(res.error || '作業執行失敗，請查看紀錄');
    }
  } catch (err) {
    showToast(`執行錯誤：${err.message}`);
  } finally {
    setBusy(false);
  }
}

// 事件繫結
$('addTargetForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const raw = $('inputTargetValue').value.trim();
  const note = $('inputTargetNote').value.trim();
  if (!raw) return;

  const parsed = await api('/api/parse-target', {
    method: 'POST',
    body: JSON.stringify({ value: raw }),
  });
  if (!parsed.ok) {
    showToast(parsed.error || '格式不正確');
    return;
  }

  const exists = state.config.targets.some((t) => t.value.toLowerCase() === parsed.value.toLowerCase());
  if (exists) {
    showToast(`目標 ${parsed.value} 已存在於清單中`);
    return;
  }

  state.config.targets.push({
    value: parsed.value,
    type: parsed.type,
    enabled: true,
    note,
  });
  $('inputTargetValue').value = '';
  $('inputTargetNote').value = '';
  await saveCurrentConfig(true);
  showToast(`已新增 ${parsed.value}`);
});

$('targetsBody').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const action = btn.dataset.action;
  const idx = Number(btn.dataset.idx);
  const item = state.config?.targets?.[idx];
  if (!item) return;

  if (action === 'delete') {
    state.config.targets.splice(idx, 1);
    await saveCurrentConfig(true);
    showToast(`已刪除 ${item.value}`);
  } else if (action === 'resolve') {
    btn.disabled = true;
    btn.textContent = '查詢中';
    try {
      const res = await api('/api/resolve', {
        method: 'POST',
        body: JSON.stringify({ value: item.value }),
      });
      state.resolveCache[item.value] = res;
      renderTargets();
    } finally {
      btn.disabled = false;
    }
  }
});

$('targetsBody').addEventListener('change', async (e) => {
  const chk = e.target.closest('input[data-action="toggle"]');
  if (!chk) return;
  const idx = Number(chk.dataset.idx);
  if (!state.config?.targets?.[idx]) return;
  state.config.targets[idx].enabled = chk.checked;
  await saveCurrentConfig(true);
});

$('btnBatchToggle').addEventListener('click', () => {
  $('batchBox').classList.toggle('hidden');
});

$('btnBatchCancel').addEventListener('click', () => {
  $('batchBox').classList.add('hidden');
});

$('btnBatchImport').addEventListener('click', async () => {
  const lines = $('batchTextarea')
    .value.split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  let added = 0;
  let skipped = 0;

  for (const line of lines) {
    const parsed = await api('/api/parse-target', {
      method: 'POST',
      body: JSON.stringify({ value: line }),
    });
    if (!parsed.ok) {
      skipped++;
      continue;
    }
    if (!state.config.targets.some((t) => t.value.toLowerCase() === parsed.value.toLowerCase())) {
      state.config.targets.push({ value: parsed.value, type: parsed.type, enabled: true, note: '' });
      added++;
    }
  }
  $('batchTextarea').value = '';
  $('batchBox').classList.add('hidden');
  await saveCurrentConfig(true);
  showToast(`批次匯入完成：新增 ${added} 筆${skipped ? `，略過 ${skipped} 筆無效項目` : ''}`);
});

$('btnSaveConfig').addEventListener('click', () => saveCurrentConfig(false));
$('btnRefreshStatus').addEventListener('click', async () => {
  await loadInfo();
  showToast('已更新系統狀態');
});

$('tabMac').addEventListener('click', () => switchOsTab('macos'));
$('tabWin').addEventListener('click', () => switchOsTab('windows'));

$('macVpnSelect').addEventListener('change', (e) => {
  if (e.target.value) $('macVpnName').value = e.target.value;
});
$('winVpnSelect').addEventListener('change', (e) => {
  if (e.target.value) $('winVpnName').value = e.target.value;
});

['btnConnect', 'btnRefresh', 'btnDisconnect', 'btnDiag'].forEach((id) => {
  $(id).addEventListener('click', () => runMode($(id).dataset.mode));
});

$('btnClearLogs').addEventListener('click', async () => {
  await api('/api/logs/clear', { method: 'POST' });
  $('logConsole').innerHTML = '';
});

$('btnCopyLogs').addEventListener('click', async () => {
  const text = $('logConsole').innerText;
  await navigator.clipboard.writeText(text);
  showToast('已複製執行紀錄');
});

$('btnCloseDiag').addEventListener('click', () => $('diagModal').classList.add('hidden'));
document.querySelector('.modal-backdrop').addEventListener('click', () => $('diagModal').classList.add('hidden'));
$('btnCopyDiag').addEventListener('click', async () => {
  await navigator.clipboard.writeText($('diagOutput').textContent);
  showToast('已複製診斷報告');
});

// 初始化
connectLogStream();
loadInfo().catch((err) => showToast(`初始化失敗：${err.message}`));
