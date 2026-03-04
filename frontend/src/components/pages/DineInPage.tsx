import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "../ui/card";
import { Button } from "../ui/button";
import { Badge } from "../ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "../ui/dialog";
import { Plus, ShoppingCart, Trash2, Printer, Clock, Search, ChevronLeft, Merge, ArrowRightLeft, Armchair, QrCode } from "lucide-react";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { useRestaurant } from "../../contexts/RestaurantContext";
import * as api from "../../services/api";
import { MenuItem, Table, Offer, OfferCategory, HappyHour } from "../../types";
import { isElectronApp, printBill as directPrintBill, printKOT as directPrintKOT } from "../../utils/electronPrinter";

interface CartItem {
  id: string;
  name: string;
  price: number;
  quantity: number;
  sentToKitchen?: boolean;
  department?: string;
  specialInstructions?: string;
  orderSource?: "manual" | "qr_ordering";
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
  tableId: string;
  tableName: string;
  items: CartItem[];
  subtotal: number;
  tax: number;
  total: number;
  timestamp: Date;
}

const QR_REJECTION_REASONS = [
  { value: "ITEM_UNAVAILABLE", label: "Item unavailable" },
  { value: "KITCHEN_BUSY", label: "Kitchen busy" },
  { value: "OUTSIDE_HOURS", label: "Outside service hours" },
  { value: "OTHER", label: "Other" },
];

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

