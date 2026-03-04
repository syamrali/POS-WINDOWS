const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');

const isDev = !app.isPackaged;
const DEFAULT_BACKEND_URL = 'http://127.0.0.1:5000';
const DEFAULT_LOCAL_MODE = true;

let mainWindow;
let backendProcess = null;
let backendStopRequested = false;

const normalizeUrl = (value) => String(value || '').trim().replace(/\/+$/, '');
const normalizeBoolean = (value, fallback) => {
  const trimmed = String(value ?? '').trim().toLowerCase();
  if (!trimmed) return fallback;
  if (['1', 'true', 'yes', 'on'].includes(trimmed)) return true;
  if (['0', 'false', 'no', 'off'].includes(trimmed)) return false;
  return fallback;
};

function readDesktopConfig() {
  const candidatePaths = [
    path.join(__dirname, '..', 'config.json'),
    path.join(process.cwd(), 'config.json'),
  ];

  for (const configPath of candidatePaths) {
    try {
      if (!fs.existsSync(configPath)) continue;
      return JSON.parse(fs.readFileSync(configPath, 'utf8'));
    } catch (error) {
      console.warn('Failed to read config file:', configPath, error);
    }
  }

  return {};
}

const desktopConfig = readDesktopConfig();
const BACKEND_URL = normalizeUrl(
  process.env.POS_BACKEND_URL ||
  process.env.VITE_API_URL ||
  desktopConfig.backendUrl ||
  DEFAULT_BACKEND_URL
);
const LOCAL_MODE = normalizeBoolean(process.env.POS_LOCAL_MODE, normalizeBoolean(desktopConfig.localMode, DEFAULT_LOCAL_MODE));

const parseBackendPort = (urlString) => {
  try {
    const parsed = new URL(urlString);
    if (parsed.port) {
      return Number(parsed.port);
    }
  } catch (_error) {
    // Ignore and fallback.
  }
  return 5000;
};

function resolveRendererEntryFile() {
  const candidates = [
    path.join(__dirname, '../build/index.html'),
    path.join(app.getAppPath(), 'build', 'index.html'),
    path.join(__dirname, '../dist/index.html'),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return null;
}

function renderStartupError(errorMessage) {
  const safeMessage = String(errorMessage || 'Unknown startup error')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  return `
    <html>
      <body style="font-family: Segoe UI, Arial, sans-serif; margin: 24px; color: #1f2937;">
        <h2 style="margin: 0 0 12px 0;">Quick Billing POS failed to start</h2>
        <p style="margin: 0 0 12px 0;">The desktop UI could not be loaded.</p>
        <pre style="white-space: pre-wrap; background: #f3f4f6; padding: 12px; border-radius: 8px;">${safeMessage}</pre>
      </body>
    </html>
  `;
}

function trySpawnBackend(command, args, options) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const child = spawn(command, args, options);

    child.once('error', (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });

    child.once('spawn', () => {
      if (settled) return;
      settled = true;
      resolve(child);
    });
  });
}

async function startLocalBackend() {
  if (!LOCAL_MODE || backendProcess) {
    return;
  }

  const userDataDir = app.getPath('userData');
  const backendPort = parseBackendPort(BACKEND_URL);
  const sharedEnv = {
    ...process.env,
    POS_LOCAL_MODE: '1',
    POS_LOCAL_USER_ID: process.env.POS_LOCAL_USER_ID || 'user_1',
    POS_LOCAL_USER_ROLE: process.env.POS_LOCAL_USER_ROLE || 'restaurant_owner',
    POS_LOCAL_RESTAURANT_ID: process.env.POS_LOCAL_RESTAURANT_ID || 'rest_1',
    POS_LOCAL_APP_SCOPE: 'web',
    POS_DATA_DIR: userDataDir,
    POS_BACKEND_PORT: String(backendPort),
    POS_BACKEND_DEBUG: '0',
    PYTHONUNBUFFERED: '1',
  };

  const packagedBackendExe = path.join(process.resourcesPath, 'backend', 'pos-backend.exe');
  const localServerScript = path.join(__dirname, '..', '..', 'backend', 'local_server.py');
  const pythonFromEnv = process.env.POS_BACKEND_PYTHON;
  const candidates = [];

  if (fs.existsSync(packagedBackendExe)) {
    candidates.push({
      command: packagedBackendExe,
      args: [],
      options: {
        env: sharedEnv,
        windowsHide: true,
      },
    });
  }

  if (fs.existsSync(localServerScript)) {
    if (pythonFromEnv) {
      candidates.push({
        command: pythonFromEnv,
        args: [localServerScript],
        options: {
          cwd: path.dirname(localServerScript),
          env: sharedEnv,
          windowsHide: true,
        },
      });
    }
    candidates.push({
      command: process.platform === 'win32' ? 'py' : 'python3',
      args: process.platform === 'win32' ? ['-3', localServerScript] : [localServerScript],
      options: {
        cwd: path.dirname(localServerScript),
        env: sharedEnv,
        windowsHide: true,
      },
    });
    candidates.push({
      command: 'python',
      args: [localServerScript],
      options: {
        cwd: path.dirname(localServerScript),
        env: sharedEnv,
        windowsHide: true,
      },
    });
  }

  let lastError = null;
  for (const candidate of candidates) {
    try {
      backendProcess = await trySpawnBackend(candidate.command, candidate.args, candidate.options);
      console.log('Backend started using command:', candidate.command, candidate.args.join(' '));
      break;
    } catch (error) {
      lastError = error;
      console.warn('Backend spawn failed:', candidate.command, error?.message || error);
    }
  }

  if (!backendProcess) {
    throw new Error(`Failed to start local backend process. ${lastError ? String(lastError.message || lastError) : ''}`);
  }

  backendStopRequested = false;
  backendProcess.stdout?.on('data', (data) => {
    console.log(`[backend] ${String(data).trim()}`);
  });
  backendProcess.stderr?.on('data', (data) => {
    console.error(`[backend] ${String(data).trim()}`);
  });
  backendProcess.on('exit', (code, signal) => {
    console.log(`Backend exited with code=${code}, signal=${signal}, requested=${backendStopRequested}`);
    backendProcess = null;
  });
  backendProcess.on('error', (error) => {
    console.error('Backend process error:', error);
  });
}

