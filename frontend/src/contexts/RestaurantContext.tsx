import * as React from "react";
import * as api from "../services/api";

// Define interfaces directly to avoid conflicts
interface Table {
  id: string;
  name: string;
  serialNumber?: number;
  status: 'available' | 'occupied' | 'merged';
  seats: number;
  category: string;
}

interface OrderItem {
  id: string;
  name: string;
  price: number;
  category: string;
  department: string;
  quantity: number;
  sentToKitchen?: boolean;
}

interface TableOrder {
  tableId: string;
  tableName: string;
  items: OrderItem[];
  startTime: string;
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
  timestamp: string;
}

export interface KOTConfig {
  printByDepartment: boolean;
  numberOfCopies: number;
  selectedPrinter?: string | null;
  paperSize?: string | null;
  formatType?: string | null;
}

export interface BillConfig {
  autoPrintDineIn: boolean;
  autoPrintTakeaway: boolean;
  selectedPrinter?: string | null;
  paperSize?: string | null;
  formatType?: string | null;
  logoPath?: string | null;
  displayLogoInHeader?: boolean;
}

interface RestaurantContextType {
  tables: Table[];
  setTables: (tables: Table[]) => void;
  tableOrders: Map<string, TableOrder>;
  addItemsToTable: (tableId: string, tableName: string, items: OrderItem[]) => Promise<void>;
  getTableOrder: (tableId: string) => TableOrder | undefined;
  completeTableOrder: (tableId: string) => Promise<void>;
  markItemsAsSent: (tableId: string) => Promise<void>;
  shiftTableOrder: (fromTableId: string, toTableId: string) => Promise<void>;
  invoices: Invoice[];
  addInvoice: (invoice: Invoice) => Promise<void>;
  kotConfig: KOTConfig;
  updateKotConfig: (config: KOTConfig) => Promise<void>;
  billConfig: BillConfig;
  updateBillConfig: (config: BillConfig) => Promise<void>;
}

const RestaurantContext = React.createContext<RestaurantContextType | undefined>(undefined);

function tablesSignature(tables: Table[]): string {
  const sorted = [...tables].sort((a, b) => a.id.localeCompare(b.id));
  return JSON.stringify(sorted);
}

function tableOrdersSignature(orders: Map<string, TableOrder>): string {
  const sortedEntries = [...orders.entries()].sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify(sortedEntries);
}

function invoicesSignature(items: Invoice[]): string {
  const sorted = [...items].sort((a, b) => {
    if (a.timestamp === b.timestamp) {
      return a.id.localeCompare(b.id);
    }
    return b.timestamp.localeCompare(a.timestamp);
  });
  return JSON.stringify(sorted);
}

