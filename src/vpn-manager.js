'use strict';

const macos = require('./platform/macos');
const windows = require('./platform/windows');

function getPlatformAdapter(platform = process.platform) {
  if (platform === 'darwin') return macos;
  if (platform === 'win32') return windows;
  return {
    async getStatus() {
      return {
        platform,
        platformLabel: `${platform}（未支援）`,
        isAdmin: false,
        canElevatePrompt: false,
        vpnName: '',
        vpnServiceStatus: '僅支援 macOS 與 Windows',
        availableVpns: [],
        activeRoutesCount: 0,
        activeRoutes: [],
      };
    },
    async runAction(mode, _config, onLog) {
      onLog('error', `目前作業系統（${platform}）不在支援清單中，請於 macOS 或 Windows 執行。`);
      return { ok: false, error: '不支援的作業系統' };
    },
  };
}

module.exports = {
  getPlatformAdapter,
};
