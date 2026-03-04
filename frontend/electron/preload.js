const { contextBridge, ipcRenderer } = require('electron');
const fs = require('fs');
const path = require('path');

const DEFAULT_BACKEND_URL = 'http://127.0.0.1:5000';
const DEFAULT_LOCAL_MODE = true;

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

console.log('Preload script loaded, backend URL:', BACKEND_URL, 'local mode:', LOCAL_MODE);

// Expose protected methods that allow the renderer process to use
// the ipcRenderer without exposing the entire object
contextBridge.exposeInMainWorld('electron', {
  // Backend configuration
  getBackendUrl: () => BACKEND_URL,
  isLocalMode: LOCAL_MODE,
  
  // Printer APIs
  getPrinters: () => ipcRenderer.invoke('get-printers'),
  printKOT: (printerName, content, copies = 1) => 
    ipcRenderer.invoke('print-kot', { printerName, content, copies }),
  printBill: (printerName, content, copies = 1) => 
    ipcRenderer.invoke('print-bill', { printerName, content, copies }),
  
  // Network status
  checkOnlineStatus: () => ipcRenderer.invoke('check-online-status'),
  
  // App info
  platform: process.platform,
  isElectron: true
});
