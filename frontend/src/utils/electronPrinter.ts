// Utility to interact with Electron printer APIs
// Fallback to web printing when not running in Electron

type Printer = {
  name: string;
  displayName?: string;
  description?: string;
  status?: number;
  isDefault?: boolean;
};

type PrintResult = {
  success: boolean;
  error?: string;
};

export const isElectronApp = (): boolean => {
  return typeof window !== 'undefined' && window.electron?.isElectron === true;
};

export const getPrinters = async (): Promise<Printer[]> => {
  if (isElectronApp() && window.electron) {
    try {
      const printers = await window.electron.getPrinters();
      return printers;
    } catch (error) {
      console.error('Failed to get printers:', error);
      return [];
    }
  }
  // Fallback for web version
  return [];
};

export const printKOT = async (
  printerName: string | null | undefined,
  content: string,
  copies: number = 1
): Promise<PrintResult> => {
  if (isElectronApp() && window.electron) {
    try {
      const result = await window.electron.printKOT(printerName, content, copies);
      return result;
    } catch (error) {
      console.error('Failed to print KOT:', error);
      return { success: false, error: String(error) };
    }
  }
  // Fallback to browser print dialog
  const printWindow = window.open('', '_blank');
  if (printWindow) {
    printWindow.document.write(content);
    printWindow.document.close();
    printWindow.print();
    return { success: true };
  }
  return { success: false, error: 'Failed to open print window' };
};

export const printBill = async (
  printerName: string | null | undefined,
  content: string,
  copies: number = 1
): Promise<PrintResult> => {
  if (isElectronApp() && window.electron) {
    try {
      const result = await window.electron.printBill(printerName, content, copies);
      return result;
    } catch (error) {
      console.error('Failed to print bill:', error);
      return { success: false, error: String(error) };
    }
  }
  // Fallback to browser print dialog
  const printWindow = window.open('', '_blank');
  if (printWindow) {
    printWindow.document.write(content);
    printWindow.document.close();
    printWindow.print();
    return { success: true };
  }
  return { success: false, error: 'Failed to open print window' };
};

export const checkOnlineStatus = async (): Promise<boolean> => {
  if (isElectronApp() && window.electron) {
    try {
      const result = await window.electron.checkOnlineStatus();
      return result.isOnline;
    } catch (error) {
      console.error('Failed to check online status:', error);
      return navigator.onLine;
    }
  }
  return navigator.onLine;
};

// Helper to generate KOT HTML content
export const generateKOTContent = (
  kotNumber: number,
  tableName: string,
  items: Array<{ name: string; quantity: number; department: string }>,
  restaurantName: string
) => {
  const now = new Date().toLocaleString();
  
  return `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="UTF-8">
      <style>
        @page { margin: 0; }
        body { 
          font-family: Arial, Helvetica, sans-serif; 
          margin: 10px;
          font-size: 13px;
          font-weight: 600;
          line-height: 1.35;
        }
        .header { text-align: center; border-bottom: 2px dashed #000; padding-bottom: 10px; margin-bottom: 10px; }
        .title { font-size: 16px; font-weight: bold; }
        .info { margin: 5px 0; }
        .items { margin: 10px 0; }
        .item { display: flex; justify-content: space-between; margin: 3px 0; }
        .footer { border-top: 2px dashed #000; margin-top: 10px; padding-top: 10px; text-align: center; }
      </style>
    </head>
    <body>
      <div class="header">
        <div class="title">${restaurantName}</div>
        <div class="title">KITCHEN ORDER TICKET</div>
      </div>
      <div class="info"><strong>KOT #:</strong> ${kotNumber}</div>
      <div class="info"><strong>Table:</strong> ${tableName}</div>
      <div class="info"><strong>Time:</strong> ${now}</div>
      <div class="items">
        ${items.map(item => `
          <div class="item">
            <span>${item.quantity}x ${item.name}</span>
            <span>${item.department}</span>
          </div>
        `).join('')}
      </div>
      <div class="footer">*** END OF KOT ***</div>
    </body>
    </html>
  `;
};

// Helper to generate Bill HTML content
export const generateBillContent = (
  billNumber: string,
  orderType: string,
  tableName: string | undefined,
  items: Array<{ name: string; quantity: number; price: number }>,
  subtotal: number,
  tax: number,
  total: number,
  restaurantName: string,
  restaurantAddress?: string
) => {
  const now = new Date().toLocaleString();
  
  return `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="UTF-8">
      <style>
        @page { margin: 0; }
        body { 
          font-family: Arial, Helvetica, sans-serif; 
          margin: 10px;
          font-size: 13px;
          font-weight: 600;
          line-height: 1.35;
        }
        .header { text-align: center; border-bottom: 2px solid #000; padding-bottom: 10px; margin-bottom: 10px; }
        .title { font-size: 18px; font-weight: bold; }
        .address { font-size: 10px; }
        .info { margin: 5px 0; }
        .items { margin: 10px 0; border-top: 1px dashed #000; border-bottom: 1px dashed #000; padding: 10px 0; }
        .item { display: flex; justify-content: space-between; margin: 3px 0; }
        .totals { margin-top: 10px; }
        .total-row { display: flex; justify-content: space-between; margin: 3px 0; }
        .final-total { font-size: 14px; font-weight: bold; border-top: 2px solid #000; padding-top: 5px; margin-top: 5px; }
        .footer { border-top: 2px solid #000; margin-top: 10px; padding-top: 10px; text-align: center; }
      </style>
    </head>
    <body>
      <div class="header">
        <div class="title">${restaurantName}</div>
        ${restaurantAddress ? `<div class="address">${restaurantAddress}</div>` : ''}
        <div style="margin-top: 5px;"><strong>TAX INVOICE</strong></div>
      </div>
      <div class="info"><strong>Bill #:</strong> ${billNumber}</div>
      <div class="info"><strong>Type:</strong> ${orderType}</div>
      ${tableName ? `<div class="info"><strong>Table:</strong> ${tableName}</div>` : ''}
      <div class="info"><strong>Date:</strong> ${now}</div>
      <div class="items">
        ${items.map(item => `
          <div class="item">
            <span>${item.quantity}x ${item.name}</span>
            <span>₹${(item.price * item.quantity).toFixed(2)}</span>
          </div>
        `).join('')}
      </div>
      <div class="totals">
        <div class="total-row">
          <span>Subtotal:</span>
          <span>₹${subtotal.toFixed(2)}</span>
        </div>
        <div class="total-row">
          <span>Tax:</span>
          <span>₹${tax.toFixed(2)}</span>
        </div>
        <div class="total-row final-total">
          <span>TOTAL:</span>
          <span>₹${total.toFixed(2)}</span>
        </div>
      </div>
      <div class="footer">
        <div>Thank you for your visit!</div>
        <div style="margin-top: 5px;">*** PAID ***</div>
      </div>
    </body>
    </html>
  `;
};