export const DineInPage: React.FC = () => {
  const waiterMode = false;
  const DESKTOP_CART_WIDTH = 420;
  const WAITER_HEADER_HEIGHT = 64;
  const WAITER_CART_VISIBLE_ITEMS = 3;
  const WAITER_CART_ITEM_ROW_HEIGHT = 112;
  const qrFeaturesEnabled = !api.IS_LOCAL_MODE && !waiterMode;

  const {
    tables,
    setTables,
    addItemsToTable,
    getTableOrder,
    completeTableOrder,
    markItemsAsSent,
    shiftTableOrder,
    addInvoice,
    kotConfig,
    billConfig,
  } = useRestaurant();

  const [menuItems, setMenuItems] = useState<MenuItem[]>([]);
  const [offers, setOffers] = useState<Offer[]>([]);
  const [offerCategories, setOfferCategories] = useState<OfferCategory[]>([]);
  const [happyHours, setHappyHours] = useState<HappyHour[]>([]);
  const [categories, setCategories] = useState<string[]>(["All"]);
  const [selectedCategory, setSelectedCategory] = useState("All");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedTable, setSelectedTable] = useState<string>("");

  // Clear selected table when component mounts to always show table selection
  useEffect(() => {
    // Reset to table selection view on mount
    setSelectedTable("");
    setCurrentOrder([]);
    localStorage.removeItem('dineInSelectedTable');
  }, []);

  // Save selected table to localStorage when it changes
  useEffect(() => {
    if (selectedTable) {
      localStorage.setItem('dineInSelectedTable', selectedTable);
    } else {
      localStorage.removeItem('dineInSelectedTable');
    }
  }, [selectedTable]);
  const [showBillDialog, setShowBillDialog] = useState(false);
  const [showHoldDialog, setShowHoldDialog] = useState(false);
  const [currentOrder, setCurrentOrder] = useState<CartItem[]>([]);
  const [currentTime, setCurrentTime] = useState(Date.now());
  const [restaurantSettings, setRestaurantSettings] = useState<api.RestaurantSettings | null>(null);
  const [logoData, setLogoData] = useState<string | null>(null);
  
  // Choice-based offer selection dialog states
  const [showOfferSelectionDialog, setShowOfferSelectionDialog] = useState(false);
  const [pendingOffer, setPendingOffer] = useState<Offer | null>(null);
  const [offerSelections, setOfferSelections] = useState<Record<number, { itemId: string; itemName: string; itemPrice: number }>>({});

  // Merge tables states
  const [showMergeDialog, setShowMergeDialog] = useState(false);
  const [selectedTablesForMerge, setSelectedTablesForMerge] = useState<string[]>([]);
  const [mergeMode, setMergeMode] = useState(false);

  // Shift table states
  const [showShiftDialog, setShowShiftDialog] = useState(false);
  const [shiftFromTable, setShiftFromTable] = useState<string>("");
  const [shiftToTable, setShiftToTable] = useState<string>("");
  const [shiftMode, setShiftMode] = useState(false);
  const [showQRRequestsDialog, setShowQRRequestsDialog] = useState(false);
  const [pendingQROrders, setPendingQROrders] = useState<api.QROrder[]>([]);
  const [qrDecisionLoadingId, setQrDecisionLoadingId] = useState<string | null>(null);
  const [rejectReasonByOrder, setRejectReasonByOrder] = useState<Record<string, { reasonCode: string; reasonText: string }>>({});
  const [showMobileCartDialog, setShowMobileCartDialog] = useState(false);
  const [isMobileLayout, setIsMobileLayout] = useState<boolean>(() => {
    if (typeof window === "undefined") {
      return false;
    }
    return window.innerWidth < 1024;
  });

  // Update time every minute for real-time display
  useEffect(() => {
    const interval = setInterval(() => {
      setCurrentTime(Date.now());
    }, 60000); // Update every minute

    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    const handleResize = () => {
      setIsMobileLayout(window.innerWidth < 1024);
    };

    handleResize();
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  useEffect(() => {
    let mounted = true;
    const load = async () => {
      try {
        // First, check server time for debugging
        try {
          const serverTime = await api.getServerTime();
          console.log('='.repeat(60));
          console.log('SERVER TIME DEBUG:');
          console.log(`Server time: ${serverTime.serverTime}`);
          console.log(`Time (24h format): ${serverTime.time24h}`);
          console.log(`Time (12h format): ${serverTime.time12h}`);
          console.log(`Day: ${serverTime.dayName} (our format: ${serverTime.ourDayFormat})`);
          console.log('='.repeat(60));
        } catch (err) {
          console.warn('Could not fetch server time for debugging:', err);
        }
        
        const [items, cats, offersList, offerCats, activeHappyHours] = await Promise.all([
          api.getMenuItems(), 
          api.getCategories(),
          api.getOffers(),
          api.getOfferCategories(),
          api.getActiveHappyHours()
        ]);
        if (!mounted) return;
        
        console.log('DineInPage loaded data:', {
          items: items?.length,
          categories: cats?.length,
          offers: offersList?.length,
          activeHappyHours: activeHappyHours?.length
        });
        console.log('Active Happy Hours:', activeHappyHours);
        
        setMenuItems(items || []);
        setOffers((offersList || []).filter((o: Offer) => o.isActive)); // Only show active offers
        setOfferCategories(offerCats || []);
        setHappyHours(activeHappyHours || []);
        
        const categoryNames = ["All"];
        
        // Add "TODAY'S SPECIALS" if any items are marked as special
        if (items && items.some((i: MenuItem) => i.isSpecial)) {
          categoryNames.push("TODAY'S SPECIALS");
        }
        
        categoryNames.push(...(cats || []).map((c: any) => c.name || c));
        
        // Add "OFFERS" category if there are active offers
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

  // Load tables when component mounts
  useEffect(() => {
    const loadTables = async () => {
      try {
        const loadedTables = await api.getTables();
        setTables(loadedTables || []);

        // Also load table orders for all tables
        for (const table of loadedTables) {
          if (table.status === 'occupied') {
            try {
              const order = await api.getTableOrder(table.id);
              if (order) {
                // Update the context with the loaded order
                // This will be handled by the RestaurantContext
              }
            } catch (err) {
              console.error(`Failed to load order for table ${table.id}`, err);
            }
          }
        }
      } catch (err) {
        console.error("Failed to load tables", err);
      }
    };

    loadTables();
  }, []);

  const loadPendingQROrders = useCallback(async () => {
    if (!qrFeaturesEnabled) {
      setPendingQROrders([]);
      return;
    }

    try {
      const orders = await api.getQROrders({ status: "pending" });
      setPendingQROrders(orders);
      setRejectReasonByOrder((prev) => {
        const updated = { ...prev };
        orders.forEach((order) => {
          if (!updated[order.id]) {
            updated[order.id] = {
              reasonCode: "ITEM_UNAVAILABLE",
              reasonText: "",
            };
          }
        });
        return updated;
      });
    } catch (error) {
      console.error("Failed to load pending QR orders:", error);
    }
  }, [qrFeaturesEnabled]);

  useEffect(() => {
    if (!qrFeaturesEnabled) {
      return;
    }

    loadPendingQROrders();
    const interval = setInterval(loadPendingQROrders, 5000);
    return () => clearInterval(interval);
  }, [loadPendingQROrders, qrFeaturesEnabled]);

  const mapApiOrderItemToCartItem = useCallback((item: any): CartItem => ({
    id: item.id,
    name: item.name,
    price: item.price,
    quantity: item.quantity,
    sentToKitchen: item.sentToKitchen || false,
    department: item.department,
    specialInstructions: item.specialInstructions || "",
    orderSource: item.orderSource || "manual",
    printedQuantity: item.sentToKitchen ? item.quantity : (item.printedQuantity || 0),
    isOffer: item.isOffer || false,
    offerItems: item.offerItems || undefined,
  }), []);

  const mergeOrderItemsForWebDisplay = useCallback((items: CartItem[]): CartItem[] => {
    if (waiterMode) {
      return items;
    }

    const mergedByKey = new Map<string, CartItem>();

    for (const item of items) {
      const normalizedSpecialInstructions = (item.specialInstructions || "").trim();
      const offerSignature = item.isOffer ? JSON.stringify(item.offerItems || []) : "";
      const key = [
        item.id,
        item.price,
        item.department || "",
        item.orderSource || "manual",
        normalizedSpecialInstructions,
        item.isOffer ? "1" : "0",
        offerSignature,
      ].join("|");

      const printedQty = item.printedQuantity || 0;
      const existing = mergedByKey.get(key);

      if (!existing) {
        mergedByKey.set(key, {
          ...item,
          specialInstructions: normalizedSpecialInstructions,
          printedQuantity: printedQty,
          sentToKitchen: printedQty >= item.quantity,
        });
        continue;
      }

      existing.quantity += item.quantity;
      existing.printedQuantity = (existing.printedQuantity || 0) + printedQty;
      existing.sentToKitchen = (existing.printedQuantity || 0) >= existing.quantity;
    }

    return Array.from(mergedByKey.values());
  }, [waiterMode]);

  const mapAndNormalizeOrderItems = useCallback((items: any[]): CartItem[] => {
    const mappedItems = (items || []).map(mapApiOrderItemToCartItem);
    return mergeOrderItemsForWebDisplay(mappedItems);
  }, [mapApiOrderItemToCartItem, mergeOrderItemsForWebDisplay]);

  const handleAcceptQROrder = useCallback(async (orderId: string) => {
    try {
      setQrDecisionLoadingId(orderId);
      const acceptedOrder = await api.decideQROrder(orderId, { action: "accept" });
      const tableId = acceptedOrder.tableId;
      const tableNameForPrint = acceptedOrder.tableName || "N/A";

      try {
        const mergedOrder = await api.getTableOrder(tableId);
        const unsentItems: CartItem[] = (mergedOrder?.items || [])
          .filter((item: any) => !item.sentToKitchen)
          .map((item: any) => ({
            id: item.id,
            name: item.name,
            price: item.price,
            quantity: item.quantity,
            sentToKitchen: item.sentToKitchen || false,
            department: item.department,
            specialInstructions: item.specialInstructions || "",
            orderSource: item.orderSource || "manual",
            printedQuantity: item.sentToKitchen ? item.quantity : (item.printedQuantity || 0),
          }));

        if (unsentItems.length > 0) {
          if (!waiterMode) {
            const response = await api.getNextKOTNumber();
            const kotNumber = response.kotNumber;
            if (kotConfig.printByDepartment) {
              await printKOTByDepartment(unsentItems, true, kotNumber, tableNameForPrint);
            } else {
              await printKOT(unsentItems, true, kotNumber, tableNameForPrint);
            }
          }
          await markItemsAsSent(tableId);
        }
      } catch (printError) {
        console.error("QR order accepted but KOT print failed:", printError);
        if (!waiterMode) {
          alert("QR order accepted, but KOT print failed. Please print manually.");
        }
      }

      await loadPendingQROrders();
      const updatedTables = await api.getTables();
      setTables(updatedTables || []);

      if (selectedTable && selectedTable === tableId) {
        const reloadedOrder = await api.getTableOrder(selectedTable);
        if (reloadedOrder && reloadedOrder.items) {
          const cartItems = mapAndNormalizeOrderItems(reloadedOrder.items);
          setCurrentOrder(cartItems);
        }
      }
    } catch (error) {
      console.error("Failed to accept QR order:", error);
      alert("Failed to accept QR order. Please try again.");
    } finally {
      setQrDecisionLoadingId(null);
    }
  }, [loadPendingQROrders, selectedTable, setTables, kotConfig, markItemsAsSent, waiterMode, mapAndNormalizeOrderItems]);

  const handleRejectQROrder = useCallback(async (orderId: string) => {
    try {
      const reason = rejectReasonByOrder[orderId] || { reasonCode: "ITEM_UNAVAILABLE", reasonText: "" };
      if (reason.reasonCode === "OTHER" && !reason.reasonText.trim()) {
        alert("Please provide a rejection reason text for 'Other'.");
        return;
      }

      setQrDecisionLoadingId(orderId);
      await api.decideQROrder(orderId, {
        action: "reject",
        reasonCode: reason.reasonCode,
        reasonText: reason.reasonText.trim() || undefined,
      });
      await loadPendingQROrders();
    } catch (error) {
      console.error("Failed to reject QR order:", error);
      alert("Failed to reject QR order. Please try again.");
    } finally {
      setQrDecisionLoadingId(null);
    }
  }, [loadPendingQROrders, rejectReasonByOrder]);





  // Reset state when component unmounts
  useEffect(() => {
    console.log("DineInPage mounted");
    return () => {
      // Cleanup function when component unmounts
      console.log("DineInPage unmounted");
    };
  }, []);



  // Load data when component mounts
  useEffect(() => {
    if (waiterMode) {
      return;
    }

    const loadInitialData = async () => {
      try {
        // Load menu items, categories, offers, offer categories, restaurant settings, and active happy hours
        const [items, cats, offersList, offerCats, settings, activeHappyHours] = await Promise.all([
          api.getMenuItems(),
          api.getCategories(),
          api.getOffers(),
          api.getOfferCategories(),
          api.getRestaurantSettings(),
          api.getActiveHappyHours()
        ]);
        setMenuItems(items || []);
        setOffers((offersList || []).filter((o: Offer) => o.isActive));
        setOfferCategories(offerCats || []);
        setHappyHours(activeHappyHours || []);
        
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
  }, [waiterMode]);

  // Keep menu/reference data fresh across web and mobile without manual refresh
  useEffect(() => {
    let mounted = true;

    const refreshReferenceData = async () => {
      try {
        const [items, cats, offersList, offerCats, activeHappyHours] = await Promise.all([
          api.getMenuItems(),
          api.getCategories(),
          api.getOffers(),
          api.getOfferCategories(),
          api.getActiveHappyHours()
        ]);

        if (!mounted) {
          return;
        }

        setMenuItems(items || []);
        setOffers((offersList || []).filter((o: Offer) => o.isActive));
        setOfferCategories(offerCats || []);
        setHappyHours(activeHappyHours || []);

        const categoryNames = ["All"];
        if (items && items.some((i: MenuItem) => i.isSpecial)) {
          categoryNames.push("TODAY'S SPECIALS");
        }
        categoryNames.push(...(cats || []).map((c: any) => c.name || c));
        if (offersList && offersList.some((o: Offer) => o.isActive)) {
          categoryNames.push("OFFERS");
        }
        setCategories(categoryNames);

        if (!waiterMode) {
          try {
            const settings = await api.getRestaurantSettings();
            if (mounted) {
              setRestaurantSettings(settings);
            }
          } catch (err) {
            console.error("Failed to refresh restaurant settings", err);
          }

          try {
            const logoResponse = await api.getLogo();
            if (mounted) {
              setLogoData(logoResponse.logoData);
            }
          } catch {
            // Ignore missing logo on refresh
          }
        }
      } catch (err) {
        console.error("Failed to auto-refresh menu data", err);
      }
    };

    const triggerRefresh = () => {
      void refreshReferenceData();
      void loadPendingQROrders();
    };

    const interval = window.setInterval(triggerRefresh, 15000);
    window.addEventListener("focus", triggerRefresh);
    window.addEventListener("pageshow", triggerRefresh);

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        triggerRefresh();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      mounted = false;
      window.clearInterval(interval);
      window.removeEventListener("focus", triggerRefresh);
      window.removeEventListener("pageshow", triggerRefresh);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [loadPendingQROrders, waiterMode]);



  // Load existing table order when selectedTable changes OR when tableOrders in context changes
  useEffect(() => {
    if (selectedTable && tables.length > 0) {
      const table = tables.find((t: Table) => t.id === selectedTable);
      const tableStatus = (table?.status || "").toLowerCase();
      if (table && tableStatus === "occupied") {
        // Try to load existing order from context first
        const order = getTableOrder(selectedTable);
        if (order && order.items) {
          // Load the existing items into the current order state
          const cartItems = mapAndNormalizeOrderItems(order.items);
          setCurrentOrder(cartItems);
        } else {
          // If no order in context, try to fetch from API
          api.getTableOrder(selectedTable).then(fetchedOrder => {
            if (fetchedOrder && fetchedOrder.items) {
              const cartItems = mapAndNormalizeOrderItems(fetchedOrder.items);
              setCurrentOrder(cartItems);
            }
          }).catch(err => {
            console.error("Failed to fetch table order", err);
          });
        }
      }
    }
  }, [selectedTable, tables, getTableOrder, mapAndNormalizeOrderItems]);

  const selectedTableData = useMemo(() => {
    const data = tables.find((t: Table) => t.id === selectedTable);
    console.log("Selected table data:", data);
    return data;
  }, [tables, selectedTable]);

  const existingTableOrder = useMemo(() => {
    const order = selectedTable ? getTableOrder(selectedTable) : undefined;
    console.log("Existing table order:", order);
    return order;
  }, [selectedTable, getTableOrder]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    
    // Don't show menu items when "OFFERS" category is selected
    if (selectedCategory === "OFFERS") {
      return [];
    }
    
    const filtered = menuItems.filter((item) => {
      if (item.isAvailable === false) {
        return false;
      }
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
        const updated = prev.map((i) =>
          i.id === offerCartItem.id ? { ...i, quantity: i.quantity + 1 } : i
        );
        return mergeOrderItemsForWebDisplay(updated);
      }
      return mergeOrderItemsForWebDisplay([...prev, offerCartItem]);
    });
  }, [mergeOrderItemsForWebDisplay]);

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
    
    setCurrentOrder((prev) => mergeOrderItemsForWebDisplay([...prev, offerCartItem]));
    setShowOfferSelectionDialog(false);
    setPendingOffer(null);
    setOfferSelections({});
  }, [pendingOffer, offerSelections, mergeOrderItemsForWebDisplay]);

  const getPendingItems = useCallback(() => {
    return currentOrder.map((it) => {
      // Calculate the quantity that needs to be printed (current qty - already printed qty)
      const qtyToPrint = it.quantity - (it.printedQuantity || 0);
      return qtyToPrint > 0 ? { ...it, quantity: qtyToPrint, sentToKitchen: false } : null;
    }).filter(Boolean) as CartItem[];
  }, [currentOrder]);

  const getAllCombinedItems = useCallback(() => {
    return currentOrder;
  }, [currentOrder]);

  const subtotal = useMemo(() => {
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

  const handleTableSelect = useCallback((tableId: string) => {
    // Start with a fresh local cart when switching tables
    setCurrentOrder([]);
    setSelectedTable(tableId);

    // If table is occupied, automatically load existing order
    const table = tables.find((t: Table) => t.id === tableId);
    const tableStatus = (table?.status || "").toLowerCase();
    if (table && tableStatus === "occupied") {
      const order = getTableOrder(tableId);
      if (order && order.items) {
        // Load the existing items into the current order state
        const cartItems = mapAndNormalizeOrderItems(order.items);
        setCurrentOrder(cartItems);
      }
    }
  }, [tables, getTableOrder, mapAndNormalizeOrderItems]);
  const handleCategorySelect = useCallback((c: string) => setSelectedCategory(c), []);
  const handleSearchChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => setSearchQuery(e.target.value), []);

  // Utility function to get effective price with Happy Hour discount
  const getEffectivePrice = useCallback((item: MenuItem): { price: number; isHappyHour: boolean } => {
    console.log(`Getting effective price for item: ${item.name} (${item.id})`);
    console.log(`Current happy hours:`, happyHours);
    
    // Check if item is in any active happy hour
    for (const hh of happyHours) {
      console.log(`Checking happy hour: ${hh.name}, itemIds:`, hh.itemIds);
      if (hh.itemIds.includes(item.id)) {
        console.log(`✓ Item ${item.name} found in happy hour ${hh.name}, applying price: ₹${hh.fixedPrice}`);
        return { price: hh.fixedPrice, isHappyHour: true };
      }
    }
    console.log(`No happy hour match for ${item.name}, using regular price: ₹${item.price}`);
    return { price: item.price, isHappyHour: false };
  }, [happyHours]);

  const addToOrder = useCallback((item: MenuItem) => {
    console.log('Adding item to order:', item);

    // Get effective price (with Happy Hour discount if applicable)
    const { price: effectivePrice } = getEffectivePrice(item);

    setCurrentOrder((prev) => {
      // Merge menu adds into an existing plain row for this item.
      const existingIndex = prev.findIndex(
        (p) => p.id === item.id && !p.isOffer && (p.specialInstructions || "").trim() === ""
      );

      if (existingIndex !== -1) {
        // Update quantity of existing item
        const updated = [...prev];
        updated[existingIndex] = {
          ...updated[existingIndex],
          quantity: updated[existingIndex].quantity + 1,
          price: effectivePrice // Update price in case Happy Hour status changed
        };
        console.log('Updated existing item, new order:', updated);
        return mergeOrderItemsForWebDisplay(updated);
      }

      // Add new item with effective price
      const orderItem: CartItem = {
        id: item.id,
        name: item.name,
        price: effectivePrice,
        quantity: 1,
        sentToKitchen: false,
        department: item.department,
        specialInstructions: "",
        orderSource: "manual"
      };
      const newOrder = [...prev, orderItem];
      console.log('Added new item, new order:', newOrder);
      return mergeOrderItemsForWebDisplay(newOrder);
    });
  }, [getEffectivePrice, mergeOrderItemsForWebDisplay]);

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
    // Don't clear the selected table when holding an order
  }, []);

    const generateKOTContent = useCallback(
    (items: CartItem[], isAdditional = false, department?: string, kotNumber?: number, tableName?: string) => {
      const now = new Date();
      const paperSize = kotConfig.paperSize || "80mm";
      const receiptWidth = paperSize === "58mm" ? "58mm" : paperSize === "112mm" ? "112mm" : "80mm";
      const baseFontSize = paperSize === "58mm" ? "12px" : paperSize === "112mm" ? "17px" : "14px";
      const kotNumberSize = paperSize === "58mm" ? "44px" : paperSize === "112mm" ? "72px" : "58px";
      const kotLabel = kotNumber ? String(kotNumber) : String(Date.now()).slice(-4);
      const tableLabel = tableName || selectedTableData?.name || "N/A";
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
          if (item.specialInstructions) {
            details.push(`<div class="item-sub">Note: ${escapeHtml(item.specialInstructions)}</div>`);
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
  <div class="meta-line">Order Type: Dine-In</div>
  <div class="meta-line">Table No.: ${escapeHtml(tableLabel)}</div>
  <div class="meta-line">Department: ${escapeHtml(departmentLabel)}</div>
  <div class="meta-line">KOT No.: ${escapeHtml(kotLabel)}</div>
  <div class="kot-no">${escapeHtml(kotLabel)}</div>
  ${isAdditional ? `<div class="additional">ADDITIONAL KOT</div>` : ""}
  <div class="items">${itemLines}</div>
  <div class="footer">Generated by ${escapeHtml(generatedBy)}</div>
</body>
</html>`;
    },
    [kotConfig.paperSize, selectedTableData?.name, restaurantSettings?.email]
  );

  const printKOT = useCallback(
    async (items: CartItem[], isAdditional = false, kotNumber?: number, tableName?: string) => {
      if (isElectronApp()) {
        const result = await directPrintKOT(
          kotConfig.selectedPrinter,
          generateKOTContent(items, isAdditional, undefined, kotNumber, tableName),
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

      popup.document.write(generateKOTContent(items, isAdditional, undefined, kotNumber, tableName));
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
    async (items: CartItem[], isAdditional = false, kotNumber?: number, tableName?: string) => {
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
            generateKOTContent(deptItems, isAdditional, department, kotNumber, tableName),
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
        popup.document.write(generateKOTContent(deptItems, isAdditional, department, kotNumber, tableName));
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
    const allItems = getAllCombinedItems();
    const sub = allItems.reduce((s, i) => s + i.price * i.quantity, 0);
    const taxRate = restaurantSettings?.taxRate || 0.0;
    const t = sub * (taxRate / 100);
    const tot = sub + t;
    const productCount = allItems.length;
    const totalQuantity = allItems.reduce((sum, item) => sum + item.quantity, 0);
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
      <div class="info-row">Order Type: Dine-In</div>
      <div class="info-row">Table No. : ${escapeHtml(selectedTableData?.name || "N/A")}</div>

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
          ${allItems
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
              const specialLine = item.specialInstructions
                ? `<div class="sub-line">Note: ${escapeHtml(item.specialInstructions)}</div>`
                : "";
              return `
                <tr>
                  <td>
                    <div class="item-title">${escapeHtml(item.name || "")}</div>
                    ${offerLines}
                    ${specialLine}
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
  }, [getAllCombinedItems, selectedTableData?.name, restaurantSettings, billConfig.paperSize, billConfig.displayLogoInHeader, logoData]);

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
    if (!pending.length) {
      alert("No new items to place order.");
      return;
    }

    try {
      let kotWarning: string | null = null;

      if (!waiterMode) {
        try {
          const response = await api.getNextKOTNumber();
          const kotNumber = response.kotNumber;

          if (kotConfig.printByDepartment) {
            await printKOTByDepartment(pending, false, kotNumber);
          } else {
            await printKOT(pending, false, kotNumber);
          }

          setCurrentOrder((prev) => prev.map(item => ({
            ...item,
            printedQuantity: item.quantity
          })));
        } catch (kotError) {
          console.error('KOT generation/printing failed:', kotError);
          kotWarning = "Order placed, but KOT printing failed.";
        }
      }

      // Add items to table order in context
      if (selectedTable && selectedTableData) {
        await addItemsToTable(selectedTable, selectedTableData.name, pending);

        // Mark items as sent to kitchen
        await markItemsAsSent(selectedTable);

        // Reload the table order to show all items including sent ones
        const order = getTableOrder(selectedTable);
        if (order && order.items) {
          const cartItems = mapAndNormalizeOrderItems(order.items).map((item) => ({
            ...item,
            printedQuantity: item.quantity,
            sentToKitchen: true,
          }));
          setCurrentOrder(cartItems);
        }

        if (waiterMode) {
          alert("Order sent to kitchen.");
        } else {
          if (kotWarning) {
            alert(kotWarning);
          }
          setShowHoldDialog(true);
        }
      }
    } catch (error) {
      console.error('Error placing order:', error);
      const message = error instanceof Error && error.message
        ? error.message
        : 'Failed to place order. Please try again.';
      alert(message);
    }
  }, [getPendingItems, kotConfig, printKOT, printKOTByDepartment, selectedTable, selectedTableData, addItemsToTable, markItemsAsSent, getTableOrder, waiterMode, mapAndNormalizeOrderItems]);



  const holdOrder = useCallback(() => {
    setShowHoldDialog(false);
    // Order is already held in the backend, just close the dialog
  }, []);

  const generateBillFromHold = useCallback(() => {
    setShowHoldDialog(false);
    setShowBillDialog(true);
  }, []);

  const generateBill = useCallback(async () => {
    if (!selectedTable || !selectedTableData) return;

    // Get all items from the table order
    const order = getTableOrder(selectedTable);
    if (!order || !order.items || order.items.length === 0) {
      alert("No items in order to generate bill.");
      return;
    }

    const allItems = order.items;
    const sub = allItems.reduce((s: number, i: any) => s + i.price * i.quantity, 0);
    const taxRate = restaurantSettings?.taxRate || 0.0;
    const t = sub * (taxRate / 100);
    const tot = sub + t;

    // Create fresh timestamp at exact moment of invoice generation
    const currentTime = new Date();
    const invoice = {
      id: currentTime.getTime().toString(),
      billNumber: `BILL-${currentTime.getTime()}`,
      orderType: "dine-in",
      tableName: selectedTableData.name,
      items: allItems,
      subtotal: sub,
      tax: t,
      total: tot,
      timestamp: currentTime,
    } as any;

    await addInvoice(invoice);

    // Complete the table order (clears order and makes table available)
    await completeTableOrder(selectedTable);

    // If table was merged, unmerge it
    if (selectedTableData.mergedWith && selectedTableData.mergedWith.length > 0) {
      try {
        await api.unmergeTables(selectedTable);
      } catch (error) {
        console.error('Error unmerging tables:', error);
      }
    }

    // Reload tables to reflect changes
    const updatedTables = await api.getTables();
    setTables(updatedTables || []);

    // Clear local state and localStorage
    setCurrentOrder([]);
    setSelectedTable("");
    localStorage.removeItem('dineInSelectedTable');
    setShowBillDialog(false);

    alert("Bill generated successfully! Table is now available.");
  }, [selectedTable, selectedTableData, getTableOrder, addInvoice, completeTableOrder, restaurantSettings, setTables]);

  // Merge Tables Handlers
  const handleMergeMode = useCallback(() => {
    setMergeMode(true);
    setSelectedTablesForMerge([]);
  }, []);

  const handleTableSelectForMerge = useCallback((tableId: string) => {
    const table = tables.find((t: Table) => t.id === tableId);
    
    // Only allow selection of available tables
    if (table && table.status !== 'available') {
      alert('Only available tables can be merged');
      return;
    }
    
    setSelectedTablesForMerge(prev => {
      if (prev.includes(tableId)) {
        return prev.filter(id => id !== tableId);
      } else {
        return [...prev, tableId];
      }
    });
  }, [tables]);

  const handleMergeTables = useCallback(async () => {
    if (selectedTablesForMerge.length < 2) {
      alert('Please select at least 2 tables to merge');
      return;
    }

    // Check if all selected tables are available and in the same category
    const selectedTableData = tables.filter((t: Table) => selectedTablesForMerge.includes(t.id));
    
    // Verify all tables are available
    const occupiedTables = selectedTableData.filter((t: Table) => t.status !== 'available');
    if (occupiedTables.length > 0) {
      alert('All tables must be available to merge');
      return;
    }
    
    // Verify all tables are in the same category
    const categories = new Set(selectedTableData.map((t: Table) => t.category));
    if (categories.size > 1) {
      alert('All tables must be in the same category to merge');
      return;
    }

    try {
      await api.mergeTables(selectedTablesForMerge);
      
      // Reload tables to reflect merge
      const updatedTables = await api.getTables();
      setTables(updatedTables || []);
      
      setMergeMode(false);
      setSelectedTablesForMerge([]);
      alert('Tables merged successfully!');
    } catch (error) {
      console.error('Error merging tables:', error);
      alert('Failed to merge tables. Please try again.');
    }
  }, [selectedTablesForMerge, tables, setTables]);

  const handleCancelMerge = useCallback(() => {
    setMergeMode(false);
    setSelectedTablesForMerge([]);
  }, []);

  // Shift Table Handlers
  const handleShiftMode = useCallback(() => {
    setShiftMode(true);
    setShiftFromTable("");
    setShiftToTable("");
  }, []);

  const handleShiftTableSelect = useCallback((tableId: string) => {
    if (!shiftFromTable) {
      // First selection - source table
      const table = tables.find((t: Table) => t.id === tableId);
      if (table && table.status === 'occupied') {
        setShiftFromTable(tableId);
      } else {
        alert('Please select an occupied table to shift from');
      }
    } else if (!shiftToTable) {
      // Second selection - destination table
      const table = tables.find((t: Table) => t.id === tableId);
      if (table && table.status === 'available') {
        setShiftToTable(tableId);
        setShowShiftDialog(true);
      } else {
        alert('Please select an available table to shift to');
      }
    }
  }, [shiftFromTable, shiftToTable, tables]);

  const handleConfirmShift = useCallback(async () => {
    if (!shiftFromTable || !shiftToTable) return;

    try {
      // Use context method to shift table order (updates context state)
      await shiftTableOrder(shiftFromTable, shiftToTable);
      
      setShiftMode(false);
      setShiftFromTable("");
      setShiftToTable("");
      setShowShiftDialog(false);
      alert('Order shifted successfully!');
    } catch (error) {
      console.error('Error shifting table:', error);
      alert('Failed to shift table. Please try again.');
    }
  }, [shiftFromTable, shiftToTable, shiftTableOrder]);

  const handleCancelShift = useCallback(() => {
    setShiftMode(false);
    setShiftFromTable("");
    setShiftToTable("");
    setShowShiftDialog(false);
  }, []);







  // Determine if cart should be visible
  const isCartVisible = selectedTable || currentOrder.length > 0;
  const isWaiterMobileLayout = waiterMode && isMobileLayout;
  const useWaiterBottomCart = waiterMode;
  const cartCount = useMemo(
    () => currentOrder.reduce((sum, item) => sum + item.quantity, 0),
    [currentOrder]
  );
  const pendingItemsCount = useMemo(() => getPendingItems().length, [getPendingItems]);
  const showWaiterMobileCartBar = useWaiterBottomCart && Boolean(selectedTable);
  const cartCountByItem = useMemo(() => {
    const map = new Map<string, number>();
    currentOrder.forEach((item) => {
      map.set(item.id, (map.get(item.id) || 0) + item.quantity);
    });
    return map;
  }, [currentOrder]);

  useEffect(() => {
    if (!useWaiterBottomCart || !isCartVisible) {
      setShowMobileCartDialog(false);
    }
  }, [useWaiterBottomCart, isCartVisible]);

  return (
    <>
      <div
        className={showWaiterMobileCartBar ? "h-full flex flex-col" : "h-full"}
        style={waiterMode ? { height: `calc(100dvh - ${WAITER_HEADER_HEIGHT}px)` } : undefined}
      >
        {/* Main Content Area - accounts for cart width, no gap */}
        <div
          className={showWaiterMobileCartBar ? "flex-1 overflow-y-auto" : "h-full overflow-y-auto"}
          style={{
            width: isCartVisible && !useWaiterBottomCart ? `calc(100% - ${DESKTOP_CART_WIDTH}px)` : '100%',
            height: waiterMode && !showWaiterMobileCartBar ? `calc(100dvh - ${WAITER_HEADER_HEIGHT}px)` : undefined,
            transition: 'width 0.3s ease',
            marginRight: 0,
            paddingRight: 0
          }}
        >
          <div
            className={isWaiterMobileLayout ? "p-4 md:p-6" : "p-6"}
          >
          {!selectedTable && (
            <div>
              <div className="mb-6">
                <h2 className="text-gray-900 mb-2">{waiterMode ? "Tables" : "Select Table"}</h2>
                <p className="text-muted-foreground">
                  {mergeMode 
                    ? "Select available tables to merge (same category only)" 
                    : shiftMode 
                    ? shiftFromTable 
                      ? "Now select destination table (available only)" 
                      : "Select source table (occupied only)"
                    : "Choose a table for dine-in order"}
                </p>
              </div>
              
              {/* Action Buttons */}
              {!mergeMode && !shiftMode && (
                <div className={isWaiterMobileLayout ? "flex flex-wrap gap-3 mb-6" : "flex gap-3 mb-6"}>
                  {qrFeaturesEnabled && (
                    <Button
                      onClick={() => setShowQRRequestsDialog(true)}
                      variant="outline"
                      className="flex items-center gap-2"
                      style={{ borderColor: '#6D9773', color: '#0C3B2E' }}
                    >
                      <QrCode className="size-4" />
                      QR Requests
                      <Badge className="ml-1" variant={pendingQROrders.length > 0 ? "destructive" : "secondary"}>
                        {pendingQROrders.length}
                      </Badge>
                    </Button>
                  )}
                  <Button
                    onClick={handleMergeMode}
                    variant="outline"
                    className="flex items-center gap-2"
                    style={{ borderColor: '#6D9773', color: '#0C3B2E' }}
                  >
                    <Merge className="size-4" />
                    Merge Tables
                  </Button>
                  <Button
                    onClick={handleShiftMode}
                    variant="outline"
                    className="flex items-center gap-2"
                    style={{ borderColor: '#6D9773', color: '#0C3B2E' }}
                  >
                    <ArrowRightLeft className="size-4" />
                    Shift Table
                  </Button>
                </div>
              )}

              {/* Merge Mode Actions */}
              {mergeMode && (
                <div className={isWaiterMobileLayout ? "flex flex-wrap gap-3 mb-6" : "flex gap-3 mb-6"}>
                  <Button
                    onClick={handleMergeTables}
                    disabled={selectedTablesForMerge.length < 2}
                    className="text-white font-medium"
                    style={{ backgroundColor: '#6D9773' }}
                  >
                    <Merge className="size-4 mr-2" />
                    Merge Selected ({selectedTablesForMerge.length})
                  </Button>
                  <Button
                    onClick={handleCancelMerge}
                    variant="outline"
                  >
                    Cancel
                  </Button>
                </div>
              )}

              {/* Shift Mode Actions */}
              {shiftMode && (
                <div className={isWaiterMobileLayout ? "flex flex-wrap gap-3 mb-6" : "flex gap-3 mb-6"}>
                  <Button
                    onClick={handleCancelShift}
                    variant="outline"
                  >
                    Cancel Shift
                  </Button>
                  {shiftFromTable && (
                    <Badge variant="default" className="px-3 py-2">
                      From: Table {tables.find((t: Table) => t.id === shiftFromTable)?.name}
                    </Badge>
                  )}
                </div>
              )}

              <div className={isWaiterMobileLayout ? "grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4" : "grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4"}>
                {tables.map((table: Table) => {
                  const isSelectedForMerge = selectedTablesForMerge.includes(table.id);
                  const isShiftSource = shiftFromTable === table.id;
                  
                  // Hide secondary merged tables from display (status = 'merged')
                  if (table.status === 'merged') {
                    return null;
                  }
                  
                  // Calculate combined seat count for merged tables
                  let totalSeats = table.seats;
                  let displayName = table.name;
                  if (table.mergedWith && table.mergedWith.length > 0) {
                    const mergedTables = tables.filter((t: Table) => table.mergedWith?.includes(t.id));
                    totalSeats += mergedTables.reduce((sum: number, t: Table) => sum + t.seats, 0);
                    const mergedNames = mergedTables.map((t: Table) => t.name).join(', ');
                    displayName = `${table.name} + ${mergedNames}`;
                  }
                  
                  return (
                    <Card
                      key={table.id}
                      onClick={() => {
                        if (mergeMode) {
                          handleTableSelectForMerge(table.id);
                        } else if (shiftMode) {
                          handleShiftTableSelect(table.id);
                        } else {
                          handleTableSelect(table.id);
                        }
                      }}
                      className="cursor-pointer border-[3px] rounded-lg overflow-hidden hover:shadow-lg transition-all relative"
                      style={{
                        backgroundColor: isSelectedForMerge
                          ? '#DBEAFE'
                          : isShiftSource
                          ? '#FEF3C7'
                          : table.status === "available"
                          ? '#BBF7D0'
                          : '#FECACA',
                        borderColor: isSelectedForMerge
                          ? '#3B82F6'
                          : isShiftSource
                          ? '#F59E0B'
                          : table.status === "available"
                          ? '#16A34A'
                          : '#DC2626',
                        borderStyle: 'solid',
                        boxShadow: (isSelectedForMerge || isShiftSource) 
                          ? '0 0 0 3px rgba(59, 130, 246, 0.2)' 
                          : table.status === "occupied"
                          ? '0 2px 4px rgba(220, 38, 38, 0.1)'
                          : '0 2px 4px rgba(22, 163, 74, 0.1)'
                      }}
                    >
                      {/* Seat Count Badge in Top-Right Corner */}
                      <div className="absolute top-4 right-4 z-10">
                        <div className="flex items-center gap-2 bg-white/95 backdrop-blur-sm px-3 py-2 rounded-full shadow-md border border-gray-300">
                          <Armchair className="size-4 text-gray-700" />
                          <span className="text-sm font-semibold text-gray-900">{totalSeats}</span>
                        </div>
                      </div>
                      
                      <CardHeader className="p-4 pt-5">
                        <div className="text-center space-y-3">
                          <div>
                            <p className="text-gray-900 mb-2 font-semibold text-base">Table {displayName}</p>
                            <Badge
                              variant="outline"
                              style={{
                                backgroundColor: table.status === "available" ? '#16A34A' : '#DC2626',
                                color: '#FFFFFF',
                                borderColor: table.status === "available" ? '#15803D' : '#B91C1C',
                                fontWeight: '500'
                              }}
                            >
                              {table.status === "available" ? "Available" : "Occupied"}
                            </Badge>
                          </div>
                          <div className="text-muted-foreground text-sm">{table.category}</div>
                          {table.mergedWith && table.mergedWith.length > 0 && (
                            <div className="pt-2 border-t border-blue-200">
                              <Badge variant="secondary" className="text-xs">
                                Merged: {table.mergedWith.length} table(s) combined
                              </Badge>
                            </div>
                          )}
                        </div>
                      </CardHeader>
                    </Card>
                  );
                })}
              </div>
            </div>
          )}

          {(selectedTable) && (
            <>
              <div className={isWaiterMobileLayout ? "mb-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between" : "mb-6 flex items-center justify-between"}>
                <div>
                  <h2 className="text-gray-900 mb-2">{selectedTableData ? `Table ${selectedTableData.name}` : "Dine-In Order"}</h2>
                  <p className="text-muted-foreground">Select items to add to order</p>
                </div>
                <Button 
                  variant="outline" 
                  onClick={() => {
                    setSelectedTable("");
                    setCurrentOrder([]);
                    localStorage.removeItem('dineInSelectedTable');
                  }}
                  className="flex items-center gap-2"
                >
                  <ChevronLeft className="size-4" />
                  Back to Tables
                </Button>
              </div>

              <div className="mb-6"><div className="relative"><Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400" /><Input value={searchQuery} onChange={handleSearchChange} placeholder="Search menu items..." className="pl-10 w-full" /></div></div>

              <div className="flex gap-2 mb-6 flex-wrap">{categories.map((c) => (<Button key={c} variant={selectedCategory === c ? "default" : "outline"} onClick={() => handleCategorySelect(c)}>{c}</Button>))}</div>

              <div className={isWaiterMobileLayout ? "grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4" : "grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4"}>
                {filteredItems.length === 0 && filteredOffers.length === 0 && (<div className="col-span-full text-center py-12 text-gray-500"><Search className="size-12 mx-auto mb-4 opacity-20" /><p>No items found</p></div>)}

                {/* Display Menu Items */}
                {filteredItems.map((item) => {
                  const { price: effectivePrice, isHappyHour } = getEffectivePrice(item);
                  const itemQtyInCart = cartCountByItem.get(item.id) || 0;
                  return (
                  <Card 
                    key={item.id}
                    onClick={!useWaiterBottomCart ? () => {
                      console.log('Card clicked for item:', item);
                      addToOrder(item);
                    } : undefined}
                    className={`hover:shadow-lg transition-all rounded-lg overflow-hidden ${useWaiterBottomCart ? "cursor-default" : "cursor-pointer"}`}
                    style={{
                      backgroundImage: api.getMenuItemCardBackground(item.imageUrl),
                      backgroundSize: 'cover',
                      backgroundPosition: 'center',
                      minHeight: '280px',
                      maxHeight: '280px',
                      border: item.imageUrl ? '2px solid rgba(109, 151, 115, 0.3)' : '2px solid ' + (isHappyHour ? '#FFBA00' : '#6D9773'),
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
                              {isHappyHour && (
                                <Badge variant="default" className="bg-orange-500 text-white text-xs">HAPPY HOUR</Badge>
                              )}
                            </div>
                            <p className={`text-sm mt-1 ${item.imageUrl ? 'text-white drop-shadow' : 'text-gray-700'}`}>{item.category}</p>
                          </div>
                          <div className="text-right">
                            {isHappyHour ? (
                              <>
                                <p className="text-sm line-through text-gray-300">₹{item.price}</p>
                                <p className="text-lg font-bold text-orange-400 drop-shadow-lg">₹{effectivePrice}</p>
                              </>
                            ) : (
                              <p className={`text-lg font-bold ${item.imageUrl ? 'text-white drop-shadow-lg bg-green-600/80' : 'text-green-700'} px-3 py-1 rounded-lg`}>₹{item.price}</p>
                            )}
                          </div>
                        </div>
                        <p className={`text-sm ${item.imageUrl ? 'text-white drop-shadow' : 'text-gray-700'}`}>{item.description}</p>
                      </div>
                    </CardHeader>
                    {useWaiterBottomCart && (
                      <CardContent className="p-4 pt-0">
                        <Button
                          onClick={(e) => {
                            e.stopPropagation();
                            addToOrder(item);
                          }}
                          variant="default"
                          type="button"
                          className="w-full text-white font-medium"
                          style={{ backgroundColor: '#6D9773' }}
                        >
                          <Plus className="size-4 mr-2" />
                          {itemQtyInCart > 0 ? `Added (${itemQtyInCart})` : "Add to Cart"}
                        </Button>
                      </CardContent>
                    )}
                  </Card>
                );})}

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
            </>
          )}
          </div>
        </div>
        {showWaiterMobileCartBar && (
          <div
            className="w-full border-t-2 shadow-2xl"
            style={{
              height: `${WAITER_HEADER_HEIGHT}px`,
              backgroundColor: '#0C3B2E',
              borderColor: '#08291F'
            }}
          >
            <div className="h-full px-3 flex items-center gap-2">
              <p className="text-sm font-semibold text-white truncate min-w-0 flex-1">
                {selectedTableData ? `Table ${selectedTableData.name}` : "Current Order"} | {cartCount} {cartCount === 1 ? "item" : "items"}
              </p>
              <Button
                variant="default"
                onClick={() => setShowMobileCartDialog(true)}
                className="shrink-0 font-semibold border h-10"
                style={{ backgroundColor: '#FFFFFF', color: '#0C3B2E', borderColor: '#FFFFFF' }}
              >
                View Cart
              </Button>
              <Button
                onClick={placeOrder}
                disabled={pendingItemsCount === 0}
                className="font-semibold shrink-0 h-10"
                style={{ backgroundColor: '#FFBA00', color: '#1F2937' }}
              >
                Place Order
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* Cart Sidebar - Fixed at viewport level, same height as side nav */}
      {isCartVisible && !useWaiterBottomCart && (
        <aside
          className={isWaiterMobileLayout ? "bg-white flex flex-col w-full border-t-2 mt-2" : "w-[420px] bg-white flex flex-col shadow-2xl"}
          style={{
            position: isWaiterMobileLayout ? 'relative' : 'fixed',
            top: isWaiterMobileLayout ? 'auto' : waiterMode ? `${WAITER_HEADER_HEIGHT}px` : '0',
            right: isWaiterMobileLayout ? 'auto' : '0',
            width: isWaiterMobileLayout ? '100%' : `${DESKTOP_CART_WIDTH}px`,
            height: isWaiterMobileLayout ? 'auto' : waiterMode ? `calc(100vh - ${WAITER_HEADER_HEIGHT}px)` : '100vh',
            backgroundColor: '#ffffff',
            zIndex: isWaiterMobileLayout ? 'auto' : 30,
            borderLeft: isWaiterMobileLayout ? 'none' : '2px solid #e5e7eb'
          }}
        >
          {/* Cart Header - Fixed, no scroll */}
          <header className={isWaiterMobileLayout ? "px-4 md:px-8 py-4 md:py-5 border-b-2 flex-shrink-0 bg-white" : "px-8 py-5 border-b-2 flex-shrink-0 bg-white pt-6"}>
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-xl font-semibold">
                  {selectedTableData ? `Table ${selectedTableData.name}` : "Current Order"}
                </h3>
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
            <div className={isWaiterMobileLayout ? "px-4 md:px-8 py-4 md:py-5 space-y-4" : "px-8 py-5 space-y-4"}>
              {currentOrder.length === 0 ? (
                <div className="text-center py-10 text-gray-500">
                  <ShoppingCart className="size-16 mx-auto mb-4 text-gray-300" />
                  <div>No items in order</div>
                </div>
              ) : (
                <div className="space-y-4">
                  {/* Show all items */}
                  {currentOrder.map((it, idx) => (
                    <div
                      key={`${it.id}-${idx}`}
                      className={isWaiterMobileLayout ? "flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between p-4 md:p-5 border-2 border-gray-200 rounded-lg bg-gray-50 hover:bg-gray-100 transition-colors" : "flex items-start justify-between p-5 border-2 border-gray-200 rounded-lg bg-gray-50 hover:bg-gray-100 transition-colors"}
                    >
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 mb-3">
                          <div className="font-semibold text-lg">{it.name}</div>
                          {it.isOffer && (
                            <Badge variant="secondary" className="bg-green-100 text-green-800">
                              OFFER
                            </Badge>
                          )}
                          {it.orderSource === "qr_ordering" && (
                            <Badge variant="outline" className="border-blue-300 text-blue-700">
                              QR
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

                        {!!it.specialInstructions && (
                          <div className="mb-3 text-xs text-orange-800 bg-orange-50 border border-orange-200 rounded px-2 py-1">
                            Note: {it.specialInstructions}
                          </div>
                        )}
                        
                        <div className="flex items-center gap-4">
                          <div className="flex items-center gap-3">
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => updateQuantity(it.id, -1)}
                              className="h-9 w-18 text-base font-bold"
                            >
                              -
                            </Button>
                            <div className="w-12 text-center font-semibold text-lg">{it.quantity}</div>
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => updateQuantity(it.id, 1)}
                              className="h-9 w-18 text-base font-bold"
                            >
                              +
                            </Button>
                          </div>
                          <div className="ml-auto font-bold text-lg" style={{ color: '#0C3B2E' }}>
                            ₹{(it.price * it.quantity).toFixed(2)}
                          </div>
                        </div>
                      </div>
                      <div className={isWaiterMobileLayout ? "ml-0 self-end sm:ml-4 sm:self-auto" : "ml-4"}>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => removeFromOrder(it.id)}
                          className="text-red-500 hover:text-red-700 hover:bg-red-50 h-9 w-9"
                        >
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
          <div className={isWaiterMobileLayout ? "border-t-2 px-4 md:px-8 py-4 md:py-5 flex-shrink-0 bg-white" : "border-t-2 px-8 py-5 flex-shrink-0 bg-white"}>
            <div className="space-y-2">
              <div className="flex justify-between text-sm">
                <span>Subtotal</span>
                <span>₹{subtotal.toFixed(2)}</span>
              </div>
              <div className="flex justify-between text-sm">
                <span>GST ({restaurantSettings?.taxRate || 0}%)</span>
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
                <Printer className="mr-2" />
                Place Order
              </Button>

              {!waiterMode && selectedTable && getTableOrder(selectedTable) && getTableOrder(selectedTable)!.items.length > 0 && (
                <Button
                  onClick={() => setShowBillDialog(true)}
                  className="w-full text-white font-medium transition-all"
                  style={{ backgroundColor: '#6D9773' }}
                  onMouseEnter={(e: any) => e.currentTarget.style.backgroundColor = '#5A7F61'}
                  onMouseLeave={(e: any) => e.currentTarget.style.backgroundColor = '#6D9773'}
                >
                  <Printer className="mr-2" />
                  Generate Bill
                </Button>
              )}
            </div>
          </div>
        </aside>
      )}

      {useWaiterBottomCart && showMobileCartDialog && (
        <div
          className="fixed inset-0 z-[170] bg-black/55 backdrop-blur-md flex items-center justify-center p-3"
          onClick={() => setShowMobileCartDialog(false)}
        >
          <div
            className="w-full max-w-xl rounded-2xl shadow-2xl border overflow-hidden flex flex-col max-h-[82dvh]"
            style={{ backgroundColor: "#F1F6F2", borderColor: "#B8D0BD" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b flex-shrink-0 bg-white/95">
              <h3 className="text-base font-semibold text-gray-900">
                {selectedTableData ? `Table ${selectedTableData.name}` : "Current Order"}
              </h3>
              <p className="text-xs text-gray-500">Review items and quantities before placing order.</p>
            </div>

            <div
              className="overflow-y-auto px-4 py-3 space-y-3"
              style={{ maxHeight: `${WAITER_CART_VISIBLE_ITEMS * WAITER_CART_ITEM_ROW_HEIGHT}px` }}
            >
              {currentOrder.length === 0 ? (
                <div className="text-center py-8 text-gray-500">
                  <ShoppingCart className="size-12 mx-auto mb-3 text-gray-300" />
                  <p>No items in order</p>
                </div>
              ) : (
                currentOrder.map((it, idx) => (
                  <div
                    key={`${it.id}-${idx}`}
                    className="border rounded-lg p-3 bg-white space-y-3"
                    style={{ borderColor: "#D7E6DA" }}
                  >
                    <div className="flex items-start gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="font-semibold text-sm text-gray-900 truncate">{it.name}</p>
                        {!!it.specialInstructions && (
                          <p className="text-xs text-orange-700 mt-1">Note: {it.specialInstructions}</p>
                        )}
                      </div>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => removeFromOrder(it.id)}
                        className="text-red-500 hover:text-red-700 hover:bg-red-50 h-8 w-8"
                      >
                        <Trash2 className="size-4" />
                      </Button>
                    </div>

                    <div className="flex items-center gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => updateQuantity(it.id, -1)}
                        className="h-8 w-8 p-0 text-base font-bold"
                      >
                        -
                      </Button>
                      <div className="w-8 text-center font-semibold">{it.quantity}</div>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => updateQuantity(it.id, 1)}
                        className="h-8 w-8 p-0 text-base font-bold"
                      >
                        +
                      </Button>
                      <div className="ml-auto text-sm font-semibold" style={{ color: '#0C3B2E' }}>
                        ₹{(it.price * it.quantity).toFixed(2)}
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="border-t px-4 py-3 bg-white/95 flex-shrink-0">
              <div className="space-y-1.5 text-sm">
                <div className="flex justify-between">
                  <span>Subtotal</span>
                  <span>₹{subtotal.toFixed(2)}</span>
                </div>
                <div className="flex justify-between">
                  <span>GST ({restaurantSettings?.taxRate || 0}%)</span>
                  <span>₹{tax.toFixed(2)}</span>
                </div>
                <div className="flex justify-between pt-1 border-t font-semibold">
                  <span>Total</span>
                  <span style={{ color: '#0C3B2E' }}>₹{total.toFixed(2)}</span>
                </div>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <Button variant="outline" onClick={() => setShowMobileCartDialog(false)}>
                  Close
                </Button>
                <Button
                  onClick={async () => {
                    await placeOrder();
                    setShowMobileCartDialog(false);
                  }}
                  disabled={pendingItemsCount === 0 || !selectedTable}
                  className="text-white font-medium"
                  style={{ backgroundColor: '#6D9773' }}
                >
                  <Printer className="mr-2" />
                  Place
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}



      {qrFeaturesEnabled && (
        <Dialog open={showQRRequestsDialog} onOpenChange={setShowQRRequestsDialog}>
          <DialogContent className="max-w-3xl max-h-[85vh] overflow-hidden flex flex-col p-6">
            <DialogHeader>
              <DialogTitle>Pending QR Requests</DialogTitle>
              <DialogDescription>
                Review customer QR orders before moving them into the table order workflow.
              </DialogDescription>
            </DialogHeader>
            <div className="overflow-y-auto flex-1 py-2 space-y-4">
              {pendingQROrders.length === 0 ? (
                <div className="text-sm text-gray-500">No pending QR requests.</div>
              ) : (
                pendingQROrders.map((order) => {
                  const rejectState = rejectReasonByOrder[order.id] || { reasonCode: "ITEM_UNAVAILABLE", reasonText: "" };
                  return (
                    <div key={order.id} className="border rounded-lg p-4 space-y-3">
                      <div className="flex items-center justify-between">
                        <div>
                          <p className="font-semibold text-gray-900">Table {order.tableName}</p>
                          <p className="text-xs text-gray-500">{new Date(order.createdAt).toLocaleString()}</p>
                        </div>
                        <Badge variant="outline" className="border-blue-300 text-blue-700">
                          Pending
                        </Badge>
                      </div>

                      <div className="space-y-2">
                        {order.items.map((item, index) => (
                          <div key={`${order.id}-${item.id}-${index}`} className="text-sm border rounded p-2">
                            <div className="flex justify-between">
                              <span className="font-medium">{item.name}</span>
                              <span>x {item.quantity}</span>
                            </div>
                            {!!item.specialInstructions && (
                              <p className="text-xs text-orange-800 mt-1">Note: {item.specialInstructions}</p>
                            )}
                          </div>
                        ))}
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                        <Select
                          value={rejectState.reasonCode}
                          onValueChange={(value: string) =>
                            setRejectReasonByOrder((prev) => ({
                              ...prev,
                              [order.id]: { ...(prev[order.id] || { reasonText: "" }), reasonCode: value },
                            }))
                          }
                        >
                          <SelectTrigger>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {QR_REJECTION_REASONS.map((reason) => (
                              <SelectItem key={reason.value} value={reason.value}>
                                {reason.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>

                        <Input
                          placeholder="Rejection note (optional)"
                          value={rejectState.reasonText}
                          onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                            setRejectReasonByOrder((prev) => ({
                              ...prev,
                              [order.id]: { ...(prev[order.id] || { reasonCode: "ITEM_UNAVAILABLE" }), reasonText: e.target.value },
                            }))
                          }
                          disabled={rejectState.reasonCode !== "OTHER"}
                        />

                        <div className="flex gap-2 justify-end">
                          <Button
                            variant="outline"
                            onClick={() => handleRejectQROrder(order.id)}
                            disabled={qrDecisionLoadingId === order.id}
                            className="text-red-700 border-red-300"
                          >
                            Reject
                          </Button>
                          <Button
                            onClick={() => handleAcceptQROrder(order.id)}
                            disabled={qrDecisionLoadingId === order.id}
                            className="text-white"
                            style={{ backgroundColor: '#6D9773' }}
                          >
                            Accept
                          </Button>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </DialogContent>
        </Dialog>
      )}

      <Dialog open={!waiterMode && showHoldDialog} onOpenChange={setShowHoldDialog}>
        <DialogContent className="max-w-md p-6">
          <DialogHeader>
            <DialogTitle>Order Placed</DialogTitle>
            <DialogDescription>What would you like to do with this order?</DialogDescription>
          </DialogHeader>
          <div className="py-4 space-y-4">
            <p className="text-center">KOT has been sent to kitchen. Would you like to generate the bill now or hold the order?</p>
            <div className="flex gap-2">
              <Button
                onClick={holdOrder}
                variant="outline"
                className="flex-1"
              >
                Hold Order
              </Button>
              <Button
                onClick={generateBillFromHold}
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

      <Dialog open={!waiterMode && showBillDialog} onOpenChange={setShowBillDialog}>
        <DialogContent className="max-w-md max-h-[80vh] overflow-hidden flex flex-col p-6">
          <DialogHeader>
            <DialogTitle>Generate Bill</DialogTitle>
            <DialogDescription>Confirm bill generation for {selectedTableData?.name}</DialogDescription>
          </DialogHeader>
          <div className="py-4 overflow-y-auto flex-1">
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

            {/* Order Items */}
            {getAllCombinedItems().length > 0 && (
              <div className="mb-4">
                <div className="font-semibold mb-2 text-sm">Order Items:</div>
                <div className="space-y-2 max-h-48 overflow-y-auto">
                  {getAllCombinedItems().map((item, idx) => (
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
            )}

            {/* Bill Summary */}
            <div className="border-t pt-3 space-y-2">
              <div className="flex justify-between text-sm">
                <span>Subtotal:</span>
                <span>₹{subtotal.toFixed(2)}</span>
              </div>
              <div className="flex justify-between text-sm">
                <span>GST ({restaurantSettings?.taxRate || 0}%):</span>
                <span>₹{tax.toFixed(2)}</span>
              </div>
              <div className="flex justify-between font-bold text-base pt-2 border-t">
                <span>Total Amount:</span>
                <span style={{ color: '#0C3B2E' }}>₹{total.toFixed(2)}</span>
              </div>
            </div>
          </div>
          <div className="flex gap-2 pt-4 border-t">
            <Button
              onClick={() => {
                printBill();
                generateBill();
              }}
              className="flex-1 text-white font-medium transition-all"
              style={{ backgroundColor: '#6D9773' }}
              onMouseEnter={(e: any) => e.currentTarget.style.backgroundColor = '#5A7F61'}
              onMouseLeave={(e: any) => e.currentTarget.style.backgroundColor = '#6D9773'}
            >
              <Printer className="mr-2" /> Print & Complete
            </Button>
            <Button
              onClick={generateBill}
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

      {/* Shift Table Confirmation Dialog */}
      <Dialog open={showShiftDialog} onOpenChange={setShowShiftDialog}>
        <DialogContent className="max-w-md p-6">
          <DialogHeader>
            <DialogTitle>Confirm Table Shift</DialogTitle>
            <DialogDescription>
              Are you sure you want to shift the order?
            </DialogDescription>
          </DialogHeader>
          <div className="py-4 space-y-4">
            <div className="bg-gray-50 p-4 rounded-lg space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium">From:</span>
                <span className="text-sm font-bold">Table {tables.find((t: Table) => t.id === shiftFromTable)?.name}</span>
              </div>
              <div className="flex items-center justify-center">
                <ArrowRightLeft className="size-5 text-gray-400" />
              </div>
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium">To:</span>
                <span className="text-sm font-bold">Table {tables.find((t: Table) => t.id === shiftToTable)?.name}</span>
              </div>
            </div>
            <p className="text-sm text-gray-600">This will move all items from the source table to the destination table.</p>
          </div>
          <div className="flex gap-3">
            <Button
              variant="outline"
              onClick={handleCancelShift}
              className="flex-1"
            >
              Cancel
            </Button>
            <Button
              onClick={handleConfirmShift}
              className="flex-1 text-white font-medium"
              style={{ backgroundColor: '#6D9773' }}
            >
              Confirm Shift
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
};


