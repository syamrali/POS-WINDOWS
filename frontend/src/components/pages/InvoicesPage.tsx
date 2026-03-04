import { useState, useEffect } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "../ui/card";
import { Button } from "../ui/button";
import { Badge } from "../ui/badge";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { ScrollArea } from "../ui/scroll-area";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { Calendar, Printer, Search, Filter, ArrowUpDown } from "lucide-react";
import { useRestaurant } from "../../contexts/RestaurantContext";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../ui/dialog";
import * as api from "../../services/api";

// Define the invoice type
interface OrderItem {
  id: string;
  name: string;
  price: number;
  category: string;
  department: string;
  quantity: number;
  sentToKitchen?: boolean;
}

interface Invoice {
  id: string;
  billNumber: string;
  orderType: 'dine-in' | 'takeaway';
  tableName?: string;
  items: OrderItem[];
  subtotal: number;
  tax: number;
  total: number;
  timestamp: string | Date;
}

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\"/g, "&quot;")
    .replace(/'/g, "&#39;");

const formatReceiptDateTime = (date: Date): string => {
  const day = String(date.getDate()).padStart(2, "0");
  const month = date.toLocaleString("en-US", { month: "short" });
  const year = date.getFullYear();
  const minutes = String(date.getMinutes()).padStart(2, "0");
  const hour24 = date.getHours();
  const hour12 = hour24 % 12 || 12;
  const amPm = hour24 >= 12 ? "PM" : "AM";
  return `${day}-${month}-${year} ${String(hour12).padStart(2, "0")}:${minutes} ${amPm}`;
};

const toDisplayInvoiceNumber = (rawBillNumber: string): string => {
  const digits = rawBillNumber.replace(/\D/g, "");
  const tail = (digits.slice(-4) || "0001").padStart(4, "0");
  return `INV/B1/4/${tail}`;
};

const formatOrderTypeLabel = (orderType: "dine-in" | "takeaway"): string =>
  orderType === "dine-in" ? "Dine-In" : "Takeaway";
export function InvoicesPage() {
  const { invoices } = useRestaurant();
  const [searchTerm, setSearchTerm] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [sortBy, setSortBy] = useState("latest");
  const [selectedInvoice, setSelectedInvoice] = useState<Invoice | null>(null);
  const [showInvoiceDialog, setShowInvoiceDialog] = useState(false);
  const [restaurantSettings, setRestaurantSettings] = useState<api.RestaurantSettings | null>(null);
  const [logoData, setLogoData] = useState<string | null>(null);
  const { billConfig } = useRestaurant();

  // Load restaurant settings and logo
  useEffect(() => {
    const loadSettings = async () => {
      try {
        const settings = await api.getRestaurantSettings();
        setRestaurantSettings(settings);
        
        // Load logo if exists
        try {
          const logoResponse = await api.getLogo();
          setLogoData(logoResponse.logoData);
        } catch (err) {
          // Logo not found, ignore
          console.log('No logo configured');
        }
      } catch (err) {
        console.error("Failed to load restaurant settings", err);
      }
    };
    loadSettings();
  }, []);

  const filteredInvoices = invoices.filter((invoice: Invoice) => {
    // Handle potential timestamp conversion issues
    let invoiceTimestamp: Date;
    try {
      if (typeof invoice.timestamp === 'string') {
        // Handle ISO string format
        invoiceTimestamp = new Date(invoice.timestamp);
      } else {
        // Assume it's already a Date object
        invoiceTimestamp = new Date(invoice.timestamp);
      }
    } catch (e) {
      console.error("Error parsing timestamp for invoice:", invoice, e);
      return false; // Skip this invoice if timestamp is invalid
    }

    const matchesSearch = invoice.billNumber.toLowerCase().includes(searchTerm.toLowerCase()) ||
                         (invoice.tableName && invoice.tableName.toLowerCase().includes(searchTerm.toLowerCase()));
    
    let matchesDate = true;
    if (startDate) {
      const start = new Date(startDate);
      start.setHours(0, 0, 0, 0);
      matchesDate = matchesDate && invoiceTimestamp >= start;
    }
    if (endDate) {
      const end = new Date(endDate);
      end.setHours(23, 59, 59, 999);
      matchesDate = matchesDate && invoiceTimestamp <= end;
    }

    return matchesSearch && matchesDate;
  }).sort((a: Invoice, b: Invoice) => {
    // Parse timestamps for sorting
    const getTimestamp = (invoice: Invoice) => {
      try {
        const timestamp = typeof invoice.timestamp === 'string' 
          ? new Date(invoice.timestamp) 
          : new Date(invoice.timestamp);
        return timestamp.getTime();
      } catch (e) {
        return 0;
      }
    };

    switch (sortBy) {
      case "latest":
        return getTimestamp(b) - getTimestamp(a); // Newest first
      case "oldest":
        return getTimestamp(a) - getTimestamp(b); // Oldest first
      case "dine-in":
        if (a.orderType === "dine-in" && b.orderType !== "dine-in") return -1;
        if (a.orderType !== "dine-in" && b.orderType === "dine-in") return 1;
        return getTimestamp(b) - getTimestamp(a); // Secondary sort by latest
      case "takeaway":
        if (a.orderType === "takeaway" && b.orderType !== "takeaway") return -1;
        if (a.orderType !== "takeaway" && b.orderType === "takeaway") return 1;
        return getTimestamp(b) - getTimestamp(a); // Secondary sort by latest
      default:
        return getTimestamp(b) - getTimestamp(a);
    }
  });

  const totalRevenue = filteredInvoices.reduce((sum: number, inv: Invoice) => {
    // Handle potential NaN values
    const total = isNaN(inv.total) ? 0 : inv.total;
    return sum + total;
  }, 0);
  
  const totalOrders = filteredInvoices.length;
  const dineInOrders = filteredInvoices.filter((inv: Invoice) => inv.orderType === "dine-in").length;
  const takeawayOrders = filteredInvoices.filter((inv: Invoice) => inv.orderType === "takeaway").length;

  const printInvoice = (invoice: Invoice) => {
    const billWindow = window.open('', '', 'width=300,height=600');
    if (!billWindow) return;

    const billContent = generateBillContent(invoice);
    billWindow.document.write(billContent);
    billWindow.document.close();
    billWindow.print();
  };

    const generateBillContent = (invoice: Invoice) => {
    let invoiceTimestamp: Date;
    try {
      invoiceTimestamp = typeof invoice.timestamp === "string" ? new Date(invoice.timestamp) : new Date(invoice.timestamp);
    } catch (e) {
      console.error("Error parsing timestamp for invoice:", invoice, e);
      invoiceTimestamp = new Date();
    }

    const displayInvoiceNumber = toDisplayInvoiceNumber(invoice.billNumber || "");
    const paperSize = billConfig.paperSize || "80mm";
    const receiptWidth = paperSize === "58mm" ? "58mm" : paperSize === "112mm" ? "112mm" : "80mm";
    const is58mm = paperSize === "58mm";
    const is112mm = paperSize === "112mm";
    const bodyPadding = is58mm ? "6px" : is112mm ? "12px" : "9px";
    const bodyFontSize = is58mm ? "11px" : is112mm ? "14px" : "12px";
    const shopNameSize = is58mm ? "22px" : is112mm ? "36px" : "30px";
    const invoiceTitleSize = is58mm ? "15px" : is112mm ? "22px" : "18px";
    const logoMaxWidth = is58mm ? "70px" : is112mm ? "140px" : "110px";
    const watermarkSize = is58mm ? "38mm" : is112mm ? "72mm" : "52mm";
    const itemColWidth = is58mm ? "39%" : is112mm ? "54%" : "46%";
    const qtyColWidth = is58mm ? "17%" : is112mm ? "12%" : "14%";
    const priceColWidth = is58mm ? "22%" : is112mm ? "17%" : "20%";
    const amountColWidth = is58mm ? "22%" : is112mm ? "17%" : "20%";
    const productCount = (invoice.items || []).length;
    const totalQuantity = (invoice.items || []).reduce((sum, item) => sum + (item.quantity || 0), 0);
    const logoHeaderHtml =
      billConfig.displayLogoInHeader && logoData
        ? `<div class="logo-wrap"><img src="${logoData}" alt="Logo" class="logo"/></div>`
        : "";
    const watermarkHtml = logoData
      ? `<div class="watermark"><img src="${logoData}" alt="Watermark logo" class="watermark-logo"/></div>`
      : "";

    return `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <title>Invoice - ${displayInvoiceNumber}</title>
  <style>
    @media print { @page { margin: 0; size: ${receiptWidth} auto; } }
    body {
      width: ${receiptWidth};
      font-family: Arial, Helvetica, sans-serif;
      font-size: ${bodyFontSize};
      margin: 0;
      padding: ${bodyPadding};
      box-sizing: border-box;
      color: #000;
    }
    .bill-content {
      position: relative;
      overflow: hidden;
    }
    .content-layer {
      position: relative;
      z-index: 1;
    }
    .center { text-align: center; }
    .shop-name { font-size: ${shopNameSize}; font-weight: 700; line-height: 1.1; }
    .shop-line { margin-top: 2px; font-size: ${bodyFontSize}; }
    .logo-wrap { text-align: center; margin-bottom: 6px; }
    .logo { max-width: ${logoMaxWidth}; max-height: 60px; }
    .watermark {
      position: absolute;
      inset: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      opacity: 0.07;
      pointer-events: none;
      z-index: 0;
    }
    .watermark-logo {
      width: ${watermarkSize};
      max-width: 90%;
      object-fit: contain;
    }
    .line { border-top: 1px solid #000; margin: 8px 0; }
    .invoice-title { text-align: center; font-weight: 700; font-size: ${invoiceTitleSize}; margin: 6px 0; }
    .info-row { margin: 3px 0; font-size: ${bodyFontSize}; }
    .label-strong { font-weight: 700; }
    .items-table {
      width: 100%;
      border-collapse: collapse;
      table-layout: fixed;
      margin-top: 8px;
    }
    .items-table th, .items-table td {
      padding: 4px 0;
      vertical-align: top;
      font-size: ${bodyFontSize};
    }
    .items-table thead th {
      border-bottom: 1px solid #000;
      font-weight: 700;
      text-align: left;
    }
    .items-table th:nth-child(1), .items-table td:nth-child(1) { width: ${itemColWidth}; padding-right: 4px; }
    .items-table th:nth-child(2), .items-table td:nth-child(2) { width: ${qtyColWidth}; }
    .items-table th:nth-child(3), .items-table td:nth-child(3) { width: ${priceColWidth}; }
    .items-table th:nth-child(4), .items-table td:nth-child(4) { width: ${amountColWidth}; }
    .item-title { white-space: normal; word-break: break-word; }
    .text-right { text-align: right; white-space: nowrap; }
    .summary-row {
      display: flex;
      justify-content: space-between;
      font-size: ${bodyFontSize};
      margin: 4px 0;
      font-weight: 700;
    }
    .payments-title { font-size: ${bodyFontSize}; font-weight: 700; margin-top: 16px; }
    .payments-row, .count-row {
      display: flex;
      justify-content: space-between;
      margin: 4px 0;
      font-size: ${bodyFontSize};
    }
    .footer-center { text-align: center; margin-top: 8px; }
  </style>
</head>
<body>
  <div class="bill-content">
    ${watermarkHtml}
    <div class="content-layer">
      <div class="center">
        ${logoHeaderHtml}
        <div class="shop-name">${escapeHtml(restaurantSettings?.restaurantName || "BlackBox")}</div>
        ${restaurantSettings?.address ? `<div class="shop-line">${escapeHtml(restaurantSettings.address)}</div>` : ""}
        ${restaurantSettings?.phone ? `<div class="shop-line">Phone No.: ${escapeHtml(restaurantSettings.phone)}</div>` : ""}
        ${restaurantSettings?.email ? `<div class="shop-line">Email: ${escapeHtml(restaurantSettings.email)}</div>` : ""}
      </div>
      <div class="line"></div>
      <div class="invoice-title">Invoice</div>
      <div class="info-row"><span class="label-strong">Invoice No.: ${escapeHtml(displayInvoiceNumber)}</span></div>
      <div class="info-row">Date: ${formatReceiptDateTime(invoiceTimestamp)}</div>
      <div class="info-row">Order Type: ${formatOrderTypeLabel(invoice.orderType)}</div>
      <div class="info-row">Table No. : ${escapeHtml(invoice.tableName || "N/A")}</div>

      <table class="items-table">
        <thead>
          <tr>
            <th>Product/Service</th>
            <th class="text-right">Qty</th>
            <th class="text-right">Price</th>
            <th class="text-right">Amount</th>
          </tr>
        </thead>
        <tbody>
          ${(invoice.items || [])
            .map(
              (item: OrderItem) => `
                <tr>
                  <td><div class="item-title">${escapeHtml(item.name || "Unknown Item")}</div></td>
                  <td class="text-right">${item.quantity || 0} Each</td>
                  <td class="text-right">&#8377;${(item.price || 0).toFixed(2)}</td>
                  <td class="text-right">&#8377;${((item.quantity || 0) * (item.price || 0)).toFixed(2)}</td>
                </tr>
              `
            )
            .join("")}
        </tbody>
      </table>

      <div class="line"></div>
      <div class="summary-row"><span>Total Amount:</span><span>&#8377;${(invoice.total || 0).toFixed(2)}</span></div>

      <div class="payments-title">Payments:</div>
      <div class="payments-row"><span>Cash</span><span>&#8377;${(invoice.total || 0).toFixed(2)}</span></div>

      <div class="count-row"><span>Total No. of Products/Services:</span><span>${productCount}</span></div>
      <div class="count-row"><span>Total Quantity:</span><span>${totalQuantity}</span></div>
      <div class="line"></div>
      <div class="footer-center">Thank You! Visit Again.</div>
      <div class="footer-center">Generated by Quick Billing</div>
      <div class="footer-center">${formatReceiptDateTime(new Date())}</div>
    </div>
  </div>
</body>
</html>`;
  };

  const clearFilters = () => {
    setSearchTerm("");
    setStartDate("");
    setEndDate("");
  };

  return (
    <div className="h-full overflow-y-auto">
      <div className="p-6">
      <div className="mb-6">
        <h2 className="text-gray-900 mb-2">Invoices</h2>
        <p className="text-muted-foreground">View and manage all generated bills</p>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-6">
        <Card className="border" style={{ backgroundColor: '#6D977310', borderColor: '#6D9773' }}>
          <CardContent className="p-6">
            <p className="text-muted-foreground mb-1">Total Revenue</p>
            <p style={{ color: '#0C3B2E' }}>₹{totalRevenue.toFixed(2)}</p>
          </CardContent>
        </Card>

        <Card className="bg-gradient-to-br from-blue-50 to-cyan-50 border-blue-100">
          <CardContent className="p-6">
            <p className="text-muted-foreground mb-1">Total Orders</p>
            <p className="text-blue-600">{totalOrders}</p>
          </CardContent>
        </Card>

        <Card className="bg-gradient-to-br from-green-50 to-emerald-50 border-green-100">
          <CardContent className="p-6">
            <p className="text-muted-foreground mb-1">Dine-In</p>
            <p className="text-green-600">{dineInOrders}</p>
          </CardContent>
        </Card>

        <Card className="bg-gradient-to-br from-orange-50 to-amber-50 border-orange-100">
          <CardContent className="p-6">
            <p className="text-muted-foreground mb-1">Takeaway</p>
            <p className="text-orange-600">{takeawayOrders}</p>
          </CardContent>
        </Card>
      </div>

      {/* Filters */}
      <Card className="mb-6">
        <CardContent className="p-4">
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex-1 min-w-[200px] space-y-1">
              <Label htmlFor="search" className="text-xs">Search</Label>
              <div className="relative">
                <Search className="absolute left-2 top-1/2 transform -translate-y-1/2 size-3 text-muted-foreground" />
                <Input
                  id="search"
                  placeholder="Bill number, table..."
                  value={searchTerm}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setSearchTerm(e.target.value)}
                  className="pl-8 h-9 text-sm"
                />
              </div>
            </div>

            <div className="w-[140px] space-y-1">
              <Label htmlFor="start-date" className="text-xs">Start Date</Label>
              <div className="relative">
                <Calendar className="absolute left-2 top-1/2 transform -translate-y-1/2 size-3 text-muted-foreground" />
                <Input
                  id="start-date"
                  type="date"
                  value={startDate}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setStartDate(e.target.value)}
                  className="pl-8 h-9 text-sm"
                />
              </div>
            </div>

            <div className="w-[140px] space-y-1">
              <Label htmlFor="end-date" className="text-xs">End Date</Label>
              <div className="relative">
                <Calendar className="absolute left-2 top-1/2 transform -translate-y-1/2 size-3 text-muted-foreground" />
                <Input
                  id="end-date"
                  type="date"
                  value={endDate}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setEndDate(e.target.value)}
                  className="pl-8 h-9 text-sm"
                />
              </div>
            </div>

            <div className="w-[160px] space-y-1">
              <Label htmlFor="sort-by" className="text-xs">Sort By</Label>
              <div className="relative">
                <ArrowUpDown className="absolute left-2 top-1/2 transform -translate-y-1/2 size-3 text-muted-foreground z-10" />
                <Select value={sortBy} onValueChange={setSortBy}>
                  <SelectTrigger id="sort-by" className="pl-8 h-9 text-sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="latest">Latest First</SelectItem>
                    <SelectItem value="oldest">Oldest First</SelectItem>
                    <SelectItem value="dine-in">Dine-In First</SelectItem>
                    <SelectItem value="takeaway">Takeaway First</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <Button variant="outline" onClick={clearFilters} size="sm" className="h-9">
              <Filter className="size-3 mr-1" />
              Clear
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Invoices List */}
      <Card>
        <CardHeader>
          <CardTitle>All Invoices ({filteredInvoices.length})</CardTitle>
        </CardHeader>
        <CardContent>
          <ScrollArea className="h-[calc(100vh-500px)]">
            <div className="space-y-3">
              {filteredInvoices.map((invoice: Invoice) => {
                // Handle timestamp conversion
                let invoiceTimestamp: Date;
                try {
                  if (typeof invoice.timestamp === 'string') {
                    invoiceTimestamp = new Date(invoice.timestamp);
                  } else {
                    invoiceTimestamp = new Date(invoice.timestamp);
                  }
                } catch (e) {
                  console.error("Error parsing timestamp for invoice:", invoice, e);
                  invoiceTimestamp = new Date();
                }

                return (
                  <div
                    key={invoice.id}
                    className="flex items-center justify-between p-4 border rounded-lg hover:bg-gray-50 transition-colors cursor-pointer"
                    onClick={() => {
                      setSelectedInvoice(invoice);
                      setShowInvoiceDialog(true);
                    }}
                  >
                    <div className="flex-1">
                      <div className="flex items-center gap-3 mb-2">
                        <p className="text-gray-900">{invoice.billNumber}</p>
                        <Badge
                          variant="outline"
                          className={
                            invoice.orderType === "dine-in"
                              ? "bg-green-50 text-green-700 border-green-200"
                              : "bg-orange-50 text-orange-700 border-orange-200"
                          }
                        >
                          {invoice.orderType}
                        </Badge>
                        {invoice.tableName && (
                          <Badge variant="secondary">{invoice.tableName}</Badge>
                        )}
                      </div>
                      <div className="flex gap-4 text-muted-foreground">
                        <span>{invoiceTimestamp.toLocaleDateString()}</span>
                        <span>{invoiceTimestamp.toLocaleTimeString()}</span>
                        <span>{(invoice.items || []).length} items</span>
                      </div>
                    </div>
                    <div className="flex items-center gap-4">
                      <p style={{ color: '#0C3B2E' }}>₹{(invoice.total || 0).toFixed(2)}</p>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={(e: React.MouseEvent<HTMLButtonElement>) => {
                          e.stopPropagation();
                          printInvoice(invoice);
                        }}
                      >
                        <Printer className="size-4" />
                      </Button>
                    </div>
                  </div>
                );
              })}

              {filteredInvoices.length === 0 && (
                <div className="text-center py-12 text-muted-foreground">
                  <p>No invoices found</p>
                </div>
              )}
            </div>
          </ScrollArea>
        </CardContent>
      </Card>

      {/* Invoice Details Dialog - Shows Bill Preview */}
      <Dialog open={showInvoiceDialog} onOpenChange={setShowInvoiceDialog}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto p-6">
          <DialogHeader>
            <DialogTitle>Bill Preview - {selectedInvoice?.billNumber}</DialogTitle>
            <DialogDescription>
              {selectedInvoice && (
                (() => {
                  try {
                    if (typeof selectedInvoice.timestamp === 'string') {
                      return new Date(selectedInvoice.timestamp).toLocaleString();
                    } else {
                      return new Date(selectedInvoice.timestamp).toLocaleString();
                    }
                  } catch (e) {
                    return "Invalid Date";
                  }
                })()
              )}
            </DialogDescription>
          </DialogHeader>
          {selectedInvoice && (
            <div className="space-y-4 py-4">
              {/* Bill Preview */}
              <div 
                className="border-2 border-dashed border-gray-300 rounded-lg p-6 bg-white"
                style={{
                  fontFamily: "'Courier New', monospace",
                  fontSize: "12px",
                  maxWidth: "80mm",
                  margin: "0 auto"
                }}
              >
                {/* Header */}
                <div style={{ textAlign: "center", borderBottom: "2px dashed #000", paddingBottom: "10px", marginBottom: "10px" }}>
                  <div style={{ fontSize: "18px", fontWeight: "bold" }}>
                    {restaurantSettings?.restaurantName || 'RESTAURANT POS'}
                  </div>
                  {restaurantSettings?.address && (
                    <div style={{ fontSize: "10px", marginTop: "3px" }}>{restaurantSettings.address}</div>
                  )}
                  {restaurantSettings?.phone && (
                    <div style={{ fontSize: "10px" }}>Ph: {restaurantSettings.phone}</div>
                  )}
                  {restaurantSettings?.email && (
                    <div style={{ fontSize: "10px" }}>Email: {restaurantSettings.email}</div>
                  )}
                  {restaurantSettings?.gstin && (
                    <div style={{ fontSize: "10px", fontWeight: 600 }}>GSTIN: {restaurantSettings.gstin}</div>
                  )}
                </div>

                {/* Info */}
                <div style={{ margin: "10px 0", fontSize: "11px" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", margin: "3px 0" }}>
                    <span>Bill No:</span>
                    <span>{selectedInvoice.billNumber}</span>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", margin: "3px 0" }}>
                    <span>Date:</span>
                    <span>
                      {(() => {
                        try {
                          const timestamp = typeof selectedInvoice.timestamp === 'string' 
                            ? new Date(selectedInvoice.timestamp) 
                            : new Date(selectedInvoice.timestamp);
                          return `${timestamp.toLocaleDateString()} ${timestamp.toLocaleTimeString()}`;
                        } catch (e) {
                          return "Invalid Date";
                        }
                      })()}
                    </span>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", margin: "3px 0" }}>
                    <span>Type:</span>
                    <span>{selectedInvoice.orderType.toUpperCase()}</span>
                  </div>
                  {selectedInvoice.tableName && (
                    <div style={{ display: "flex", justifyContent: "space-between", margin: "3px 0" }}>
                      <span>Table:</span>
                      <span>{selectedInvoice.tableName}</span>
                    </div>
                  )}
                </div>

                {/* Items */}
                <div style={{ borderTop: "2px dashed #000", padding: "10px 0" }}>
                  {(selectedInvoice.items || []).map((item: OrderItem, idx: number) => (
                    <div key={idx} style={{ display: "flex", justifyContent: "space-between", margin: "5px 0" }}>
                      <div style={{ flex: 2 }}>
                        <div>{item.name || 'Unknown Item'}</div>
                        <div style={{ fontSize: "10px" }}>
                          {item.quantity || 0} x ₹{(item.price || 0).toFixed(2)}
                        </div>
                      </div>
                      <div style={{ textAlign: "right" }}>₹{((item.quantity || 0) * (item.price || 0)).toFixed(2)}</div>
                    </div>
                  ))}
                </div>

                {/* Totals */}
                <div style={{ borderTop: "2px dashed #000", borderBottom: "2px dashed #000", padding: "10px 0", margin: "10px 0" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", margin: "5px 0" }}>
                    <span>Subtotal:</span>
                    <span>₹{(selectedInvoice.subtotal || 0).toFixed(2)}</span>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", margin: "5px 0" }}>
                    <span>
                      GST ({selectedInvoice.subtotal > 0 ? ((selectedInvoice.tax / selectedInvoice.subtotal) * 100).toFixed(2) : '0.00'}%):
                    </span>
                    <span>₹{(selectedInvoice.tax || 0).toFixed(2)}</span>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", margin: "5px 0", fontSize: "16px", fontWeight: "bold", marginTop: "10px" }}>
                    <span>TOTAL:</span>
                    <span>₹{(selectedInvoice.total || 0).toFixed(2)}</span>
                  </div>
                </div>

                {/* Footer */}
                <div style={{ textAlign: "center", marginTop: "15px", fontSize: "10px" }}>
                  <div>Thank you for dining with us!</div>
                  <div>Please visit again</div>
                </div>
              </div>

              {/* Print Button */}
              <Button
                onClick={() => printInvoice(selectedInvoice)}
                className="w-full text-white"
                style={{ backgroundColor: '#6D9773' }}
              >
                <Printer className="size-4 mr-2" />
                Print Bill
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>
      </div>
    </div>
  );
}
