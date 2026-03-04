export interface MenuItem {
  id: string;
  name: string;
  description: string;
  price: number;
  category: string;
  department: string;
  productCode: string;
  isSpecial?: boolean;
  imageUrl?: string;
  isAvailable?: boolean;
}

export interface Table {
  id: string;
  name: string;
  serialNumber?: number;
  status: 'available' | 'occupied' | 'merged';
  seats: number;
  category: string;
  mergedWith?: string[];
  isMerged?: boolean;
  qrToken?: string | null;
  qrEnabled?: boolean;
}

export interface OrderItem extends MenuItem {
  quantity: number;
  sentToKitchen: boolean;
  specialInstructions?: string;
  orderSource?: 'manual' | 'qr_ordering';
}

export type QROrderStatus = 'pending' | 'accepted' | 'rejected';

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
  orderSource: 'qr_ordering';
}

export type OrderType = 'dine-in' | 'takeaway';

export interface TableOrder {
  tableId: string;
  tableName: string;
  items: OrderItem[];
  startTime: Date;
}

export interface Invoice {
  id: string;
  billNumber: string;
  orderType: OrderType;
  tableName?: string;
  items: OrderItem[];
  subtotal: number;
  tax: number;
  total: number;
  timestamp: Date;
}

export interface OfferItem {
  id: number;
  offerId: string;
  menuItemId: string | null;
  menuItemName: string;
  originalPrice: number;
  itemType: 'buy' | 'get' | 'combo';
  quantity: number;
  restaurantId?: string;
  isCustomItem?: boolean;
  customItemName?: string;
  customItemPrice?: number;
  // Choice-based offer fields
  categoryId?: string;
  requiresSelection?: boolean;
  // Runtime selection (when customer chooses)
  selectedItemId?: string;
  selectedItemName?: string;
  selectedItemPrice?: number;
}

export interface Offer {
  id: string;
  name: string;
  offerType: 'combo' | 'buy_and_get';
  offerPrice: number;
  isActive: boolean;
  description?: string;
  restaurantId?: string;
  createdAt: string;
  buyQuantity?: number;
  getQuantity?: number;
  items: OfferItem[];
}

export interface OfferCategory {
  id: string;
  name: string;
  description?: string;
  restaurantId?: string;
  createdAt: string;
  menuItems: MenuItem[];
  itemCount: number;
}

export interface HappyHour {
  id: string;
  name: string;
  startTime: string;  // "HH:MM" format
  endTime: string;    // "HH:MM" format
  daysOfWeek: string; // "0,1,2,3,4,5,6" (0=Sunday)
  fixedPrice: number;
  isActive: boolean;
  restaurantId?: string;
  createdAt: string;
  itemIds: string[];
  items?: MenuItem[];
}