export function RestaurantProvider({ children }: { children: React.ReactNode }) {
  const [tables, setTables] = React.useState<Table[]>([]);
  const [tableOrders, setTableOrders] = React.useState<Map<string, TableOrder>>(new Map());
  const [invoices, setInvoices] = React.useState<Invoice[]>([]);
  const [kotConfig, setKotConfig] = React.useState<KOTConfig>({
    printByDepartment: false,
    numberOfCopies: 1,
    selectedPrinter: null,
    paperSize: null,
    formatType: null,
  });
  const [billConfig, setBillConfig] = React.useState<BillConfig>({
    autoPrintDineIn: false,
    autoPrintTakeaway: false,
    selectedPrinter: null,
    paperSize: null,
    formatType: null,
    logoPath: null,
    displayLogoInHeader: true,
  });
  const refreshInFlightRef = React.useRef(false);

  const loadCoreData = React.useCallback(async () => {
    const tablesData = await api.getTables();

    const occupiedTables = tablesData.filter((table) => table.status === 'occupied');
    const orderResults = await Promise.all(
      occupiedTables.map(async (table) => {
        try {
          const order = await api.getTableOrder(table.id);
          return [table.id, order] as const;
        } catch (err) {
          console.error(`Failed to load order for table ${table.id}:`, err);
          return [table.id, null] as const;
        }
      })
    );

    const ordersMap = new Map<string, TableOrder>();
    orderResults.forEach(([tableId, order]) => {
      if (order && order.items) {
        ordersMap.set(tableId, order);
      }
    });

    setTables((prev) => (tablesSignature(prev) === tablesSignature(tablesData) ? prev : tablesData));
    setTableOrders((prev) =>
      tableOrdersSignature(prev) === tableOrdersSignature(ordersMap) ? prev : ordersMap
    );

    const invoicesData = await api.getInvoices();
    setInvoices((prev) => (invoicesSignature(prev) === invoicesSignature(invoicesData) ? prev : invoicesData));
  }, []);

  const refreshCoreData = React.useCallback(async () => {
    if (refreshInFlightRef.current) {
      return;
    }
    refreshInFlightRef.current = true;
    try {
      await loadCoreData();
    } catch (error) {
      console.error("Error loading core restaurant data:", error);
    } finally {
      refreshInFlightRef.current = false;
    }
  }, [loadCoreData]);

  // Load data initially
  React.useEffect(() => {
    void refreshCoreData();
  }, [refreshCoreData]);

  // Load configs
  React.useEffect(() => {
    const loadConfigs = async () => {
      try {
        const [kotConfigData, billConfigData] = await Promise.all([
          api.getKOTConfig(),
          api.getBillConfig(),
        ]);
        setKotConfig(kotConfigData);
        setBillConfig(billConfigData);
      } catch (error) {
        console.error("Error loading POS configuration:", error);
      }
    };

    void loadConfigs();
  }, []);

  // Auto refresh when app returns to foreground and on interval
  React.useEffect(() => {
    const refreshNow = () => {
      void refreshCoreData();
    };

    const interval = window.setInterval(refreshNow, 10000);
    window.addEventListener("focus", refreshNow);
    window.addEventListener("pageshow", refreshNow);

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        refreshNow();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", refreshNow);
      window.removeEventListener("pageshow", refreshNow);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [refreshCoreData]);

  const addItemsToTable = async (tableId: string, tableName: string, newItems: OrderItem[]) => {
    try {
      const updatedOrder = await api.addItemsToTable(tableId, tableName, newItems);
      
      setTableOrders(prev => {
        const newMap = new Map(prev);
        newMap.set(tableId, updatedOrder);
        return newMap;
      });

      // Update table status
      setTables(prev =>
        prev.map(table =>
          table.id === tableId ? { ...table, status: "occupied" } : table
        )
      );
    } catch (error) {
      console.error("Error adding items to table:", error);
    }
  };

  const markItemsAsSent = async (tableId: string) => {
    try {
      const updatedOrder = await api.markItemsAsSent(tableId);
      
      setTableOrders(prev => {
        const newMap = new Map(prev);
        const order = newMap.get(tableId);
        if (order) {
          newMap.set(tableId, updatedOrder);
        }
        return newMap;
      });
    } catch (error) {
      console.error("Error marking items as sent:", error);
    }
  };

  const getTableOrder = React.useCallback((tableId: string): TableOrder | undefined => {
    return tableOrders.get(tableId);
  }, [tableOrders]);

  const completeTableOrder = async (tableId: string) => {
    try {
      await api.completeTableOrder(tableId);
      
      setTableOrders(prev => {
        const newMap = new Map(prev);
        newMap.delete(tableId);
        return newMap;
      });

      // Update table status
      setTables(prev =>
        prev.map(table =>
          table.id === tableId ? { ...table, status: "available" } : table
        )
      );
    } catch (error) {
      console.error("Error completing table order:", error);
    }
  };

  const shiftTableOrder = async (fromTableId: string, toTableId: string) => {
    try {
      const response = await api.shiftTable(fromTableId, toTableId);
      
      // Update tableOrders map: remove from source, add to destination
      setTableOrders(prev => {
        const newMap = new Map(prev);
        const order = newMap.get(fromTableId);
        if (order) {
          // Move order to new table
          newMap.delete(fromTableId);
          newMap.set(toTableId, response.order);
        }
        return newMap;
      });

      // Update table statuses
      setTables(prev =>
        prev.map(table => {
          if (table.id === fromTableId) {
            return { ...table, status: "available" };
          } else if (table.id === toTableId) {
            return { ...table, status: "occupied" };
          }
          return table;
        })
      );
    } catch (error) {
      console.error("Error shifting table order:", error);
      throw error;
    }
  };

  const addInvoice = async (invoice: Invoice) => {
    try {
      const newInvoice = await api.addInvoice(invoice);
      
      setInvoices(prev => [newInvoice, ...prev]);
    } catch (error) {
      console.error("Error adding invoice:", error);
    }
  };

  const updateKotConfig = async (config: KOTConfig) => {
    try {
      const updatedConfig = await api.updateKOTConfig(config);
      // Update local state
      setKotConfig(updatedConfig);
    } catch (error) {
      console.error("Error updating KOT config:", error);
    }
  };

  const updateBillConfig = async (config: BillConfig) => {
    try {
      const updatedConfig = await api.updateBillConfig(config);
      // Update local state
      setBillConfig(updatedConfig);
    } catch (error) {
      console.error("Error updating bill config:", error);
    }
  };

  return (
    <RestaurantContext.Provider
      value={{
        tables,
        setTables,
        tableOrders,
        addItemsToTable,
        getTableOrder,
        completeTableOrder,
        markItemsAsSent,
        shiftTableOrder,
        invoices,
        addInvoice,
        kotConfig,
        updateKotConfig,
        billConfig,
        updateBillConfig,
      }}
    >
      {children}
    </RestaurantContext.Provider>
  );
}

export function useRestaurant() {
  const context = React.useContext(RestaurantContext);
  if (context === undefined) {
    throw new Error("useRestaurant must be used within a RestaurantProvider");
  }
  return context;
}
