const DEFAULT_LOCAL_BACKEND_URL = "http://127.0.0.1:5000";
const ELECTRON_LOCAL_MODE = Boolean(window.electron?.isLocalMode);
export const IS_LOCAL_MODE = ELECTRON_LOCAL_MODE || import.meta.env.VITE_LOCAL_MODE === "true";

const normalizeBackendBaseUrl = (rawUrl: string | null | undefined): string => {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return "";
  return trimmed.replace(/\/+$/, "").replace(/\/api$/i, "");
};

const getApiBaseUrl = () => {
  const electronBackendUrl = normalizeBackendBaseUrl(window.electron?.getBackendUrl?.());
  if (IS_LOCAL_MODE) {
    const localBackend = electronBackendUrl || DEFAULT_LOCAL_BACKEND_URL;
    return `${localBackend}/api`;
  }

  if (electronBackendUrl) return `${electronBackendUrl}/api`;

  const normalizedEnvApiUrl = normalizeBackendBaseUrl(import.meta.env.VITE_API_URL);
  if (normalizedEnvApiUrl) return `${normalizedEnvApiUrl}/api`;

  if (window.location.protocol === "file:" || !window.location.hostname) {
    return `${DEFAULT_LOCAL_BACKEND_URL}/api`;
  }
  return `http://${window.location.hostname}:5000/api`;
};

export const API_BASE_URL = getApiBaseUrl();
export const BASE_URL = API_BASE_URL.replace("/api", "");
export const DEFAULT_MENU_ITEM_PLACEHOLDER_URL = "/menu-item-placeholder.svg";

export const getImageUrl = (path: string | null | undefined): string | undefined => {
  if (!path) return undefined;
  if (path.startsWith("http")) return path;
  if (path.startsWith("data:")) return path;
  return `${BASE_URL}/${path}`;
};

export const getMenuItemCardBackground = (
  path: string | null | undefined,
  options?: { overlayFrom?: string; overlayTo?: string }
): string => {
  const resolvedPath = getImageUrl(path) || path;
  if (!resolvedPath) return `url(${DEFAULT_MENU_ITEM_PLACEHOLDER_URL})`;
  const overlayFrom = options?.overlayFrom || "rgba(0, 0, 0, 0.4)";
  const overlayTo = options?.overlayTo || "rgba(0, 0, 0, 0.6)";
  return `linear-gradient(${overlayFrom}, ${overlayTo}), url(${resolvedPath})`;
};

const TOKEN_KEY = "pos_auth_token";

export const getAuthToken = (): string | null => localStorage.getItem(TOKEN_KEY);
export const setAuthToken = (token: string): void => localStorage.setItem(TOKEN_KEY, token);
export const removeAuthToken = (): void => localStorage.removeItem(TOKEN_KEY);
export const logout = (): void => removeAuthToken();

const getAuthHeaders = (isJson = true): HeadersInit => {
  const headers: HeadersInit = {};
  if (isJson) headers["Content-Type"] = "application/json";
  const token = getAuthToken();
  if (token) headers["Authorization"] = `Bearer ${token}`;
  return headers;
};

const parseApiResponse = async <T>(response: Response): Promise<T> => {
  const contentType = response.headers.get("content-type") || "";
  const isJson = contentType.toLowerCase().includes("application/json");
  const payload = isJson ? await response.json().catch(() => null) : null;
  const rawText = isJson ? "" : await response.text().catch(() => "");

  if (!response.ok) {
    const message =
      payload && typeof payload === "object" && "error" in payload
        ? String((payload as { error?: string }).error || `Request failed (${response.status})`)
        : rawText || `Request failed (${response.status})`;
    throw new Error(message);
  }

  if (!isJson) {
    throw new Error(`Unexpected non-JSON response (${response.status})`);
  }

  return payload as T;
};

const requestJson = async <T>(path: string, init?: RequestInit): Promise<T> => {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    headers: {
      ...getAuthHeaders(!(init?.body instanceof FormData)),
      ...(init?.headers || {}),
    },
  });
  return parseApiResponse<T>(response);
};

const requestBlob = async (path: string, init?: RequestInit): Promise<Blob> => {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    headers: {
      ...getAuthHeaders(false),
      ...(init?.headers || {}),
    },
  });
  if (!response.ok) {
    throw new Error(`Request failed (${response.status})`);
  }
  return response.blob();
};

