'use strict';

const fs = require('fs');
const path = require('path');
const { parseTargetInput } = require('./targets');

const BUNDLED_CONFIG_PATH = path.join(__dirname, '..', 'config.json');
const CONFIG_PATH = process.env.VPN_ALTERNATOR_CONFIG_DIR
  ? path.join(process.env.VPN_ALTERNATOR_CONFIG_DIR, 'config.json')
  : BUNDLED_CONFIG_PATH;

const DEFAULT_CONFIG = {
  version: '1.1',
  targets: [],
  vpnDnsSuffixes: [],
  preferWired: true,
  waitSeconds: 45,
  macos: {
    vpnName: 'IPsec',
    vpnUser: '',
    vpnPass: '',
    vpnSecret: '',
    vpnIface: '',
    vpnDns: '',
  },
  windows: {
    vpnName: '',
    vpnUser: '',
    vpnPass: '',
    vpnAdapterKeyword: '',
    wiredMetric: 10,
    wifiMetric: 50,
  },
};

function sanitizeTargetItem(item) {
  if (typeof item === 'string') {
    const parsed = parseTargetInput(item);
    return {
      value: parsed.ok ? parsed.value : item.trim(),
      type: parsed.ok ? parsed.type : 'domain',
      enabled: true,
      note: '',
    };
  }
  const raw = String(item && item.value ? item.value : '').trim();
  const parsed = parseTargetInput(raw);
  return {
    value: parsed.ok ? parsed.value : raw,
    type: parsed.ok ? parsed.type : 'domain',
    enabled: item && typeof item.enabled === 'boolean' ? item.enabled : true,
    note: item && typeof item.note === 'string' ? item.note.trim() : '',
  };
}

function mergeConfig(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const targets = Array.isArray(input.targets)
    ? input.targets
        .map(sanitizeTargetItem)
        .filter((t) => t.value.length > 0)
    : DEFAULT_CONFIG.targets.map(sanitizeTargetItem);

  const suffixes = Array.isArray(input.vpnDnsSuffixes)
    ? input.vpnDnsSuffixes.map((s) => String(s || '').trim()).filter(Boolean)
    : [...DEFAULT_CONFIG.vpnDnsSuffixes];

  return {
    version: '1.1',
    targets,
    vpnDnsSuffixes: suffixes,
    preferWired:
      typeof input.preferWired === 'boolean'
        ? input.preferWired
        : DEFAULT_CONFIG.preferWired,
    waitSeconds:
      Number.isFinite(Number(input.waitSeconds)) && Number(input.waitSeconds) >= 5
        ? Math.min(300, Math.round(Number(input.waitSeconds)))
        : DEFAULT_CONFIG.waitSeconds,
    macos: {
      vpnName: String(input.macos?.vpnName ?? DEFAULT_CONFIG.macos.vpnName).trim(),
      vpnUser: String(input.macos?.vpnUser ?? DEFAULT_CONFIG.macos.vpnUser),
      vpnPass: String(input.macos?.vpnPass ?? DEFAULT_CONFIG.macos.vpnPass),
      vpnSecret: String(input.macos?.vpnSecret ?? DEFAULT_CONFIG.macos.vpnSecret),
      vpnIface: String(input.macos?.vpnIface ?? DEFAULT_CONFIG.macos.vpnIface).trim(),
      vpnDns: String(input.macos?.vpnDns ?? DEFAULT_CONFIG.macos.vpnDns).trim(),
    },
    windows: {
      vpnName: String(input.windows?.vpnName ?? DEFAULT_CONFIG.windows.vpnName).trim(),
      vpnUser: String(input.windows?.vpnUser ?? DEFAULT_CONFIG.windows.vpnUser),
      vpnPass: String(input.windows?.vpnPass ?? DEFAULT_CONFIG.windows.vpnPass),
      vpnAdapterKeyword: String(
        input.windows?.vpnAdapterKeyword ?? DEFAULT_CONFIG.windows.vpnAdapterKeyword
      ).trim(),
      wiredMetric:
        Number.isFinite(Number(input.windows?.wiredMetric)) && Number(input.windows.wiredMetric) > 0
          ? Math.round(Number(input.windows.wiredMetric))
          : DEFAULT_CONFIG.windows.wiredMetric,
      wifiMetric:
        Number.isFinite(Number(input.windows?.wifiMetric)) && Number(input.windows.wifiMetric) > 0
          ? Math.round(Number(input.windows.wifiMetric))
          : DEFAULT_CONFIG.windows.wifiMetric,
    },
  };
}

function loadConfig(configPath = CONFIG_PATH) {
  try {
    if (fs.existsSync(configPath)) {
      const text = fs.readFileSync(configPath, 'utf8');
      const parsed = JSON.parse(text);
      return mergeConfig(parsed);
    }
  } catch (err) {
    console.warn(`[config] 讀取設定檔失敗，使用預設值：${err.message}`);
  }
  const def = mergeConfig(DEFAULT_CONFIG);
  saveConfig(def, configPath);
  return def;
}

function saveConfig(nextConfig, configPath = CONFIG_PATH) {
  const merged = mergeConfig(nextConfig);
  fs.writeFileSync(configPath, JSON.stringify(merged, null, 2) + '\n', 'utf8');
  return merged;
}

module.exports = {
  CONFIG_PATH,
  DEFAULT_CONFIG,
  loadConfig,
  saveConfig,
  mergeConfig,
};
