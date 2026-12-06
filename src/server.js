'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const pkg = require('../package.json');
const { loadConfig, saveConfig } = require('./config');
const { parseTargetInput, resolveTargetPreview } = require('./targets');
const { getPlatformAdapter } = require('./vpn-manager');

const APP_VERSION = pkg.displayVersion || '1.1';
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const ASSETS_DIR = path.join(__dirname, '..', 'assets');
const DEFAULT_PORT = Number(process.env.PORT || 39411);
const LOCAL_HOST = '127.0.0.1';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function createAppState() {
  const logs = [];
  const sseClients = new Set();
  let busy = false;
  let currentAction = null;
  let lastDiagReport = '';

  function addLog(level, message) {
    const entry = {
      id: Date.now() + Math.random(),
      time: new Date().toLocaleTimeString('zh-TW', { hour12: false }),
      level,
      message: String(message || ''),
    };
    logs.push(entry);
    if (logs.length > 500) logs.shift();

    const payload = `data: ${JSON.stringify(entry)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(payload);
      } catch {
        sseClients.delete(res);
      }
    }
    return entry;
  }

  function clearLogs() {
    logs.length = 0;
  }

  return {
    logs,
    sseClients,
    addLog,
    clearLogs,
    get busy() {
      return busy;
    },
    set busy(v) {
      busy = v;
    },
    get currentAction() {
      return currentAction;
    },
    set currentAction(v) {
      currentAction = v;
    },
    get lastDiagReport() {
      return lastDiagReport;
    },
    set lastDiagReport(v) {
      lastDiagReport = v;
    },
  };
}

function sendJson(res, statusCode, data) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1024 * 1024) {
        reject(new Error('請求內容過大'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('無效的 JSON 格式'));
      }
    });
    req.on('error', reject);
  });
}

function serveStaticFile(res, filePath) {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': 'no-cache',
  });
  fs.createReadStream(filePath).pipe(res);
}

function openGuiWindow(url) {
  if (process.platform === 'darwin') {
    const chromeCandidates = [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    ];
    const browserBin = chromeCandidates.find((p) => fs.existsSync(p));
    if (browserBin) {
      const child = spawn(browserBin, [`--app=${url}`, '--window-size=1120,780'], {
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
      return;
    }
    const child = spawn('open', [url], { detached: true, stdio: 'ignore' });
    child.unref();
    return;
  }

  if (process.platform === 'win32') {
    const edgePaths = [
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    ];
    const browserBin = edgePaths.find((p) => fs.existsSync(p));
    if (browserBin) {
      const child = spawn(browserBin, [`--app=${url}`, '--window-size=1120,780'], {
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
      return;
    }
    const child = spawn('cmd.exe', ['/c', 'start', '', url], {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
  }
}

function createServer() {
  const state = createAppState();
  const adapter = getPlatformAdapter();

  state.addLog(
    'info',
    `VPN alternator v${APP_VERSION} 已啟動（平台：${process.platform === 'darwin' ? 'macOS' : process.platform === 'win32' ? 'Windows' : process.platform}）`
  );

  const server = http.createServer(async (req, res) => {
    const parsedUrl = new URL(req.url || '/', 'http://localhost');
    const pathname = parsedUrl.pathname;

    try {
      if (pathname === '/api/info' && req.method === 'GET') {
        const config = loadConfig();
        const status = await adapter.getStatus(config);
        return sendJson(res, 200, {
          ok: true,
          version: APP_VERSION,
          fullVersion: pkg.version,
          busy: state.busy,
          currentAction: state.currentAction,
          status,
          config,
          lastDiagReport: state.lastDiagReport,
        });
      }

      if (pathname === '/api/config' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, config: loadConfig() });
      }

      if (pathname === '/api/config' && req.method === 'PUT') {
        const body = await readJsonBody(req);
        const saved = saveConfig(body);
        state.addLog('ok', `已儲存設定（共 ${saved.targets.filter((t) => t.enabled).length} 筆啟用目標）`);
        return sendJson(res, 200, { ok: true, config: saved });
      }

      if (pathname === '/api/parse-target' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const parsed = parseTargetInput(body.value);
        return sendJson(res, 200, parsed);
      }

      if (pathname === '/api/resolve' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const config = loadConfig();
        const customDns = config.macos?.vpnDns ? [config.macos.vpnDns] : [];
        const result = await resolveTargetPreview(body.value, customDns);
        return sendJson(res, 200, result);
      }

      if (pathname === '/api/action' && req.method === 'POST') {
        if (state.busy) {
          return sendJson(res, 409, {
            ok: false,
            error: `目前正在執行「${state.currentAction}」，請稍候完成`,
          });
        }
        const body = await readJsonBody(req);
        const mode = String(body.mode || 'connect').toLowerCase();
        if (!['connect', 'refresh', 'disconnect', 'diag'].includes(mode)) {
          return sendJson(res, 400, { ok: false, error: `不支援的操作模式：${mode}` });
        }

        const config = body.config ? saveConfig(body.config) : loadConfig();
        state.busy = true;
        state.currentAction = mode;

        try {
          const result = await adapter.runAction(mode, config, (lvl, msg) => state.addLog(lvl, msg));
          if (mode === 'diag' && result.report) {
            state.lastDiagReport = result.report;
          }
          const status = await adapter.getStatus(config);
          return sendJson(res, 200, {
            ok: Boolean(result.ok),
            mode,
            error: result.error,
            report: result.report,
            status,
          });
        } finally {
          state.busy = false;
          state.currentAction = null;
        }
      }

      if (pathname === '/api/logs/stream' && req.method === 'GET') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        for (const entry of state.logs) {
          res.write(`data: ${JSON.stringify(entry)}\n\n`);
        }
        state.sseClients.add(res);
        req.on('close', () => {
          state.sseClients.delete(res);
        });
        return;
      }

      if (pathname === '/api/logs/clear' && req.method === 'POST') {
        state.clearLogs();
        return sendJson(res, 200, { ok: true });
      }

      if (pathname === '/' || pathname === '/index.html') {
        return serveStaticFile(res, path.join(PUBLIC_DIR, 'index.html'));
      }
      if (pathname.startsWith('/assets/')) {
        const rel = path.normalize(pathname.replace(/^\/assets\//, '')).replace(/^(\.\.[/\\])+/, '');
        return serveStaticFile(res, path.join(ASSETS_DIR, rel));
      }
      const relPublic = path.normalize(pathname.replace(/^\/+/, '')).replace(/^(\.\.[/\\])+/, '');
      return serveStaticFile(res, path.join(PUBLIC_DIR, relPublic));
    } catch (err) {
      state.addLog('error', `API 錯誤：${err.message}`);
      return sendJson(res, 500, { ok: false, error: err.message });
    }
  });

  return { server, state };
}

function startServer(options = {}) {
  const { port = DEFAULT_PORT, openBrowser = true } = options;
  const { server, state } = createServer();

  return new Promise((resolve, reject) => {
    const tryListen = (p) => {
      server.once('error', (err) => {
        if (err.code === 'EADDRINUSE' && p !== 0) {
          tryListen(0);
        } else {
          reject(err);
        }
      });
      server.listen(p, LOCAL_HOST, () => {
        const addr = server.address();
        const actualPort = typeof addr === 'object' && addr ? addr.port : p;
        const url = `http://localhost:${actualPort}`;
        console.log(`VPN alternator v${APP_VERSION} GUI 伺服器執行中：${url}`);
        if (openBrowser) {
          openGuiWindow(url);
        }
        resolve({ server, state, port: actualPort, url });
      });
    };
    tryListen(port);
  });
}

async function runCli(mode) {
  const config = loadConfig();
  const adapter = getPlatformAdapter();
  const result = await adapter.runAction(mode, config, (lvl, msg) => {
    const tag = lvl === 'ok' ? '[OK]' : lvl === 'warn' ? '[!]' : lvl === 'error' ? '[X]' : '[*]';
    console.log(`${tag} ${msg}`);
  });
  if (mode === 'diag' && result.report) {
    console.log('\n' + result.report);
  }
  process.exit(result.ok ? 0 : 1);
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.includes('--version') || args.includes('-v')) {
    console.log(`v${APP_VERSION} (${pkg.version})`);
    process.exit(0);
  }
  const cliIndex = args.indexOf('--cli');
  if (cliIndex !== -1) {
    const mode = args[cliIndex + 1] || 'connect';
    runCli(mode);
  } else {
    const noOpen = args.includes('--no-open') || process.env.ELECTRON_RUN === '1';
    startServer({ openBrowser: !noOpen }).catch((err) => {
      console.error('啟動失敗：', err.message);
      process.exit(1);
    });
  }
}

module.exports = {
  APP_VERSION,
  createServer,
  startServer,
};