export interface User {
  id: string;
  name: string;
  email: string;
  mobile?: string;
  role: "restaurant_owner" | "staff" | "admin";
  restaurantId?: string | null;
  isActive: boolean;
  createdAt: string;
}

export interface Restaurant {
  id: string;
  name: string;
  ownerName: string;
  address?: string;
  phone?: string;
  email?: string;
  currency: string;
  taxRate: number;
}

export interface SubscriptionStatus {
  subscriptionValid: boolean;
  subscriptionStatus?: string;
  subscriptionEndDate?: string;
  daysRemaining?: number;
  isAdmin: boolean;
}

export interface Table {
  id: string;
  name: string;
  serialNumber?: number;
  seats: number;
  category: string;
  status: "available" | "occupied" | "merged";
  mergedWith?: string[];
  isMerged?: boolean;
  qrToken?: string | null;
  qrEnabled?: boolean;
}

export interface OrderItem {
  id: string;
  name: string;
  price: number;
  category: string;
  department: string;
  quantity: number;
  sentToKitchen?: boolean;
  specialInstructions?: string;
  orderSource?: "manual" | "qr_ordering";
  isOffer?: boolean;
  offerItems?: Array<{ name: string; quantity: number; itemType?: string }>;
}

export interface TableOrder {
  tableId: string;
  tableName: string;
  items: OrderItem[];
  startTime: string;
}

