'use strict';

const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, Menu } = require('electron');

const APP_NAME = 'VPN alternator';
app.setName(APP_NAME);

// 將可寫入的設定檔存放於作業系統使用者資料目錄（避免 app.asar 唯讀）
const userDataDir = app.getPath('userData');
process.env.VPN_ALTERNATOR_CONFIG_DIR = userDataDir;
process.env.ELECTRON_RUN = '1';

// 若為首次啟動，將隨附預設 config.json 複製到使用者資料目錄
const userConfigPath = path.join(userDataDir, 'config.json');
const bundledConfigPath = path.join(__dirname, '..', 'config.json');
if (!fs.existsSync(userConfigPath) && fs.existsSync(bundledConfigPath)) {
  try {
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.copyFileSync(bundledConfigPath, userConfigPath);
  } catch {
    // 若失敗則由 config.js 自動建立預設設定
  }
}

const { startServer, APP_VERSION } = require('../src/server');

let mainWindow = null;
let serverInstance = null;

// 單一實例鎖定：避免重複開啟多個視窗
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

function buildAppMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac
      ? [
          {
            label: APP_NAME,
            submenu: [
              { role: 'about', label: `關於 ${APP_NAME} v${APP_VERSION}` },
              { type: 'separator' },
              { role: 'hide', label: `隱藏 ${APP_NAME}` },
              { role: 'hideOthers', label: '隱藏其他' },
              { role: 'unhide', label: '全部顯示' },
              { type: 'separator' },
              { role: 'quit', label: `結束 ${APP_NAME}` },
            ],
          },
        ]
      : []),
    {
      label: '編輯',
      submenu: [
        { role: 'undo', label: '復原' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪下' },
        { role: 'copy', label: '複製' },
        { role: 'paste', label: '貼上' },
        { role: 'selectAll', label: '全選' },
      ],
    },
    {
      label: '檢視',
      submenu: [
        { role: 'reload', label: '重新載入' },
        { role: 'resetZoom', label: '實際大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '縮小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '切換全螢幕' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function createWindow() {
  const started = await startServer({ port: 0, openBrowser: false });
  serverInstance = started.server;

  mainWindow = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 920,
    minHeight: 640,
    title: `${APP_NAME} v${APP_VERSION}`,
    icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    backgroundColor: '#0b1626',
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  if (process.platform === 'darwin' && app.dock) {
    app.dock.setIcon(path.join(__dirname, '..', 'assets', 'icon.png'));
  }

  buildAppMenu();
  await mainWindow.loadURL(started.url);
  mainWindow.show();

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (serverInstance) {
    try {
      serverInstance.close();
    } catch {
      // 略過
    }
  }
  app.quit();
});