function waitForBackendReady(timeoutMs = 30000) {
  if (!LOCAL_MODE) {
    return Promise.resolve();
  }

  const targetUrl = `${BACKEND_URL}/`;
  const startedAt = Date.now();

  return new Promise((resolve, reject) => {
    const check = () => {
      const req = http.get(targetUrl, (response) => {
        response.resume();
        if (response.statusCode && response.statusCode >= 200 && response.statusCode < 500) {
          resolve();
          return;
        }
        if (Date.now() - startedAt > timeoutMs) {
          reject(new Error(`Backend not ready in ${timeoutMs}ms (status ${response.statusCode})`));
          return;
        }
        setTimeout(check, 500);
      });

      req.on('error', () => {
        if (Date.now() - startedAt > timeoutMs) {
          reject(new Error(`Backend not reachable at ${targetUrl}`));
          return;
        }
        setTimeout(check, 500);
      });
    };

    check();
  });
}

function stopLocalBackend() {
  if (!backendProcess || backendProcess.killed) {
    return;
  }
  backendStopRequested = true;
  backendProcess.kill();
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1024,
    minHeight: 768,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js')
    },
    autoHideMenuBar: true,
    icon: path.join(__dirname, '../public/icon.png')
  });

  if (isDev) {
    mainWindow.loadURL('http://localhost:3000');
    mainWindow.webContents.openDevTools();
  } else {
    const entryFile = resolveRendererEntryFile();
    if (entryFile) {
      mainWindow.loadFile(entryFile);
    } else {
      const msg = `Could not find renderer entry (build/index.html).
Expected near: ${path.join(__dirname, '../build/index.html')}
App path: ${app.getAppPath()}`;
      console.error(msg);
      mainWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(renderStartupError(msg))}`);
    }
  }

  mainWindow.webContents.on('did-fail-load', (_event, code, description, validatedURL) => {
    const msg = `did-fail-load code=${code}, description=${description}, url=${validatedURL}`;
    console.error(msg);
    mainWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(renderStartupError(msg))}`);
  });

  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    console.error('Renderer process gone:', details);
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(async () => {
  console.log('Electron app starting with backend:', BACKEND_URL, 'localMode:', LOCAL_MODE);

  try {
    await startLocalBackend();
    await waitForBackendReady();
  } catch (error) {
    console.error('Local backend bootstrap warning:', error);
  }

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('before-quit', () => {
  stopLocalBackend();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

// IPC handlers for printer control
ipcMain.handle('get-printers', async (event) => {
  const webContents = event.sender;
  const printers = webContents.getPrintersAsync
    ? await webContents.getPrintersAsync()
    : webContents.getPrinters();

  return printers.map(p => ({
    name: p.name,
    displayName: p.displayName,
    description: p.description,
    status: p.status,
    isDefault: p.isDefault
  }));
});

async function printContent({ printerName, content, copies = 1 }) {
  let printWindow;
  try {
    const printOptions = {
      silent: true,
      printBackground: true,
      copies: Math.max(1, Number(copies) || 1),
    };

    if (printerName && printerName.trim()) {
      printOptions.deviceName = printerName.trim();
    }

    // Create a hidden window for printing
    printWindow = new BrowserWindow({
      show: false,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
      }
    });

    // Load the print content
    await printWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(content)}`);

    await new Promise((resolve, reject) => {
      printWindow.webContents.print(printOptions, (success, errorType) => {
        if (success) {
          resolve();
        } else {
          reject(new Error(errorType || 'Printing failed'));
        }
      });
    });

    return { success: true };
  } catch (error) {
    console.error('Print error:', error);
    return { success: false, error: error.message };
  } finally {
    if (printWindow && !printWindow.isDestroyed()) {
      printWindow.close();
    }
  }
}

ipcMain.handle('print-kot', async (_event, { printerName, content, copies = 1 }) => {
  try {
    return await printContent({ printerName, content, copies });
  } catch (error) {
    console.error('Print error:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('print-bill', async (_event, { printerName, content, copies = 1 }) => {
  try {
    return await printContent({ printerName, content, copies });
  } catch (error) {
    console.error('Print error:', error);
    return { success: false, error: error.message };
  }
});

// Check if app is online/offline
ipcMain.handle('check-online-status', async () => {
  try {
    await require('dns').promises.resolve('google.com');
    return { isOnline: true };
  } catch (_error) {
    return { isOnline: false };
  }
});