export interface Invoice {
  id: string;
  billNumber: string;
  orderType: "dine-in" | "takeaway";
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

export interface MenuItem {
  id: string;
  name: string;
  productCode: string;
  price: number;
  category: string;
  department: string;
  description?: string;
  isSpecial?: boolean;
  imageUrl?: string;
  isAvailable?: boolean;
}

export interface Category {
  id: string;
  name: string;
}

export interface TableCategory {
  id: string;
  name: string;
}

export interface Department {
  id: string;
  name: string;
}

export interface RestaurantSettings {
  id?: string;
  restaurantName: string;
  address?: string;
  phone?: string;
  email?: string;
  gstin?: string;
  currency: string;
  taxRate: number;
  publicOrderingUrl?: string | null;
  restaurantCode?: string | null;
  waiterLoginCode?: string | null;
}

export type QROrderStatus = "pending" | "accepted" | "rejected";

export interface QROrder {
  id: string;
  restaurantId?: string | null;
  tableId: string;
  tableName: string;
  items: OrderItem[];
  status: QROrderStatus;
  rejectionReasonCode?: string | null;
  rejectionReasonText?: string | null;
  createdAt: string;
  reviewedAt?: string | null;
  reviewedByUserId?: string | null;
  orderSource: "qr_ordering";
}

export interface OfferItem {
  id: number;
  offerId: string;
  menuItemId: string | null;
  menuItemName: string;
  originalPrice: number;
  itemType: "buy" | "get" | "combo";
  quantity: number;
  customItemName?: string;
  customItemPrice?: number;
  categoryId?: string;
  requiresSelection?: boolean;
}

export interface Offer {
  id: string;
  name: string;
  offerType: "combo" | "buy_and_get";
  offerPrice: number;
  isActive: boolean;
  description?: string;
  buyQuantity?: number;
  getQuantity?: number;
  items: OfferItem[];
}

export interface OfferCategory {
  id: string;
  name: string;
  description?: string;
  menuItems: MenuItem[];
  itemCount: number;
}

export interface HappyHour {
  id: string;
  name: string;
  startTime: string;
  endTime: string;
  daysOfWeek: string;
  fixedPrice: number;
  isActive: boolean;
  itemIds: string[];
  items?: MenuItem[];
}

export const getCurrentUser = async (): Promise<{ user: User; restaurant?: Restaurant | null }> => {
  return requestJson<{ user: User; restaurant?: Restaurant | null }>("/auth/me");
};

export const checkSubscription = async (): Promise<SubscriptionStatus> => {
  return requestJson<SubscriptionStatus>("/auth/check-subscription");
};

export const getTables = async (): Promise<Table[]> => requestJson<Table[]>("/tables");
export const createTable = async (table: Omit<Table, "id">): Promise<Table> =>
  requestJson<Table>("/tables", { method: "POST", body: JSON.stringify(table) });
export const updateTable = async (tableId: string, table: Partial<Table>): Promise<Table> =>
  requestJson<Table>(`/tables/${tableId}`, { method: "PUT", body: JSON.stringify(table) });
export const deleteTable = async (tableId: string): Promise<void> => {
  await requestJson<{ message: string }>(`/tables/${tableId}`, { method: "DELETE" });
};
export const regenerateTableQR = async (tableId: string): Promise<Table> =>
  requestJson<Table>(`/tables/${tableId}/qr/regenerate`, { method: "POST" });
export const mergeTables = async (tableIds: string[]): Promise<{ message: string; primaryTable: Table }> =>
  requestJson<{ message: string; primaryTable: Table }>("/tables/merge", {
    method: "POST",
    body: JSON.stringify({ tableIds }),
  });
export const unmergeTables = async (tableId: string): Promise<{ message: string }> =>
  requestJson<{ message: string }>(`/tables/unmerge/${tableId}`, { method: "POST" });
export const shiftTable = async (fromTableId: string, toTableId: string): Promise<{ message: string; order: TableOrder }> =>
  requestJson<{ message: string; order: TableOrder }>("/tables/shift", {
    method: "POST",
    body: JSON.stringify({ fromTableId, toTableId }),
  });

export const getTableOrder = async (tableId: string): Promise<TableOrder | null> =>
  requestJson<TableOrder | null>(`/orders/table/${tableId}`);
export const addItemsToTable = async (tableId: string, tableName: string, items: OrderItem[]): Promise<TableOrder> =>
  requestJson<TableOrder>(`/orders/table/${tableId}`, {
    method: "POST",
    body: JSON.stringify({ tableName, items }),
  });
export const markItemsAsSent = async (tableId: string): Promise<TableOrder> =>
  requestJson<TableOrder>(`/orders/table/${tableId}/sent`, { method: "POST" });
export const completeTableOrder = async (tableId: string): Promise<void> => {
  await requestJson<{ message: string }>(`/orders/table/${tableId}/complete`, { method: "POST" });
};

export const getQROrders = async (filters?: { status?: QROrderStatus; tableId?: string; dateFrom?: string; dateTo?: string }): Promise<QROrder[]> => {
  const params = new URLSearchParams();
  if (filters?.status) params.set("status", filters.status);
  if (filters?.tableId) params.set("tableId", filters.tableId);
  if (filters?.dateFrom) params.set("dateFrom", filters.dateFrom);
  if (filters?.dateTo) params.set("dateTo", filters.dateTo);
  const query = params.toString() ? `?${params.toString()}` : "";
  return requestJson<QROrder[]>(`/qr-orders${query}`);
};

export const decideQROrder = async (
  orderId: string,
  payload: { action: "accept" | "reject"; reasonCode?: string; reasonText?: string }
): Promise<QROrder> => {
  return requestJson<QROrder>(`/qr-orders/${orderId}/decision`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
};

export const getInvoices = async (): Promise<Invoice[]> => requestJson<Invoice[]>("/invoices");
export const addInvoice = async (invoice: Omit<Invoice, "id">): Promise<Invoice> =>
  requestJson<Invoice>("/invoices", { method: "POST", body: JSON.stringify(invoice) });

export const getKOTConfig = async (): Promise<KOTConfig> => requestJson<KOTConfig>("/config/kot");
export const updateKOTConfig = async (config: KOTConfig): Promise<KOTConfig> =>
  requestJson<KOTConfig>("/config/kot", { method: "PUT", body: JSON.stringify(config) });
export const getNextKOTNumber = async (): Promise<{ kotNumber: number }> => requestJson<{ kotNumber: number }>("/kot/next-number");

export const getBillConfig = async (): Promise<BillConfig> => requestJson<BillConfig>("/config/bill");
export const updateBillConfig = async (config: BillConfig): Promise<BillConfig> =>
  requestJson<BillConfig>("/config/bill", { method: "PUT", body: JSON.stringify(config) });
export const uploadLogo = async (imageData: string): Promise<{ message: string; logoPath: string }> =>
  requestJson<{ message: string; logoPath: string }>("/config/bill/logo", {
    method: "POST",
    body: JSON.stringify({ imageData }),
  });
export const getLogo = async (): Promise<{ logoPath: string; logoData: string }> =>
  requestJson<{ logoPath: string; logoData: string }>("/config/bill/logo");

export const getMenuItems = async (): Promise<MenuItem[]> => requestJson<MenuItem[]>("/menu-items");
export const createMenuItem = async (item: Omit<MenuItem, "id">): Promise<MenuItem> =>
  requestJson<MenuItem>("/menu-items", { method: "POST", body: JSON.stringify(item) });
export const updateMenuItem = async (itemId: string, item: Partial<MenuItem>): Promise<MenuItem> =>
  requestJson<MenuItem>(`/menu-items/${itemId}`, { method: "PUT", body: JSON.stringify(item) });
export const deleteMenuItem = async (itemId: string): Promise<void> => {
  await requestJson<{ message: string }>(`/menu-items/${itemId}`, { method: "DELETE" });
};
export const updateMenuItemAvailability = async (itemId: string, isAvailable: boolean): Promise<MenuItem> =>
  requestJson<MenuItem>(`/menu-items/${itemId}/availability`, {
    method: "PATCH",
    body: JSON.stringify({ isAvailable }),
  });
export const toggleMenuItemSpecial = async (itemId: string): Promise<MenuItem> =>
  requestJson<MenuItem>(`/menu-items/${itemId}/toggle-special`, { method: "PATCH" });
export const uploadMenuItemImage = async (imageData: string): Promise<{ imagePath: string }> =>
  requestJson<{ imagePath: string }>("/menu-items/upload-image", {
    method: "POST",
    body: JSON.stringify({ imageData }),
  });
export const getMenuItemImage = async (imagePath: string): Promise<{ imageData: string }> =>
  requestJson<{ imageData: string }>(`/menu-items/image/${encodeURIComponent(imagePath)}`);

export const getCategories = async (): Promise<Category[]> => requestJson<Category[]>("/categories");
export const createCategory = async (category: Omit<Category, "id">): Promise<Category> =>
  requestJson<Category>("/categories", { method: "POST", body: JSON.stringify(category) });
export const deleteCategory = async (categoryId: string): Promise<void> => {
  await requestJson<{ message: string }>(`/categories/${categoryId}`, { method: "DELETE" });
};

export const getTableCategories = async (): Promise<TableCategory[]> => requestJson<TableCategory[]>("/table-categories");
export const createTableCategory = async (category: Omit<TableCategory, "id">): Promise<TableCategory> =>
  requestJson<TableCategory>("/table-categories", { method: "POST", body: JSON.stringify(category) });
export const deleteTableCategory = async (categoryId: string): Promise<void> => {
  await requestJson<{ message: string }>(`/table-categories/${categoryId}`, { method: "DELETE" });
};

export const getDepartments = async (): Promise<Department[]> => requestJson<Department[]>("/departments");
export const createDepartment = async (department: Omit<Department, "id">): Promise<Department> =>
  requestJson<Department>("/departments", { method: "POST", body: JSON.stringify(department) });
export const deleteDepartment = async (departmentId: string): Promise<void> => {
  await requestJson<{ message: string }>(`/departments/${departmentId}`, { method: "DELETE" });
};

export const getRestaurantSettings = async (): Promise<RestaurantSettings> =>
  requestJson<RestaurantSettings>("/restaurant-settings");
export const updateRestaurantSettings = async (settings: Partial<RestaurantSettings>): Promise<RestaurantSettings> =>
  requestJson<RestaurantSettings>("/restaurant-settings", { method: "PUT", body: JSON.stringify(settings) });

export const downloadMenuTemplate = async (): Promise<Blob> => requestBlob("/menu/export-template");
export const exportMenuData = async (): Promise<Blob> => requestBlob("/menu/export");
export const importMenuData = async (file: File): Promise<{ success: boolean; message?: string; error?: string; stats: any }> => {
  const formData = new FormData();
  formData.append("file", file);
  return requestJson<{ success: boolean; message?: string; error?: string; stats: any }>("/menu/import", {
    method: "POST",
    body: formData,
    headers: getAuthHeaders(false),
  });
};

export const getOffers = async (): Promise<Offer[]> => requestJson<Offer[]>("/offers");
export const getOfferCategories = async (): Promise<OfferCategory[]> => requestJson<OfferCategory[]>("/offer-categories");
export const getActiveHappyHours = async (): Promise<HappyHour[]> => requestJson<HappyHour[]>("/happy-hours/active");
export const getServerTime = async (): Promise<{ serverTime: string; time24h: string; time12h: string; dayName: string; ourDayFormat: number }> =>
  requestJson<{ serverTime: string; time24h: string; time12h: string; dayName: string; ourDayFormat: number }>("/server-time");
