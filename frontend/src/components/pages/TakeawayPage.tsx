import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "../ui/card";
import { Button } from "../ui/button";
import { Badge } from "../ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "../ui/dialog";
import { Plus, ShoppingCart, Trash2, Printer, Clock, Search, RotateCcw } from "lucide-react";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { useRestaurant } from "../../contexts/RestaurantContext";
import * as api from "../../services/api";
import { MenuItem, Table, Offer, OfferCategory } from "../../types";
import { isElectronApp, printBill as directPrintBill, printKOT as directPrintKOT } from "../../utils/electronPrinter";

interface CartItem {
  id: string;
  name: string;
  price: number;
  quantity: number;
  sentToKitchen?: boolean;
  department?: string;
  printedQuantity?: number; // Track quantity already printed on KOT
  isOffer?: boolean; // Flag to identify offers
  offerItems?: Array<{ // Store offer item details for KOT printing
    name: string;
    quantity: number;
    itemType?: string;
  }>;
}

// Define interface for pending orders
interface PendingOrder {
  id: string;
  invoiceNumber: string;
  items: CartItem[];
  subtotal: number;
  tax: number;
  total: number;
  timestamp: Date;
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

const formatKotDateTime = (date: Date): string => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  const seconds = String(date.getSeconds()).padStart(2, "0");
  return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`;
};

const toDisplayInvoiceNumber = (rawBillNumber: string): string => {
  const digits = rawBillNumber.replace(/\D/g, "");
  const tail = (digits.slice(-4) || "0001").padStart(4, "0");
  return `INV/B1/4/${tail}`;
};
export const TakeawayPage: React.FC = () => {
  const {
    tables,
    addItemsToTable,
    getTableOrder,
    completeTableOrder,
    markItemsAsSent,
    addInvoice,
    kotConfig,
    billConfig,
  } = useRestaurant();

  const [menuItems, setMenuItems] = useState<MenuItem[]>([]);
  const [offers, setOffers] = useState<Offer[]>([]);
  const [offerCategories, setOfferCategories] = useState<OfferCategory[]>([]);
  const [categories, setCategories] = useState<string[]>(["All"]);
  const [selectedCategory, setSelectedCategory] = useState("All");
  const [searchQuery, setSearchQuery] = useState("");
  const [showBillDialog, setShowBillDialog] = useState(false);
  const [showHoldDialog, setShowHoldDialog] = useState(false);
  const [showRecallDialog, setShowRecallDialog] = useState(false);
  const [currentOrder, setCurrentOrder] = useState<CartItem[]>([]);
  const [pendingOrders, setPendingOrders] = useState<PendingOrder[]>([]);
  const [selectedPendingOrder, setSelectedPendingOrder] = useState<PendingOrder | null>(null);
  const [currentTime, setCurrentTime] = useState(Date.now());
  const [restaurantSettings, setRestaurantSettings] = useState<api.RestaurantSettings | null>(null);
  const [logoData, setLogoData] = useState<string | null>(null);
  
  // Choice-based offer selection dialog states
  const [showOfferSelectionDialog, setShowOfferSelectionDialog] = useState(false);
  const [pendingOffer, setPendingOffer] = useState<Offer | null>(null);
  const [offerSelections, setOfferSelections] = useState<Record<number, { itemId: string; itemName: string; itemPrice: number }>>({});

  // Update time every minute for real-time display
  useEffect(() => {
    const interval = setInterval(() => {
      setCurrentTime(Date.now());
    }, 60000); // Update every minute

    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    let mounted = true;
    const load = async () => {
      try {
        const [items, cats, offersList, offerCats] = await Promise.all([
          api.getMenuItems(), 
          api.getCategories(),
          api.getOffers(),
          api.getOfferCategories()
        ]);
        if (!mounted) return;
        setMenuItems(items || []);
        setOffers((offersList || []).filter((o: Offer) => o.isActive));
        setOfferCategories(offerCats || []);
        const categoryNames = ["All"];
        
        // Add "TODAY'S SPECIALS" if any items are marked as special
        if (items && items.some((i: MenuItem) => i.isSpecial)) {
          categoryNames.push("TODAY'S SPECIALS");
        }
        
        categoryNames.push(...(cats || []).map((c: any) => c.name || c));
        
        if (offersList && offersList.some((o: Offer) => o.isActive)) {
          categoryNames.push("OFFERS");
        }
        setCategories(categoryNames);
      } catch (err) {
        console.error("Failed to load menu data", err);
      }
    };
    load();
    return () => {
      mounted = false;
    };
  }, []);

  // Reset state when component unmounts
  useEffect(() => {
    return () => {
      // Cleanup function when component unmounts
      console.log("TakeawayPage unmounted");
    };
  }, []);

  // Load pending orders from localStorage on component mount
  useEffect(() => {
    const loadPendingOrders = () => {
      try {
        const savedOrders = localStorage.getItem('takeawayPendingOrders');
        if (savedOrders) {
          const parsedOrders = JSON.parse(savedOrders);
          // Convert timestamp strings back to Date objects
          const ordersWithDates = parsedOrders.map((order: any) => ({
            ...order,
            timestamp: new Date(order.timestamp)
          }));
          setPendingOrders(ordersWithDates);
        }
      } catch (err) {
        console.error("Failed to load pending orders from localStorage", err);
      }
    };
    
    loadPendingOrders();
  }, []);

  // Load data when component mounts
  useEffect(() => {
    const loadInitialData = async () => {
      try {
        // Load menu items, categories, offers, offer categories, and restaurant settings
        const [items, cats, offersList, offerCats, settings] = await Promise.all([
          api.getMenuItems(),
          api.getCategories(),
          api.getOffers(),
          api.getOfferCategories(),
          api.getRestaurantSettings()
        ]);
        setMenuItems(items || []);
        setOffers((offersList || []).filter((o: Offer) => o.isActive));
        setOfferCategories(offerCats || []);
        const categoryNames = ["All"];
        
        // Add "TODAY'S SPECIALS" if any items are marked as special
        if (items && items.some((i: MenuItem) => i.isSpecial)) {
          categoryNames.push("TODAY'S SPECIALS");
        }
        
        categoryNames.push(...(cats || []).map((c: any) => c.name || c));
        
        if (offersList && offersList.some((o: Offer) => o.isActive)) {
          categoryNames.push("OFFERS");
        }
        setCategories(categoryNames);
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
        console.error("Failed to load initial data", err);
      }
    };
    
    loadInitialData();
  }, []);

  // Persist pending orders to localStorage
  useEffect(() => {
    const savePendingOrders = () => {
      localStorage.setItem('takeawayPendingOrders', JSON.stringify(pendingOrders));
    };
    
    // Save pending orders whenever they change
    savePendingOrders();
  }, [pendingOrders]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    
    if (selectedCategory === "OFFERS") {
      return [];
    }
    
    const filtered = menuItems.filter((item) => {
      // Handle Today's Specials category
      const byCat = selectedCategory === "All" || 
                   (selectedCategory === "TODAY'S SPECIALS" ? item.isSpecial : item.category === selectedCategory);
      const bySearch =
        !q ||
        item.name?.toLowerCase().includes(q) ||
        item.productCode?.toLowerCase().includes(q) ||
        item.description?.toLowerCase().includes(q);
      return byCat && bySearch;
    });

    // Sort the filtered items by product code
    return filtered.sort((a, b) => a.productCode.localeCompare(b.productCode));
  }, [menuItems, selectedCategory, searchQuery]);

  const filteredOffers = useMemo(() => {
    if (selectedCategory !== "OFFERS" && selectedCategory !== "All") {
      return [];
    }
    
    const q = searchQuery.trim().toLowerCase();
    return offers.filter((offer) => {
      const bySearch =
        !q ||
        offer.name?.toLowerCase().includes(q) ||
        offer.description?.toLowerCase().includes(q);
      return bySearch;
    });
  }, [offers, selectedCategory, searchQuery]);

  const addOfferToOrder = useCallback((offer: Offer) => {
    // Check if offer has any choice-based items
    const hasChoiceItems = offer.items.some(item => item.requiresSelection);
    
    if (hasChoiceItems) {
      // Show selection dialog
      setPendingOffer(offer);
      setOfferSelections({});
      setShowOfferSelectionDialog(true);
      return;
    }
    
    // Regular offer without choice items - add directly
    const offerCartItem: CartItem = {
      id: `offer-${offer.id}`,
      name: offer.name,
      price: offer.offerPrice,
      quantity: 1,
      department: "OFFERS",
      sentToKitchen: false,
      printedQuantity: 0,
      isOffer: true,
      offerItems: offer.items.map(item => ({
        name: item.menuItemName,
        quantity: item.quantity,
        itemType: item.itemType
      }))
    };
    
    setCurrentOrder((prev) => {
      const existing = prev.find((i) => i.id === offerCartItem.id);
      if (existing) {
        return prev.map((i) =>
          i.id === offerCartItem.id ? { ...i, quantity: i.quantity + 1 } : i
        );
      }
      return [...prev, offerCartItem];
    });
  }, []);

  const confirmOfferSelection = useCallback(() => {
    if (!pendingOffer) return;
    
    // Build offer items with selected items for choice-based ones
    const offerItemsList = pendingOffer.items.map((item, index) => {
      if (item.requiresSelection && offerSelections[index]) {
        const selection = offerSelections[index];
        return {
          name: selection.itemName,
          quantity: item.quantity,
          itemType: item.itemType
        };
      }
      return {
        name: item.menuItemName,
        quantity: item.quantity,
        itemType: item.itemType
      };
    });
    
    const offerCartItem: CartItem = {
      id: `offer-${pendingOffer.id}-${Date.now()}`, // Unique ID for each selection
      name: pendingOffer.name,
      price: pendingOffer.offerPrice,
      quantity: 1,
      department: "OFFERS",
      sentToKitchen: false,
      printedQuantity: 0,
      isOffer: true,
      offerItems: offerItemsList
    };
    
    setCurrentOrder((prev) => [...prev, offerCartItem]);
    setShowOfferSelectionDialog(false);
    setPendingOffer(null);
    setOfferSelections({});
  }, [pendingOffer, offerSelections]);

  const getPendingItems = useCallback(() => {
    // If there's a selected pending order (recalled order), calculate items that need KOT
    if (selectedPendingOrder) {
      const pendingItems: CartItem[] = [];
      
      currentOrder.forEach(currentItem => {
        // Find if this item exists in the recalled order
        const pendingItem = selectedPendingOrder.items.find(
          item => item.id === currentItem.id
        );
        
        if (pendingItem) {
          // Item exists in recalled order - check if quantity increased
          const qtyIncrease = currentItem.quantity - pendingItem.quantity;
          if (qtyIncrease > 0) {
            // Only print the increased quantity
            pendingItems.push({
              ...currentItem,
              quantity: qtyIncrease
            });
          }
        } else {
          // New item not in recalled order - print full quantity
          if (!currentItem.sentToKitchen) {
            const qtyToPrint = currentItem.quantity - (currentItem.printedQuantity || 0);
            if (qtyToPrint > 0) {
              pendingItems.push({
                ...currentItem,
                quantity: qtyToPrint
              });
            }
          }
        }
      });
      
      return pendingItems;
    }
    
    // Normal case: return items not sent to kitchen with quantity adjustment
    return currentOrder.map((it) => {
      // Calculate the quantity that needs to be printed (current qty - already printed qty)
      const qtyToPrint = it.quantity - (it.printedQuantity || 0);
      return qtyToPrint > 0 ? { ...it, quantity: qtyToPrint, sentToKitchen: false } : null;
    }).filter(Boolean) as CartItem[];
  }, [currentOrder, selectedPendingOrder]);

  const getAllCombinedItems = useCallback(() => {
    // When a pending order is recalled, its items are already loaded into currentOrder
    // So we should just return currentOrder to avoid double counting
    return currentOrder;
  }, [currentOrder]);

  const subtotal = useMemo(() => {
    // Simply calculate from all combined items (which includes recalled order items if any)
    return getAllCombinedItems().reduce((s: number, i: CartItem) => s + i.price * i.quantity, 0);
  }, [getAllCombinedItems]);
  
  const tax = useMemo(() => {
    const taxRate = restaurantSettings?.taxRate || 0.0;
    return subtotal * (taxRate / 100);
  }, [subtotal, restaurantSettings]);
  
  const total = useMemo(() => subtotal + tax, [subtotal, tax]);

  // Format time helper function
  const formatTimeAgo = useCallback((startTime: string | Date) => {
    const start = typeof startTime === 'string' ? new Date(startTime) : startTime;
    const diffMs = currentTime - start.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMins / 60);
    const diffDays = Math.floor(diffHours / 24);

    if (diffDays > 0) {
      return `${diffDays}d ${diffHours % 24}h`;
    } else if (diffHours > 0) {
      return `${diffHours}h ${diffMins % 60}m`;
    } else {
      return `${diffMins}m`;
    }
  }, [currentTime]);

  // Format date time helper
  const formatDateTime = useCallback((date: Date | string) => {
    const d = typeof date === 'string' ? new Date(date) : date;
    return d.toLocaleString('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true
    });
  }, []);

  const handleCategorySelect = useCallback((c: string) => setSelectedCategory(c), []);
  const handleSearchChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => setSearchQuery(e.target.value), []);

    const generateKOTContent = useCallback(
    (items: CartItem[], isAdditional = false, department?: string, kotNumber?: number) => {
      const now = new Date();
      const paperSize = kotConfig.paperSize || "80mm";
      const receiptWidth = paperSize === "58mm" ? "58mm" : paperSize === "112mm" ? "112mm" : "80mm";
      const baseFontSize = paperSize === "58mm" ? "12px" : paperSize === "112mm" ? "17px" : "14px";
      const kotNumberSize = paperSize === "58mm" ? "44px" : paperSize === "112mm" ? "72px" : "58px";
      const kotLabel = kotNumber ? String(kotNumber) : String(Date.now()).slice(-4);
      const generatedBy = restaurantSettings?.email || "POS";
      const departmentLabel = (department || "KITCHEN").toUpperCase();
      const restaurantName = restaurantSettings?.restaurantName || "BlackBox";

      const itemLines = items
        .map((item) => {
          const details: string[] = [];
          if (item.isOffer && item.offerItems) {
            item.offerItems.forEach((offerItem) => {
              details.push(
                `<div class="item-sub">- ${offerItem.quantity} ${escapeHtml(offerItem.name || "")}</div>`
              );
            });
          }

          return `
            <div class="item-line">${item.quantity} ${escapeHtml(item.name || "")}</div>
            ${details.join("")}
          `;
        })
        .join("");

      return `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <title>KOT ${kotLabel}</title>
  <style>
    @media print { @page { size: ${receiptWidth} auto; margin: 0; } }
    body {
      width: ${receiptWidth};
      font-family: "Courier New", monospace;
      font-size: ${baseFontSize};
      font-weight: 700;
      line-height: 1.25;
      margin: 0;
      padding: 8px;
      box-sizing: border-box;
    }
    .meta-line { margin: 2px 0; }
    .kot-no {
      text-align: center;
      font-size: ${kotNumberSize};
      font-weight: 700;
      letter-spacing: 2px;
      margin: 12px 0;
      line-height: 1;
    }
    .additional {
      text-align: center;
      font-size: 0.9em;
      margin-bottom: 10px;
    }
    .items { margin-top: 8px; }
    .item-line { margin: 2px 0; }
    .item-sub { margin: 1px 0 0 12px; font-size: 0.9em; }
    .footer { margin-top: 18px; }
  </style>
</head>
<body>
  <div class="meta-line">Restaurant: ${escapeHtml(restaurantName)}</div>
  <div class="meta-line">Date: ${formatKotDateTime(now)}</div>
  <div class="meta-line">Order Type: Takeaway</div>
  <div class="meta-line">Table No.: -</div>
  <div class="meta-line">Department: ${escapeHtml(departmentLabel)}</div>
  <div class="meta-line">KOT No.: ${escapeHtml(kotLabel)}</div>
  <div class="kot-no">${escapeHtml(kotLabel)}</div>
  ${isAdditional ? `<div class="additional">ADDITIONAL KOT</div>` : ""}
  <div class="items">${itemLines}</div>
  <div class="footer">Generated by ${escapeHtml(generatedBy)}</div>
</body>
</html>`;
    },
    [kotConfig.paperSize, restaurantSettings?.email]
  );

  // Helper function to auto-print KOT (defined early to avoid hoisting issues)
  const autoPrintKOT = useCallback(async (items: CartItem[]) => {
    if (items.length === 0) return;

    if (kotConfig.printByDepartment) {
      // Group items by department
      const groupedItems: Record<string, CartItem[]> = {};
      items.forEach(item => {
        const dept = item.department || "General";
        if (!groupedItems[dept]) {
          groupedItems[dept] = [];
        }
        groupedItems[dept].push(item);
      });

      // Print separate KOT for each department
      for (const [department, deptItems] of Object.entries(groupedItems)) {
        const popup = window.open("", "_blank", "width=400,height=600");
        if (!popup) continue;

        const paperSize = kotConfig.paperSize || "80mm";
        let windowWidth = 400;
        if (paperSize === "58mm") {
          windowWidth = 300;
        } else if (paperSize === "112mm") {
          windowWidth = 500;
        }

        popup.resizeTo(windowWidth, 600);
        popup.document.write(generateKOTContent(deptItems, true, department));
        popup.document.close();

        const printStyle = popup.document.createElement('style');
        printStyle.innerHTML = `
          @media print {
            @page {
              size: ${paperSize === "58mm" ? "58mm" : paperSize === "112mm" ? "112mm" : "80mm"} auto;
              margin: 0;
            }
            body {
              width: ${paperSize === "58mm" ? "58mm" : paperSize === "112mm" ? "112mm" : "80mm"};
              margin: 0;
              padding: 0;
            }
          }
        `;
        popup.document.head.appendChild(printStyle);

        setTimeout(() => {
          popup.print();
          popup.close();
        }, 200);

        await new Promise(resolve => setTimeout(resolve, 500));
      }
    } else {
      // Print single KOT for all items
      const popup = window.open("", "_blank", "width=400,height=600");
      if (!popup) return;

      const paperSize = kotConfig.paperSize || "80mm";
      let windowWidth = 400;
      if (paperSize === "58mm") {
        windowWidth = 300;
      } else if (paperSize === "112mm") {
        windowWidth = 500;
      }

      popup.resizeTo(windowWidth, 600);
      popup.document.write(generateKOTContent(items, true));
      popup.document.close();

      const printStyle = popup.document.createElement('style');
      printStyle.innerHTML = `
        @media print {
          @page {
            size: ${paperSize === "58mm" ? "58mm" : paperSize === "112mm" ? "112mm" : "80mm"} auto;
            margin: 0;
          }
          body {
            width: ${paperSize === "58mm" ? "58mm" : paperSize === "112mm" ? "112mm" : "80mm"};
            margin: 0;
            padding: 0;
          }
        }
      `;
      popup.document.head.appendChild(printStyle);

      setTimeout(() => {
        popup.print();
        popup.close();
      }, 200);
    }
  }, [kotConfig, generateKOTContent]);

  const addToOrder = useCallback((item: MenuItem) => {
    console.log('Adding item to order:', item);
    
    setCurrentOrder((prev) => {
      // Check if we already have this item in the current order
      const existingIndex = prev.findIndex((p) => p.id === item.id);
      
      if (existingIndex !== -1) {
        // Update quantity of existing item
        const updated = [...prev];
        updated[existingIndex] = { ...updated[existingIndex], quantity: updated[existingIndex].quantity + 1 };
        console.log('Updated existing item, new order:', updated);
        return updated;
      }
      
      // Add new item
      const orderItem: CartItem = { 
        id: item.id,
        name: item.name,
        price: item.price,
        quantity: 1, 
        sentToKitchen: false,
        department: item.department
      };
      const newOrder = [...prev, orderItem];
      console.log('Added new item, new order:', newOrder);
      return newOrder;
    });
  }, []);

  const updateQuantity = useCallback((id: string, delta: number) => {
    setCurrentOrder((prev) =>
      prev
        .map((it) => (it.id === id ? { ...it, quantity: Math.max(0, it.quantity + delta) } : it))
        .filter((it) => it.quantity > 0)
    );
  }, []);

  const removeFromOrder = useCallback((id: string) => {
    setCurrentOrder((prev) => prev.filter((it) => it.id !== id));
  }, []);

  const clearOrder = useCallback(() => {
    setCurrentOrder([]);
    setSearchQuery("");
  }, []);

  const printKOT = useCallback(
    async (items: CartItem[], isAdditional = false, kotNumber?: number) => {
      if (isElectronApp()) {
        const result = await directPrintKOT(
          kotConfig.selectedPrinter,
          generateKOTContent(items, isAdditional, undefined, kotNumber),
          kotConfig.numberOfCopies || 1
        );

        if (!result.success) {
          throw new Error(result.error || "KOT printing failed");
        }
        return;
      }

      const popup = window.open("", "_blank", "width=400,height=600");
      if (!popup) return;
      
      // Get paper size from context
      const paperSize = kotConfig.paperSize || "80mm";
      
      // Set width based on paper size
      let windowWidth = 400;
      if (paperSize === "58mm") {
        windowWidth = 300;
      } else if (paperSize === "112mm") {
        windowWidth = 500;
      }
      
      // Resize window to match paper size
      popup.resizeTo(windowWidth, 600);
      
      popup.document.write(generateKOTContent(items, isAdditional, undefined, kotNumber));
      popup.document.close();
      
      // Add print-specific styling
      const printStyle = popup.document.createElement('style');
      printStyle.innerHTML = `
        @media print {
          @page {
            size: ${paperSize === "58mm" ? "58mm" : paperSize === "112mm" ? "112mm" : "80mm"} auto;
            margin: 0;
          }
          body {
            width: ${paperSize === "58mm" ? "58mm" : paperSize === "112mm" ? "112mm" : "80mm"};
            margin: 0;
            padding: 0;
          }
        }
      `;
      popup.document.head.appendChild(printStyle);
      
      setTimeout(() => {
        popup.print();
        popup.close();
      }, 200);
    },
    [generateKOTContent, kotConfig]
  );

  const printKOTByDepartment = useCallback(
    async (items: CartItem[], isAdditional = false, kotNumber?: number) => {
      // Group items by department
      const groupedItems: Record<string, CartItem[]> = {};
      items.forEach(item => {
        const dept = item.department || "General";
        if (!groupedItems[dept]) {
          groupedItems[dept] = [];
        }
        groupedItems[dept].push(item);
      });

      if (isElectronApp()) {
        for (const [department, deptItems] of Object.entries(groupedItems)) {
          const result = await directPrintKOT(
            kotConfig.selectedPrinter,
            generateKOTContent(deptItems, isAdditional, department, kotNumber),
            kotConfig.numberOfCopies || 1
          );

          if (!result.success) {
            throw new Error(result.error || `KOT printing failed for ${department}`);
          }
        }
        return;
      }

      // Print separate KOT for each department
      for (const [department, deptItems] of Object.entries(groupedItems)) {
        const popup = window.open("", "_blank", "width=400,height=600");
        if (!popup) continue;

        const paperSize = kotConfig.paperSize || "80mm";
        let windowWidth = 400;
        if (paperSize === "58mm") {
          windowWidth = 300;
        } else if (paperSize === "112mm") {
          windowWidth = 500;
        }

        popup.resizeTo(windowWidth, 600);
        popup.document.write(generateKOTContent(deptItems, isAdditional, department, kotNumber));
        popup.document.close();

        const printStyle = popup.document.createElement('style');
        printStyle.innerHTML = `
          @media print {
            @page {
              size: ${paperSize === "58mm" ? "58mm" : paperSize === "112mm" ? "112mm" : "80mm"} auto;
              margin: 0;
            }
            body {
              width: ${paperSize === "58mm" ? "58mm" : paperSize === "112mm" ? "112mm" : "80mm"};
              margin: 0;
              padding: 0;
            }
          }
        `;
        popup.document.head.appendChild(printStyle);

        setTimeout(() => {
          popup.print();
          popup.close();
        }, 200);

        // Add delay between multiple prints
        await new Promise(resolve => setTimeout(resolve, 500));
      }
    },
    [generateKOTContent, kotConfig]
  );

    const generateBillContent = useCallback(() => {
    const now = new Date();
    const billNumber = `BILL-${now.getTime()}`;
    const displayInvoiceNumber = toDisplayInvoiceNumber(billNumber);
    const paperSize = billConfig.paperSize || "80mm";
    const receiptWidth = paperSize === "58mm" ? "58mm" : paperSize === "112mm" ? "112mm" : "80mm";
    const is58mm = paperSize === "58mm";
    const is112mm = paperSize === "112mm";
    const bodyPadding = is58mm ? "6px" : is112mm ? "12px" : "9px";
    const bodyFontSize = is58mm ? "11px" : is112mm ? "14px" : "12px";
    const subLineFontSize = is58mm ? "10px" : is112mm ? "13px" : "11px";
    const shopNameSize = is58mm ? "22px" : is112mm ? "36px" : "30px";
    const invoiceTitleSize = is58mm ? "15px" : is112mm ? "22px" : "18px";
    const logoMaxWidth = is58mm ? "70px" : is112mm ? "140px" : "110px";
    const watermarkSize = is58mm ? "38mm" : is112mm ? "72mm" : "52mm";
    const itemColWidth = is58mm ? "39%" : is112mm ? "54%" : "46%";
    const qtyColWidth = is58mm ? "17%" : is112mm ? "12%" : "14%";
    const priceColWidth = is58mm ? "22%" : is112mm ? "17%" : "20%";
    const amountColWidth = is58mm ? "22%" : is112mm ? "17%" : "20%";
    const items = getAllCombinedItems();
    const sub = items.reduce((s, i) => s + i.price * i.quantity, 0);
    const taxRate = restaurantSettings?.taxRate || 0.0;
    const t = sub * (taxRate / 100);
    const tot = sub + t;
    const productCount = items.length;
    const totalQuantity = items.reduce((sum, item) => sum + item.quantity, 0);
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
    .sub-line { margin-top: 2px; margin-left: 8px; font-size: ${subLineFontSize}; white-space: normal; word-break: break-word; }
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
      <div class="info-row">Date: ${formatReceiptDateTime(now)}</div>
      <div class="info-row">Order Type: Takeaway</div>
      <div class="info-row">Table No. : N/A</div>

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
          ${items
            .map((item) => {
              const offerLines =
                item.isOffer && item.offerItems
                  ? item.offerItems
                      .map(
                        (offerItem) =>
                          `<div class="sub-line">- ${offerItem.quantity} ${escapeHtml(offerItem.name || "")}</div>`
                      )
                      .join("")
                  : "";
              return `
                <tr>
                  <td>
                    <div class="item-title">${escapeHtml(item.name || "")}</div>
                    ${offerLines}
                  </td>
                  <td class="text-right">${item.quantity} Each</td>
                  <td class="text-right">&#8377;${item.price.toFixed(2)}</td>
                  <td class="text-right">&#8377;${(item.quantity * item.price).toFixed(2)}</td>
                </tr>
              `;
            })
            .join("")}
        </tbody>
      </table>

      <div class="line"></div>
      <div class="summary-row"><span>Total Amount:</span><span>&#8377;${tot.toFixed(2)}</span></div>

      <div class="payments-title">Payments:</div>
      <div class="payments-row"><span>Cash</span><span>&#8377;${tot.toFixed(2)}</span></div>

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
  }, [getAllCombinedItems, restaurantSettings, billConfig.paperSize, billConfig.displayLogoInHeader, logoData]);

  const printBill = useCallback(async () => {
    if (isElectronApp()) {
      const result = await directPrintBill(
        billConfig.selectedPrinter,
        generateBillContent(),
        1
      );

      if (!result.success) {
        alert(`Bill printing failed: ${result.error || "Unknown error"}`);
      }
      return;
    }

    const popup = window.open("", "_blank", "width=400,height=600");
    if (!popup) return;
    
    // Get paper size from context
    const paperSize = billConfig.paperSize || "80mm";
    
    // Set width based on paper size
    let windowWidth = 400;
    if (paperSize === "58mm") {
      windowWidth = 300;
    } else if (paperSize === "112mm") {
      windowWidth = 500;
    }
    
    // Resize window to match paper size
    popup.resizeTo(windowWidth, 600);
    
    // Generate bill content with FRESH current time
    popup.document.write(generateBillContent());
    popup.document.close();
    
    // Add print-specific styling
    const printStyle = popup.document.createElement('style');
    printStyle.innerHTML = `
      @media print {
        @page {
          size: ${paperSize === "58mm" ? "58mm" : paperSize === "112mm" ? "112mm" : "80mm"} auto;
          margin: 0;
        }
        body {
          width: ${paperSize === "58mm" ? "58mm" : paperSize === "112mm" ? "112mm" : "80mm"};
          margin: 0;
          padding: 0;
        }
      }
    `;
    popup.document.head.appendChild(printStyle);
    
    setTimeout(() => {
      popup.print();
      popup.close();
    }, 200);
  }, [generateBillContent, billConfig]);

  const placeOrder = useCallback(async () => {
    const pending = getPendingItems();
    
    // Check if we have a selected pending order (recalled order)
    if (selectedPendingOrder) {
      // If there are new items to add, print KOT for them and update the pending order
      if (pending.length > 0) {
        try {
          // Get next KOT number from backend
          const response = await api.getNextKOTNumber();
          const kotNumber = response.kotNumber;

          // Print KOT for new items only with KOT number
          if (kotConfig.printByDepartment) {
            await printKOTByDepartment(pending, false, kotNumber);
          } else {
            await printKOT(pending, false, kotNumber);
          }
        } catch (error) {
          console.error('Error getting KOT number:', error);
          // Continue even if KOT number fails
          if (kotConfig.printByDepartment) {
            await autoPrintKOT(pending);
          } else {
            await printKOT(pending, false);
          }
        }
        
        // Update printed quantities in current order
        setCurrentOrder((prev) => prev.map(item => ({
          ...item,
          printedQuantity: item.quantity  // Mark current quantity as printed
        })));
        
        // Merge items: combine quantities for same items, add new items
        const mergedItemsMap = new Map<string, CartItem>();
        
        // First, add all items from the recalled order
        selectedPendingOrder.items.forEach(item => {
          mergedItemsMap.set(item.id, { ...item });
        });
        
        // Then, merge current order items (increase quantities or add new)
        currentOrder.forEach(currentItem => {
          const existing = mergedItemsMap.get(currentItem.id);
          if (existing) {
            // Item exists - update quantity to match current order
            existing.quantity = currentItem.quantity;
          } else {
            // New item - add it
            mergedItemsMap.set(currentItem.id, { ...currentItem });
          }
        });
        
        const mergedItems = Array.from(mergedItemsMap.values());
        
        // Calculate totals with dynamic tax rate
        const mergedSubtotal = mergedItems.reduce((s, i) => s + i.price * i.quantity, 0);
        const taxRate = restaurantSettings?.taxRate || 0.0;
        const mergedTax = mergedSubtotal * (taxRate / 100);
        const mergedTotal = mergedSubtotal + mergedTax;
        
        // Update the selected pending order with merged items
        const updatedOrder = {
          ...selectedPendingOrder,
          items: mergedItems,
          subtotal: mergedSubtotal,
          tax: mergedTax,
          total: mergedTotal
        };
        
        // Update the pending orders list
        setPendingOrders(prev => prev.map(order => 
          order.id === selectedPendingOrder.id ? updatedOrder : order
        ));
        
        setSelectedPendingOrder(updatedOrder);
        
        // Update current order to show the merged items in cart
        setCurrentOrder(mergedItems);
      } else {
        // No new items to add
        alert("No new items to place order.");
        return;
      }
      
      alert("Items added to held order.");
      return;
    }
    
    // Normal flow: no recalled order
    if (!pending.length) {
      alert("No new items to place order.");
      return;
    }

    try {
      // Get next KOT number from backend
      const response = await api.getNextKOTNumber();
      const kotNumber = response.kotNumber;

      // Print KOT when placing order with KOT number
      if (kotConfig.printByDepartment) {
        await printKOTByDepartment(pending, false, kotNumber);
      } else {
        await printKOT(pending, false, kotNumber);
      }
    } catch (error) {
      console.error('Error getting KOT number:', error);
      // Continue even if KOT number fails
      if (kotConfig.printByDepartment) {
        await autoPrintKOT(pending);
      } else {
        await printKOT(pending, false);
      }
    }
    
    // Update printed quantities in current order
    setCurrentOrder((prev) => prev.map(item => ({
      ...item,
      printedQuantity: item.quantity  // Mark current quantity as printed
    })));
    
    // Generate invoice number for pending order
    const invoiceNumber = `INV-${Date.now()}`;
    
    // Store the order as pending (without generating invoice yet)
    // Use currentOrder for totals calculation to include all items
    const orderItems = currentOrder.map(item => ({
      ...item,
      printedQuantity: item.quantity  // Mark as printed
    }));
    
    const orderSubtotal = orderItems.reduce((s, i) => s + i.price * i.quantity, 0);
    const taxRate = restaurantSettings?.taxRate || 0.0;
    const orderTax = orderSubtotal * (taxRate / 100);
    const orderTotal = orderSubtotal + orderTax;
    
    const newPendingOrder: PendingOrder = {
      id: `PENDING-${Date.now()}`,
      invoiceNumber,
      items: orderItems,
      subtotal: orderSubtotal,
      tax: orderTax,
      total: orderTotal,
      timestamp: new Date()
    };
    
    setPendingOrders(prev => [...prev, newPendingOrder]);
    
    // Clear current order after placing it
    setCurrentOrder([]);
    
    // Show dialog to ask user whether to generate bill or hold
    setShowHoldDialog(true);
  }, [getPendingItems, currentOrder, selectedPendingOrder, kotConfig, autoPrintKOT, printKOT, printKOTByDepartment, restaurantSettings]);

  const holdOrder = useCallback(() => {
    clearOrder();
    setShowHoldDialog(false);
    alert("Order held. You can recall it later using the Recall button.");
  }, [clearOrder]);

  const generateBillNow = useCallback(async () => {
    if (pendingOrders.length === 0) return;
    
    // Get the most recent pending order
    const mostRecentOrder = pendingOrders[pendingOrders.length - 1];
    
    // Set it as selected pending order and show bill dialog
    setSelectedPendingOrder(mostRecentOrder);
    setCurrentOrder([...mostRecentOrder.items]);
    setShowHoldDialog(false);
    setShowBillDialog(true);
  }, [pendingOrders]);

  const completeBill = useCallback(async () => {
    if (!selectedPendingOrder) return;
    
    // Create fresh timestamp at exact moment of invoice generation
    const currentTime = new Date();
    const invoice = {
      id: currentTime.getTime().toString(),
      billNumber: `BILL-${currentTime.getTime()}`,
      orderType: "takeaway",
      items: selectedPendingOrder.items,
      subtotal: selectedPendingOrder.subtotal,
      tax: selectedPendingOrder.tax,
      total: selectedPendingOrder.total,
      timestamp: currentTime,
    } as any;

    await addInvoice(invoice);
    
    // Remove the pending order from the list
    setPendingOrders(prev => prev.filter(order => order.id !== selectedPendingOrder.id));
    
    // Clear the selected pending order and current order
    setSelectedPendingOrder(null);
    setCurrentOrder([]);
    setShowBillDialog(false);
    
    alert("Bill generated and order completed.");
  }, [selectedPendingOrder, addInvoice]);

  const recallOrder = useCallback((order: PendingOrder) => {
    setCurrentOrder([...order.items]);
    setSelectedPendingOrder(order);
    setShowRecallDialog(false);
    alert(`Order ${order.invoiceNumber} recalled. You can now modify or generate a bill for this order.`);
  }, []);

  // Determine if cart should be visible
  const isCartVisible = currentOrder.length > 0 || selectedPendingOrder !== null;

  return (
    <>
      {/* Main Content Area - accounts for cart width, no gap */}
      <div 
        className="h-full overflow-y-auto"
        style={{ 
          width: isCartVisible ? 'calc(100% - 420px)' : '100%',
          transition: 'width 0.3s ease',
          marginRight: 0,
          paddingRight: 0
        }}
      >
        <div className="p-6">
          <div className="mb-6">
            <h2 className="text-gray-900 mb-2">Takeaway Order</h2>
            <p className="text-muted-foreground">Select items for takeaway order</p>
          </div>

          {/* Search bar and Recall button in the same row */}
          <div className="mb-6 flex items-center gap-4">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400" />
              <Input 
                value={searchQuery} 
                onChange={handleSearchChange} 
                placeholder="Search menu items..." 
                className="pl-10 w-full" 
              />
            </div>
            <Button 
              onClick={() => setShowRecallDialog(true)}
              className="text-white font-medium transition-all"
              style={{
                backgroundColor: '#6D9773',
              }}
              onMouseEnter={(e: any) => e.currentTarget.style.backgroundColor = '#5A7F61'}
              onMouseLeave={(e: any) => e.currentTarget.style.backgroundColor = '#6D9773'}
            >
              <RotateCcw className="size-4 mr-2" />
              Recall ({pendingOrders.length})
            </Button>
          </div>

          <div className="flex gap-2 mb-6 flex-wrap">{categories.map((c) => (<Button key={c} variant={selectedCategory === c ? "default" : "outline"} onClick={() => handleCategorySelect(c)}>{c}</Button>))}</div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredItems.length === 0 && filteredOffers.length === 0 && (<div className="col-span-full text-center py-12 text-gray-500"><Search className="size-12 mx-auto mb-4 opacity-20" /><p>No items found</p></div>)}

            {/* Display Menu Items */}
            {filteredItems.map((item) => (
              <Card 
                key={item.id}
                onClick={() => {
                  console.log('Card clicked for item:', item);
                  addToOrder(item);
                }}
                className="hover:shadow-lg transition-all rounded-lg overflow-hidden cursor-pointer"
                style={{
                  backgroundImage: api.getMenuItemCardBackground(item.imageUrl),
                  backgroundSize: 'cover',
                  backgroundPosition: 'center',
                  minHeight: '280px',
                  maxHeight: '280px',
                  border: item.imageUrl ? '2px solid rgba(109, 151, 115, 0.3)' : '2px solid #6D9773',
                  display: 'flex',
                  flexDirection: 'column',
                  backdropFilter: 'blur(10px)',
                  boxShadow: '0 8px 32px 0 rgba(31, 38, 135, 0.15)'
                }}
              >
                <CardHeader className="p-4 flex-1">
                  <div className="space-y-2">
                    <div className="flex justify-between items-start">
                      <div className="flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <CardTitle className={`text-lg font-semibold ${item.imageUrl ? 'text-white drop-shadow-lg' : 'text-gray-900'}`}>{item.name}</CardTitle>
                          {item.isSpecial && (
                            <Badge variant="secondary" className="text-xs bg-yellow-400/90 text-black">SPECIAL</Badge>
                          )}
                        </div>
                        <p className={`text-sm mt-1 ${item.imageUrl ? 'text-white drop-shadow' : 'text-gray-700'}`}>{item.category}</p>
                      </div>
                      <p className={`text-lg font-bold ${item.imageUrl ? 'text-white drop-shadow-lg bg-green-600/80' : 'text-green-700'} px-3 py-1 rounded-lg`}>₹{item.price}</p>
                    </div>
                    <p className={`text-sm ${item.imageUrl ? 'text-white drop-shadow' : 'text-gray-700'}`}>{item.description}</p>
                  </div>
                </CardHeader>
              </Card>
            ))}

            {/* Display OFFERS */}
            {filteredOffers.map((offer) => (
              <Card key={offer.id} className="bg-white border-2 rounded-lg overflow-hidden hover:shadow-lg transition-shadow" style={{ borderColor: '#FFBA00', minHeight: '280px', maxHeight: '280px', display: 'flex', flexDirection: 'column' }}>
                <CardHeader className="p-4 flex-1">
                  <div className="space-y-2">
                    <div className="flex justify-between items-start">
                      <div className="flex-1">
                        <div className="flex items-center gap-2">
                          <CardTitle className="text-lg font-semibold">{offer.name}</CardTitle>
                          <Badge variant="default" className="bg-orange-500 text-white text-xs">OFFER</Badge>
                        </div>
                        <p className="text-xs text-gray-500 mt-1">{offer.offerType === 'combo' ? 'Combo Offer' : 'Buy & Get Offer'}</p>
                      </div>
                      <div className="text-right">
                        <p className="text-lg font-bold text-green-600">₹{offer.offerPrice}</p>
                      </div>
                    </div>
                    {offer.description && <p className="text-sm text-gray-500">{offer.description}</p>}
                    <div className="text-xs text-gray-600">
                      <p className="font-medium">Includes:</p>
                      {offer.items.slice(0, 3).map((item, idx) => (
                        <p key={idx}>• {item.menuItemName} x{item.quantity}</p>
                      ))}
                      {offer.items.length > 3 && <p>...and {offer.items.length - 3} more items</p>}
                    </div>
                  </div>
                </CardHeader>
                <CardContent className="p-4 pt-0">
                  <Button
                    onClick={() => addOfferToOrder(offer)}
                    variant="default"
                    type="button"
                    className="w-full border-0 font-medium transition-all hover:scale-105"
                    style={{ backgroundColor: '#ffffff', color: '#000000', cursor: 'pointer' }}
                  >
                    <Plus className="size-4 mr-2" /> Add Offer
                  </Button>
                </CardContent>
              </Card>
            ))}
          </div>
        </div>
      </div>

      {/* Cart Sidebar - Fixed at viewport level, same height as side nav */}
      {isCartVisible && (
        <aside 
          className="w-[420px] bg-white flex flex-col shadow-2xl"
          style={{ 
            position: 'fixed',
            top: '0',
            right: '0',
            width: '420px',
            height: '100vh',
            backgroundColor: '#ffffff',
            zIndex: 30,
            borderLeft: '2px solid #e5e7eb'
          }}
        >
          {/* Cart Header - Fixed, no scroll */}
          <header className="px-8 py-5 border-b-2 flex-shrink-0 bg-white pt-6">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-xl font-semibold">
                  {selectedPendingOrder ? `Order: ${selectedPendingOrder.invoiceNumber}` : "Current Order"}
                </h3>
                {selectedPendingOrder && (
                  <div className="flex items-center gap-2 mt-1">
                    <Clock className="size-3 text-gray-500" />
                    <p className="text-xs text-gray-500">
                      Placed: {formatTimeAgo(selectedPendingOrder.timestamp)} ago
                    </p>
                  </div>
                )}
                <p className="text-sm text-gray-500 mt-1">
                  {getAllCombinedItems().length} {getAllCombinedItems().length === 1 ? 'item' : 'items'}
                </p>
              </div>
              <div>
                {getAllCombinedItems().length > 0 ? (
                  <div className="flex items-center gap-2">
                    <ShoppingCart className="size-6" style={{ color: '#0C3B2E' }} />
                    <span className="text-xs font-medium px-2 py-1 rounded-full" style={{ backgroundColor: '#6D977320', color: '#0C3B2E' }}>
                      {getAllCombinedItems().length}
                    </span>
                  </div>
                ) : (
                  <ShoppingCart className="size-6 text-gray-400" />
                )}
              </div>
            </div>
          </header>

          {/* Cart Items - Scrollable section only */}
          <div className="flex-1 overflow-y-auto min-h-0" style={{ overflowY: 'auto' }}>
            <div className="px-8 py-5 space-y-4">
              {currentOrder.length === 0 && (!selectedPendingOrder || selectedPendingOrder.items.length === 0) ? (
                <div className="text-center py-10 text-gray-500">
                  <ShoppingCart className="size-16 mx-auto mb-4 text-gray-300" />
                  <div>No items in order</div>
                </div>
              ) : (
                <div className="space-y-4">
                  {/* Display all current order items */}
                  {getAllCombinedItems().map((it, idx) => (
                      <div key={`${it.id}-${idx}`} className="flex items-start justify-between p-5 border-2 border-gray-200 rounded-lg bg-gray-50 hover:bg-gray-100 transition-colors">
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 mb-3">
                            <div className="font-semibold text-lg">{it.name}</div>
                            {it.isOffer && (
                              <Badge variant="secondary" className="bg-green-100 text-green-800">
                                OFFER
                              </Badge>
                            )}
                          </div>
                          
                          {/* Show offer items breakdown */}
                          {it.isOffer && it.offerItems && it.offerItems.length > 0 && (
                            <div className="mb-3 pl-4 border-l-2 border-green-300 space-y-1">
                              {it.offerItems.map((offerItem, offerIdx) => (
                                <div key={offerIdx} className="text-sm text-gray-600 flex items-center gap-2">
                                  <span className="text-green-600">•</span>
                                  <span>{offerItem.name} × {offerItem.quantity}</span>
                                </div>
                              ))}
                            </div>
                          )}
                          
                          <div className="flex items-center gap-4">
                            <div className="flex items-center gap-3">
                              <Button variant="outline" size="sm" onClick={() => updateQuantity(it.id, -1)} className="h-9 w-18 text-base font-bold">
                                -
                              </Button>
                              <div className="w-12 text-center font-semibold text-lg">{it.quantity}</div>
                              <Button variant="outline" size="sm" onClick={() => updateQuantity(it.id, 1)} className="h-9 w-18 text-base font-bold">
                                +
                              </Button>
                            </div>
                            <div className="ml-auto font-bold text-lg" style={{ color: '#0C3B2E' }}>
                              ₹{(it.price * it.quantity).toFixed(2)}
                            </div>
                          </div>
                        </div>
                        <div className="ml-4">
                          <Button variant="ghost" size="sm" onClick={() => removeFromOrder(it.id)} className="text-red-500 hover:text-red-700 hover:bg-red-50 h-9 w-9">
                            <Trash2 className="size-5" />
                          </Button>
                        </div>
                      </div>
                    ))}
                </div>
              )}
            </div>
          </div>

          {/* Cart Footer - Fixed, no scroll */}
          <div className="border-t-2 px-8 py-5 flex-shrink-0 bg-white">
            <div className="space-y-2">
              <div className="flex justify-between text-sm">
                <span>Subtotal</span>
                <span>₹{subtotal.toFixed(2)}</span>
              </div>
              <div className="flex justify-between text-sm">
                <span>GST (5%)</span>
                <span>₹{tax.toFixed(2)}</span>
              </div>
              <div className="flex justify-between text-base font-semibold pt-2 border-t">
                <span>Total</span>
                <span style={{ color: '#0C3B2E' }}>₹{total.toFixed(2)}</span>
              </div>
            </div>

            <div className="mt-4 space-y-2 mb-6">
              <Button 
                onClick={placeOrder} 
                disabled={getPendingItems().length === 0} 
                className="w-full text-white font-medium transition-all"
                style={{ backgroundColor: '#6D9773' }}
                onMouseEnter={(e: any) => !e.currentTarget.disabled && (e.currentTarget.style.backgroundColor = '#5A7F61')}
                onMouseLeave={(e: any) => !e.currentTarget.disabled && (e.currentTarget.style.backgroundColor = '#6D9773')}
              >
                Place Order
              </Button>
              
              {selectedPendingOrder && (
                <Button 
                  onClick={() => setShowBillDialog(true)} 
                  variant="outline" 
                  className="w-full"
                  style={{ borderColor: '#6D9773', color: '#0C3B2E' }}
                >
                  Generate Bill
                </Button>
              )}
              
              {selectedPendingOrder && (
                <Button 
                  onClick={() => {
                    setSelectedPendingOrder(null);
                    setCurrentOrder([]);
                  }} 
                  variant="outline" 
                  className="w-full"
                >
                  Start New Order
                </Button>
              )}
            </div>
          </div>
        </aside>
      )}

      {/* Recall Orders Dialog */}
      <Dialog open={showRecallDialog} onOpenChange={setShowRecallDialog}>
        <DialogContent className="max-w-md p-6">
          <DialogHeader>
            <DialogTitle>Recall Orders</DialogTitle>
            <DialogDescription>Select an order to recall</DialogDescription>
          </DialogHeader>
          <div className="py-4 max-h-60 overflow-y-auto">
            {pendingOrders.length === 0 ? (
              <p className="text-center text-gray-500">No pending orders</p>
            ) : (
              <div className="space-y-2">
                {pendingOrders.map((order) => (
                  <div 
                    key={order.id} 
                    className="p-3 border rounded-lg cursor-pointer hover:bg-gray-100"
                    onClick={() => recallOrder(order)}
                  >
                    <div className="flex justify-between items-center">
                      <span className="font-semibold">{order.invoiceNumber}</span>
                      <span className="text-sm text-gray-500">
                        ₹{order.total.toFixed(2)}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 text-sm text-gray-500 mt-1">
                      <Clock className="size-3" />
                      <span>{formatTimeAgo(order.timestamp)} ago</span>
                    </div>
                    <div className="text-xs text-gray-500 mt-1">
                      {formatDateTime(order.timestamp)}
                    </div>
                    <div className="text-sm text-gray-600 mt-1">
                      {order.items.length} items
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* Hold or Generate Bill Dialog */}
      <Dialog open={showHoldDialog} onOpenChange={setShowHoldDialog}>
        <DialogContent className="max-w-md p-6">
          <DialogHeader>
            <DialogTitle>Order Placed</DialogTitle>
            <DialogDescription>What would you like to do with this order?</DialogDescription>
          </DialogHeader>
          <div className="py-4 space-y-4">
            <p className="text-center">KOT has been generated. Would you like to generate the bill now or hold the order?</p>
            <div className="flex gap-2">
              <Button 
                onClick={holdOrder}
                variant="outline"
                className="flex-1"
              >
                Hold Order
              </Button>
              <Button 
                onClick={generateBillNow}
                className="flex-1 text-white font-medium transition-all"
                style={{ backgroundColor: '#6D9773' }}
                onMouseEnter={(e: any) => e.currentTarget.style.backgroundColor = '#5A7F61'}
                onMouseLeave={(e: any) => e.currentTarget.style.backgroundColor = '#6D9773'}
              >
                Generate Bill
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Generate Bill Dialog */}
      <Dialog open={showBillDialog} onOpenChange={setShowBillDialog}>
        <DialogContent className="max-w-md max-h-[80vh] overflow-hidden flex flex-col p-6">
          <DialogHeader>
            <DialogTitle>Generate Bill</DialogTitle>
            <DialogDescription>Review order details before completing</DialogDescription>
          </DialogHeader>
          <div className="py-4 overflow-y-auto flex-1">
            {selectedPendingOrder && (
              <>
                {/* Restaurant Details */}
                {restaurantSettings && (
                  <div className="mb-4 p-3 bg-gradient-to-r from-green-50 to-green-100 rounded-lg border-2 border-green-200">
                    <div className="text-center">
                      <div className="font-bold text-lg" style={{ color: '#0C3B2E' }}>
                        {restaurantSettings.restaurantName}
                      </div>
                      {restaurantSettings.address && (
                        <div className="text-xs text-gray-600 mt-1">
                          {restaurantSettings.address}
                        </div>
                      )}
                      {restaurantSettings.phone && (
                        <div className="text-xs text-gray-600">
                          Phone: {restaurantSettings.phone}
                        </div>
                      )}
                      {restaurantSettings.email && (
                        <div className="text-xs text-gray-600">
                          Email: {restaurantSettings.email}
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* Order Info */}
                <div className="mb-4 p-3 bg-gray-50 rounded-lg border border-gray-200">
                  <div className="flex items-center gap-2 text-sm text-gray-600 mb-1">
                    <Clock className="size-4" />
                    <span>Order Time: {formatDateTime(selectedPendingOrder.timestamp)}</span>
                  </div>
                  <div className="text-xs text-gray-500 ml-6">
                    Duration: {formatTimeAgo(selectedPendingOrder.timestamp)}
                  </div>
                  <div className="text-sm font-semibold mt-2">
                    Invoice: {selectedPendingOrder.invoiceNumber}
                  </div>
                </div>

                {/* Items List */}
                <div className="mb-4">
                  <div className="font-semibold mb-2 text-sm">Order Items:</div>
                  <div className="space-y-2 max-h-48 overflow-y-auto">
                    {selectedPendingOrder.items.map((item, idx) => (
                      <div key={`${item.id}-${idx}`} className="flex justify-between items-center p-2 bg-gray-50 rounded">
                        <div className="flex-1">
                          <div className="font-medium text-sm">{item.name}</div>
                          <div className="text-xs text-gray-500">
                            {item.quantity} × ₹{item.price.toFixed(2)}
                          </div>
                        </div>
                        <div className="font-semibold text-sm">
                          ₹{(item.quantity * item.price).toFixed(2)}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Bill Summary */}
                <div className="border-t pt-3 space-y-2">
                  <div className="flex justify-between text-sm">
                    <span>Subtotal:</span>
                    <span>₹{selectedPendingOrder.subtotal.toFixed(2)}</span>
                  </div>
                  <div className="flex justify-between text-sm">
                    <span>GST ({restaurantSettings?.taxRate || 0}%):</span>
                    <span>₹{selectedPendingOrder.tax.toFixed(2)}</span>
                  </div>
                  <div className="flex justify-between font-bold text-base pt-2 border-t">
                    <span>Total Amount:</span>
                    <span style={{ color: '#0C3B2E' }}>₹{selectedPendingOrder.total.toFixed(2)}</span>
                  </div>
                </div>
              </>
            )}
            <div className="text-xs text-gray-500 mt-4">
              Bill will be generated at: {formatDateTime(new Date())}
            </div>
          </div>
          <div className="flex gap-2 pt-4 border-t">
            <Button 
              onClick={() => { 
                printBill(); 
                completeBill(); 
              }} 
              className="flex-1 text-white font-medium transition-all"
              style={{ backgroundColor: '#6D9773' }}
              onMouseEnter={(e: any) => e.currentTarget.style.backgroundColor = '#5A7F61'}
              onMouseLeave={(e: any) => e.currentTarget.style.backgroundColor = '#6D9773'}
            > 
              <Printer className="mr-2" /> Print & Complete
            </Button>
            <Button 
              onClick={completeBill} 
              variant="outline" 
              className="flex-1"
              style={{ borderColor: '#6D9773', color: '#0C3B2E' }}
            >
              Complete Without Printing
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Offer Selection Dialog */}
      <Dialog open={showOfferSelectionDialog} onOpenChange={setShowOfferSelectionDialog}>
        <DialogContent className="max-w-2xl max-h-[85vh] flex flex-col p-6">
          <DialogHeader className="flex-shrink-0 pb-4">
            <DialogTitle className="text-2xl">Customize Your Offer</DialogTitle>
            <DialogDescription className="text-base">
              {pendingOffer?.name} - Select items for this combo
            </DialogDescription>
          </DialogHeader>
          
          <div className="flex-1 overflow-y-auto py-4 space-y-4 px-2">
            {pendingOffer?.items.map((item, index) => {
              if (!item.requiresSelection) {
                // Fixed item - just display
                return (
                  <div key={index} className="p-4 bg-green-50 border-2 border-green-200 rounded-lg">
                    <div className="flex items-center gap-3">
                      <div className="size-10 bg-green-600 text-white rounded-full flex items-center justify-center font-bold">
                        ✓
                      </div>
                      <div className="flex-1">
                        <p className="font-semibold text-gray-900">{item.menuItemName}</p>
                        <p className="text-sm text-gray-600">Quantity: {item.quantity}</p>
                      </div>
                      <Badge variant="secondary">Fixed</Badge>
                    </div>
                  </div>
                );
              }
              
              // Choice-based item
              // Find the offer category and get its menu items
              const offerCategory = offerCategories.find(cat => cat.id === item.categoryId);
              const categoryItems = offerCategory ? offerCategory.menuItems : [];
              const selectedItem = offerSelections[index];
              const isIncomplete = !selectedItem;
              
              return (
                <div key={index} className={`p-4 border-2 rounded-lg transition-all ${
                  isIncomplete ? 'border-orange-300 bg-orange-50' : 'border-green-300 bg-green-50'
                }`}>
                  <div className="mb-3">
                    <div className="flex items-center gap-2 mb-2">
                      <Label className="text-base font-bold text-gray-900">
                        {offerCategory?.name || item.categoryId} (Select {item.quantity})
                      </Label>
                      {isIncomplete && (
                        <Badge variant="destructive" className="animate-pulse">
                          Required
                        </Badge>
                      )}
                    </div>
                    <p className="text-sm text-gray-600">
                      Choose your preferred item from the category
                    </p>
                  </div>
                  
                  {categoryItems.length === 0 ? (
                    <div className="p-4 text-center text-gray-500">
                      No items available in this category
                    </div>
                  ) : (
                    <Select
                      value={selectedItem?.itemId || ""}
                      onValueChange={(value) => {
                        const menuItem = categoryItems.find(item => item.id === value);
                        if (menuItem) {
                          setOfferSelections(prev => ({
                            ...prev,
                            [index]: {
                              itemId: menuItem.id,
                              itemName: menuItem.name,
                              itemPrice: menuItem.price
                            }
                          }));
                        }
                      }}
                    >
                      <SelectTrigger className="w-full">
                        <SelectValue placeholder="Select an item..." />
                      </SelectTrigger>
                      <SelectContent>
                        {categoryItems.map(menuItem => (
                          <SelectItem key={menuItem.id} value={menuItem.id}>
                            <div className="flex items-center justify-between w-full gap-4">
                              <span className="font-medium">{menuItem.name}</span>
                              <span className="text-sm text-gray-600">₹{menuItem.price.toFixed(2)}</span>
                            </div>
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                  
                  {selectedItem && (
                    <div className="mt-3 p-2 bg-white rounded border border-green-300">
                      <p className="text-sm font-medium text-green-700">
                        ✓ Selected: {selectedItem.itemName} - ₹{selectedItem.itemPrice.toFixed(2)}
                      </p>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          
          <div className="flex gap-3 pt-4 border-t flex-shrink-0">
            <Button
              variant="outline"
              onClick={() => {
                setShowOfferSelectionDialog(false);
                setPendingOffer(null);
                setOfferSelections({});
              }}
              className="flex-1"
            >
              Cancel
            </Button>
            <Button
              onClick={confirmOfferSelection}
              disabled={pendingOffer?.items.some((item, index) => 
                item.requiresSelection && !offerSelections[index]
              )}
              className="flex-1 text-white font-medium transition-all"
              style={{ backgroundColor: '#6D9773' }}
              onMouseEnter={(e: any) => e.currentTarget.style.backgroundColor = '#5A7F61'}
              onMouseLeave={(e: any) => e.currentTarget.style.backgroundColor = '#6D9773'}
            >
              <Plus className="size-4 mr-2" />
              Add to Order
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
};

