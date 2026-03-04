// TypeScript declarations for Electron API exposed via preload
export interface ElectronAPI {
  getBackendUrl: () => string;
  isLocalMode: boolean;
  getPrinters: () => Promise<Printer[]>;
  printKOT: (printerName: string | null | undefined, content: string, copies?: number) => Promise<PrintResult>;
  printBill: (printerName: string | null | undefined, content: string, copies?: number) => Promise<PrintResult>;
  checkOnlineStatus: () => Promise<{ isOnline: boolean }>;
  platform: string;
  isElectron: boolean;
}

export interface Printer {
  name: string;
  displayName: string;
  description: string;
  status: number;
  isDefault: boolean;
}

export interface PrintResult {
  success: boolean;
  error?: string;
}

declare global {
  interface Window {
    electron?: ElectronAPI;
  }
}

export {};
