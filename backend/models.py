from flask_sqlalchemy import SQLAlchemy
from datetime import datetime
from werkzeug.security import generate_password_hash, check_password_hash
import json

# Initialize SQLAlchemy
db = SQLAlchemy()

class Restaurant(db.Model):
    __tablename__ = 'restaurants'
    
    id = db.Column(db.String, primary_key=True)
    name = db.Column(db.String, nullable=False)
    owner_name = db.Column(db.String, nullable=False)
    address = db.Column(db.String, nullable=True)
    phone = db.Column(db.String, nullable=True)
    email = db.Column(db.String, nullable=True)
    currency = db.Column(db.String, nullable=False, default='INR')
    tax_rate = db.Column(db.Float, nullable=False, default=0.0)
    is_active = db.Column(db.Boolean, nullable=False, default=True)
    created_at = db.Column(db.DateTime, nullable=False, default=datetime.utcnow)
    
    # Subscription fields
    subscription_plan = db.Column(db.Integer, nullable=False, default=1)  # Number of units (days or months)
    subscription_plan_type = db.Column(db.String, nullable=False, default='month')  # 'day' or 'month'
    subscription_start_date = db.Column(db.DateTime, nullable=True)
    subscription_end_date = db.Column(db.DateTime, nullable=True)
    subscription_status = db.Column(db.String, nullable=False, default='active')  # 'active', 'expired', 'hold'
    waiter_login_code = db.Column(db.String(16), nullable=True, unique=True)  # Unique restaurant code used by waiter app login
    
    def to_dict(self, include_waiter_login_code=False):
        result = {
            'id': self.id,
            'name': self.name,
            'ownerName': self.owner_name,
            'address': self.address,
            'phone': self.phone,
            'email': self.email,
            'currency': self.currency,
            'taxRate': self.tax_rate,
            'isActive': self.is_active,
            'createdAt': self.created_at.isoformat()
        }
        
        # Add subscription fields if they exist (backward compatibility)
        try:
            result['subscriptionPlan'] = self.subscription_plan
            result['subscriptionPlanType'] = self.subscription_plan_type
            result['subscriptionStartDate'] = self.subscription_start_date.isoformat() if self.subscription_start_date else None
            result['subscriptionEndDate'] = self.subscription_end_date.isoformat() if self.subscription_end_date else None
            result['subscriptionStatus'] = self.subscription_status
        except AttributeError:
            # Subscription fields don't exist yet - migration hasn't run
            result['subscriptionPlan'] = 1
            result['subscriptionPlanType'] = 'month'
            result['subscriptionStartDate'] = None
            result['subscriptionEndDate'] = None
            result['subscriptionStatus'] = 'active'

        if include_waiter_login_code:
            # Keep legacy waiterLoginCode for backward compatibility while exposing restaurantCode.
            result['restaurantCode'] = self.waiter_login_code
            result['waiterLoginCode'] = self.waiter_login_code
        
        return result

class User(db.Model):
    __tablename__ = 'users'
    __table_args__ = (
        db.UniqueConstraint('restaurant_id', 'waiter_code', name='uq_users_restaurant_waiter_code'),
    )
    
    id = db.Column(db.String, primary_key=True)
    name = db.Column(db.String, nullable=False)
    email = db.Column(db.String, nullable=False, unique=True)
    mobile = db.Column(db.String, nullable=True)
    password_hash = db.Column(db.String, nullable=False)
    role = db.Column(db.String, nullable=False)  # 'admin', 'restaurant_owner', 'staff', 'waiter'
    restaurant_id = db.Column(db.String, db.ForeignKey('restaurants.id', ondelete='SET NULL'), nullable=True)  # NULL for admin, SET NULL when restaurant deleted
    waiter_code = db.Column(db.String(16), nullable=True)
    waiter_pin_hash = db.Column(db.String, nullable=True)
    is_active = db.Column(db.Boolean, nullable=False, default=True)
    created_at = db.Column(db.DateTime, nullable=False, default=datetime.utcnow)
    last_login = db.Column(db.DateTime, nullable=True)
    
    def set_password(self, password):
        self.password_hash = generate_password_hash(password)
    
    def check_password(self, password):
        return check_password_hash(self.password_hash, password)

    def set_waiter_pin(self, pin):
        self.waiter_pin_hash = generate_password_hash(pin)

    def check_waiter_pin(self, pin):
        if not self.waiter_pin_hash:
            return False
        return check_password_hash(self.waiter_pin_hash, pin)
    
    def to_dict(self, include_sensitive=False):
        data = {
            'id': self.id,
            'name': self.name,
            'email': self.email,
            'mobile': self.mobile,
            'role': self.role,
            'restaurantId': self.restaurant_id,
            'isActive': self.is_active,
            'createdAt': self.created_at.isoformat(),
            'lastLogin': self.last_login.isoformat() if self.last_login else None,
            'waiterCode': self.waiter_code,
            'waiterPinConfigured': bool(self.waiter_pin_hash),
        }
        return data

class RestaurantEmailOTP(db.Model):
    __tablename__ = 'restaurant_email_otps'

    id = db.Column(db.Integer, primary_key=True)
    email = db.Column(db.String, nullable=False, index=True)
    otp_hash = db.Column(db.String, nullable=False)
    expires_at = db.Column(db.DateTime, nullable=False)
    created_at = db.Column(db.DateTime, nullable=False, default=datetime.utcnow, index=True)
    verified_at = db.Column(db.DateTime, nullable=True)
    consumed_at = db.Column(db.DateTime, nullable=True)
    attempt_count = db.Column(db.Integer, nullable=False, default=0)
    requested_by_user_id = db.Column(db.String, db.ForeignKey('users.id'), nullable=True)

class Table(db.Model):
    __tablename__ = 'tables'
    
    id = db.Column(db.String, primary_key=True)
    name = db.Column(db.String, nullable=False)
    serial_number = db.Column(db.Integer, nullable=True)  # Sequential serial number (01, 02, 03...)
    seats = db.Column(db.Integer, nullable=False)
    category = db.Column(db.String, nullable=False)
    status = db.Column(db.String, nullable=False, default='available')
    restaurant_id = db.Column(db.String, db.ForeignKey('restaurants.id'), nullable=True)  # For multi-tenant
    merged_with = db.Column(db.Text, nullable=True)  # JSON string of merged table IDs
    is_merged = db.Column(db.Boolean, nullable=False, default=False)  # True if part of a merged group
    qr_token = db.Column(db.String, nullable=True, unique=True)  # Public QR token for table ordering
    qr_enabled = db.Column(db.Boolean, nullable=False, default=True)  # Allows table to receive QR orders
    
    def to_dict(self):
        merged_tables = json.loads(self.merged_with) if self.merged_with else []
        return {
            'id': self.id,
            'name': self.name,
            'serialNumber': self.serial_number,
            'seats': self.seats,
            'category': self.category,
            'status': self.status,
            'restaurantId': self.restaurant_id,
            'mergedWith': merged_tables,
            'isMerged': self.is_merged,
            'qrToken': self.qr_token,
            'qrEnabled': self.qr_enabled
        }

class TableOrder(db.Model):
    __tablename__ = 'table_orders'
    
    id = db.Column(db.Integer, primary_key=True)
    table_id = db.Column(db.String, db.ForeignKey('tables.id'), nullable=False)
    table_name = db.Column(db.String, nullable=False)
    items = db.Column(db.Text, nullable=True)  # JSON string
    start_time = db.Column(db.DateTime, nullable=False, default=datetime.utcnow)
    restaurant_id = db.Column(db.String, db.ForeignKey('restaurants.id'), nullable=True)  # For multi-tenant
    
    def to_dict(self):
        return {
            'id': self.id,
            'tableId': self.table_id,
            'tableName': self.table_name,
            'items': json.loads(self.items) if self.items else [],
            'startTime': self.start_time.isoformat(),
            'restaurantId': self.restaurant_id
        }

class Invoice(db.Model):
    __tablename__ = 'invoices'
    
    id = db.Column(db.String, primary_key=True)
    bill_number = db.Column(db.String, nullable=False)
    order_type = db.Column(db.String, nullable=False)  # 'dine-in' or 'takeaway'
    table_name = db.Column(db.String, nullable=True)
    items = db.Column(db.Text, nullable=False)  # JSON string
    subtotal = db.Column(db.Float, nullable=False)
    tax = db.Column(db.Float, nullable=False)
    total = db.Column(db.Float, nullable=False)
    timestamp = db.Column(db.DateTime, nullable=False, default=datetime.utcnow)
    restaurant_id = db.Column(db.String, db.ForeignKey('restaurants.id'), nullable=True)  # For multi-tenant
    
    def to_dict(self):
        return {
            'id': self.id,
            'billNumber': self.bill_number,
            'orderType': self.order_type,
            'tableName': self.table_name,
            'items': json.loads(self.items),
            'subtotal': self.subtotal,
            'tax': self.tax,
            'total': self.total,
            'timestamp': self.timestamp.isoformat() + 'Z',
            'restaurantId': self.restaurant_id
        }

class KOTConfig(db.Model):
    __tablename__ = 'kot_config'
    
    id = db.Column(db.Integer, primary_key=True)
    print_by_department = db.Column(db.Boolean, nullable=False, default=False)
    number_of_copies = db.Column(db.Integer, nullable=False, default=1)
    selected_printer = db.Column(db.String, nullable=True)  # Selected printer for KOT
    paper_size = db.Column(db.String, nullable=True)  # Thermal printer paper size
    format_type = db.Column(db.String, nullable=True)  # KOT format based on paper size
    restaurant_id = db.Column(db.String, db.ForeignKey('restaurants.id'), nullable=True)  # For multi-tenant
    
    def to_dict(self):
        return {
            'printByDepartment': self.print_by_department,
            'numberOfCopies': self.number_of_copies,
            'selectedPrinter': self.selected_printer,
            'paperSize': self.paper_size,
            'formatType': self.format_type,
            'restaurantId': self.restaurant_id
        }

class BillConfig(db.Model):
    __tablename__ = 'bill_config'
    
    id = db.Column(db.Integer, primary_key=True)
    auto_print_dine_in = db.Column(db.Boolean, nullable=False, default=False)
    auto_print_takeaway = db.Column(db.Boolean, nullable=False, default=False)
    selected_printer = db.Column(db.String, nullable=True)  # Selected printer for Bills
    paper_size = db.Column(db.String, nullable=True)  # Thermal printer paper size
    format_type = db.Column(db.String, nullable=True)  # Bill format based on paper size
    restaurant_id = db.Column(db.String, db.ForeignKey('restaurants.id'), nullable=True)  # For multi-tenant
    logo_path = db.Column(db.String, nullable=True)  # Path to uploaded logo file
    display_logo_in_header = db.Column(db.Boolean, nullable=False, default=True)  # Toggle for logo in header
    
    def to_dict(self):
        return {
            'autoPrintDineIn': self.auto_print_dine_in,
            'autoPrintTakeaway': self.auto_print_takeaway,
            'selectedPrinter': self.selected_printer,
            'paperSize': self.paper_size,
            'formatType': self.format_type,
            'restaurantId': self.restaurant_id,
            'logoPath': self.logo_path,
            'displayLogoInHeader': self.display_logo_in_header
        }

class MenuItem(db.Model):
    __tablename__ = 'menu_items'
    
    id = db.Column(db.String, primary_key=True)
    name = db.Column(db.String, nullable=False)
    product_code = db.Column(db.String, nullable=False)
    price = db.Column(db.Float, nullable=False)
    category = db.Column(db.String, nullable=False)
    department = db.Column(db.String, nullable=False)
    description = db.Column(db.Text, nullable=True)
    restaurant_id = db.Column(db.String, db.ForeignKey('restaurants.id'), nullable=True)  # For multi-tenant
    is_special = db.Column(db.Boolean, nullable=False, default=False)  # Today's Specials feature
    image_url = db.Column(db.String, nullable=True)  # Image URL for menu item
    is_available = db.Column(db.Boolean, nullable=False, default=True)  # Availability in ordering interfaces
    
    def to_dict(self):
        return {
            'id': self.id,
            'name': self.name,
            'productCode': self.product_code,
            'price': self.price,
            'category': self.category,
            'department': self.department,
            'description': self.description,
            'restaurantId': self.restaurant_id,
            'isSpecial': self.is_special,
            'imageUrl': self.image_url,
            'isAvailable': self.is_available
        }

class TableCategory(db.Model):
    __tablename__ = 'table_categories'
    
    id = db.Column(db.String, primary_key=True)
    name = db.Column(db.String, nullable=False)
    restaurant_id = db.Column(db.String, db.ForeignKey('restaurants.id'), nullable=True)  # For multi-tenant
    
    def to_dict(self):
        return {
            'id': self.id,
            'name': self.name,
            'restaurantId': self.restaurant_id
        }

class Category(db.Model):
    __tablename__ = 'categories'
    
    id = db.Column(db.String, primary_key=True)
    name = db.Column(db.String, nullable=False)
    restaurant_id = db.Column(db.String, db.ForeignKey('restaurants.id'), nullable=True)  # For multi-tenant
    
    def to_dict(self):
        return {
            'id': self.id,
            'name': self.name,
            'restaurantId': self.restaurant_id
        }

class Department(db.Model):
    __tablename__ = 'departments'
    
    id = db.Column(db.String, primary_key=True)
    name = db.Column(db.String, nullable=False)
    restaurant_id = db.Column(db.String, db.ForeignKey('restaurants.id'), nullable=True)  # For multi-tenant
    
    def to_dict(self):
        return {
            'id': self.id,
            'name': self.name,
            'restaurantId': self.restaurant_id
        }

class RestaurantSettings(db.Model):
    __tablename__ = 'restaurant_settings'
    
    id = db.Column(db.Integer, primary_key=True)
    restaurant_name = db.Column(db.String, nullable=False)
    address = db.Column(db.String, nullable=True)
    phone = db.Column(db.String, nullable=True)
    email = db.Column(db.String, nullable=True)
    gstin = db.Column(db.String, nullable=True)  # GST Identification Number
    currency = db.Column(db.String, nullable=False, default='INR')
    tax_rate = db.Column(db.Float, nullable=False, default=0.0)
    public_ordering_url = db.Column(db.String, nullable=True)  # Public URL base used to generate table QR links
    restaurant_id = db.Column(db.String, db.ForeignKey('restaurants.id'), nullable=True, unique=True)  # For multi-tenant, one settings per restaurant
    
    def to_dict(self):
        return {
            'id': self.id,
            'restaurantName': self.restaurant_name,
            'address': self.address,
            'phone': self.phone,
            'email': self.email,
            'gstin': self.gstin,
            'currency': self.currency,
            'taxRate': self.tax_rate,
            'publicOrderingUrl': self.public_ordering_url,
            'restaurantId': self.restaurant_id
        }

class QROrder(db.Model):
    __tablename__ = 'qr_orders'

    id = db.Column(db.String, primary_key=True)
    restaurant_id = db.Column(db.String, db.ForeignKey('restaurants.id'), nullable=True, index=True)
    table_id = db.Column(db.String, db.ForeignKey('tables.id'), nullable=False, index=True)
    table_name = db.Column(db.String, nullable=False)
    items = db.Column(db.Text, nullable=False)  # JSON string
    status = db.Column(db.String, nullable=False, default='pending', index=True)  # pending, accepted, rejected
    rejection_reason_code = db.Column(db.String, nullable=True)
    rejection_reason_text = db.Column(db.Text, nullable=True)
    created_at = db.Column(db.DateTime, nullable=False, default=datetime.utcnow, index=True)
    reviewed_at = db.Column(db.DateTime, nullable=True)
    reviewed_by_user_id = db.Column(db.String, db.ForeignKey('users.id'), nullable=True)
    order_source = db.Column(db.String, nullable=False, default='qr_ordering')

    def to_dict(self):
        return {
            'id': self.id,
            'restaurantId': self.restaurant_id,
            'tableId': self.table_id,
            'tableName': self.table_name,
            'items': json.loads(self.items) if self.items else [],
            'status': self.status,
            'rejectionReasonCode': self.rejection_reason_code,
            'rejectionReasonText': self.rejection_reason_text,
            'createdAt': self.created_at.isoformat(),
            'reviewedAt': self.reviewed_at.isoformat() if self.reviewed_at else None,
            'reviewedByUserId': self.reviewed_by_user_id,
            'orderSource': self.order_source
        }

class KOTCounter(db.Model):
    __tablename__ = 'kot_counter'
    
    id = db.Column(db.Integer, primary_key=True)
    current_number = db.Column(db.Integer, nullable=False, default=0)
    last_reset_date = db.Column(db.Date, nullable=False, default=datetime.utcnow().date)
    restaurant_id = db.Column(db.String, db.ForeignKey('restaurants.id'), nullable=True, unique=True)  # For multi-tenant, one counter per restaurant
    
    def to_dict(self):
        return {
            'id': self.id,
            'currentNumber': self.current_number,
            'lastResetDate': self.last_reset_date.isoformat(),
            'restaurantId': self.restaurant_id
        }

class Offer(db.Model):
    __tablename__ = 'offers'
    
    id = db.Column(db.String, primary_key=True)
    name = db.Column(db.String, nullable=False)
    offer_type = db.Column(db.String, nullable=False)  # 'combo' or 'buy_and_get'
    offer_price = db.Column(db.Float, nullable=False)
    is_active = db.Column(db.Boolean, nullable=False, default=True)
    description = db.Column(db.Text, nullable=True)
    restaurant_id = db.Column(db.String, db.ForeignKey('restaurants.id'), nullable=True)
    created_at = db.Column(db.DateTime, nullable=False, default=datetime.utcnow)
    
    # For "Buy and Get" offers
    buy_quantity = db.Column(db.Integer, nullable=True)
    get_quantity = db.Column(db.Integer, nullable=True)
    
    def to_dict(self):
        # Get associated items
        items = OfferItem.query.filter_by(offer_id=self.id).all()
        
        return {
            'id': self.id,
            'name': self.name,
            'offerType': self.offer_type,
            'offerPrice': self.offer_price,
            'isActive': self.is_active,
            'description': self.description,
            'restaurantId': self.restaurant_id,
            'createdAt': self.created_at.isoformat(),
            'buyQuantity': self.buy_quantity,
            'getQuantity': self.get_quantity,
            'items': [item.to_dict() for item in items]
        }

class OfferItem(db.Model):
    __tablename__ = 'offer_items'
    
    id = db.Column(db.Integer, primary_key=True)
    offer_id = db.Column(db.String, db.ForeignKey('offers.id', ondelete='CASCADE'), nullable=False)
    menu_item_id = db.Column(db.String, db.ForeignKey('menu_items.id'), nullable=True)  # Nullable to support custom items
    item_type = db.Column(db.String, nullable=False)  # 'buy', 'get', or 'combo'
    quantity = db.Column(db.Integer, nullable=False, default=1)
    restaurant_id = db.Column(db.String, db.ForeignKey('restaurants.id'), nullable=True)
    
    # Fields for custom items (not in menu)
    custom_item_name = db.Column(db.String, nullable=True)  # Name if custom item
    custom_item_price = db.Column(db.Float, nullable=True)  # Price if custom item
    
    # Choice-based offer fields (added via migration)
    category_id = db.Column(db.String, nullable=True)
    requires_selection = db.Column(db.Boolean, nullable=False, default=False)
    
    def __init__(self, **kwargs):
        super(OfferItem, self).__init__(**kwargs)
        # Dynamically set attributes for new fields if they're passed
        for key, value in kwargs.items():
            if key in ('category_id', 'requires_selection') and not hasattr(self.__class__, key):
                setattr(self, key, value)
    
    def to_dict(self):
        # Get menu item details if it's a menu item
        if self.menu_item_id:
            menu_item = MenuItem.query.get(self.menu_item_id)
            item_name = menu_item.name if menu_item else 'Unknown'
            item_price = menu_item.price if menu_item else 0
        elif hasattr(self, 'requires_selection') and getattr(self, 'requires_selection', False) and hasattr(self, 'category_id') and getattr(self, 'category_id', None):
            # Choice-based item - look up category name from OfferCategory
            category_id = getattr(self, 'category_id')
            offer_category = OfferCategory.query.get(category_id)
            if offer_category:
                item_name = f'Choice: {offer_category.name}'
            else:
                item_name = f'Choice Category (ID: {category_id})'
            item_price = 0
        else:
            # Use custom item data
            item_name = self.custom_item_name or 'Unknown'
            item_price = self.custom_item_price or 0
        
        result = {
            'id': self.id,
            'offerId': self.offer_id,
            'menuItemId': self.menu_item_id,
            'menuItemName': item_name,
            'originalPrice': item_price,
            'itemType': self.item_type,
            'quantity': self.quantity,
            'restaurantId': self.restaurant_id,
            'isCustomItem': self.menu_item_id is None and not (hasattr(self, 'requires_selection') and getattr(self, 'requires_selection', False)),
            'customItemName': self.custom_item_name,
            'customItemPrice': self.custom_item_price
        }
        
        # Add new fields if they exist (for backward compatibility)
        if hasattr(self, 'category_id'):
            result['categoryId'] = getattr(self, 'category_id', None)
        if hasattr(self, 'requires_selection'):
            result['requiresSelection'] = getattr(self, 'requires_selection', False)
        
        return result

# Offer Categories for Choice Items
class OfferCategory(db.Model):
    __tablename__ = 'offer_categories'
    
    id = db.Column(db.String, primary_key=True)
    name = db.Column(db.String, nullable=False)
    description = db.Column(db.Text, nullable=True)
    restaurant_id = db.Column(db.String, db.ForeignKey('restaurants.id'), nullable=True)
    created_at = db.Column(db.DateTime, nullable=False, default=datetime.utcnow)
    
    def to_dict(self):
        # Get associated menu items
        category_items = OfferCategoryItem.query.filter_by(offer_category_id=self.id).all()
        menu_items = []
        
        for cat_item in category_items:
            menu_item = MenuItem.query.get(cat_item.menu_item_id)
            if menu_item:
                menu_items.append(menu_item.to_dict())
        
        return {
            'id': self.id,
            'name': self.name,
            'description': self.description,
            'restaurantId': self.restaurant_id,
            'createdAt': self.created_at.isoformat(),
            'menuItems': menu_items,
            'itemCount': len(menu_items)
        }

class OfferCategoryItem(db.Model):
    __tablename__ = 'offer_category_items'
    
    id = db.Column(db.Integer, primary_key=True)
    offer_category_id = db.Column(db.String, db.ForeignKey('offer_categories.id', ondelete='CASCADE'), nullable=False)
    menu_item_id = db.Column(db.String, db.ForeignKey('menu_items.id', ondelete='CASCADE'), nullable=False)
    restaurant_id = db.Column(db.String, db.ForeignKey('restaurants.id'), nullable=True)
    
    def to_dict(self):
        return {
            'id': self.id,
            'offerCategoryId': self.offer_category_id,
            'menuItemId': self.menu_item_id,
            'restaurantId': self.restaurant_id
        }

# Happy Hours Feature Models
class HappyHour(db.Model):
    __tablename__ = 'happy_hours'
    
    id = db.Column(db.String, primary_key=True)
    name = db.Column(db.String, nullable=False)
    start_time = db.Column(db.String, nullable=False)  # Format: "HH:MM" (e.g., "17:00")
    end_time = db.Column(db.String, nullable=False)    # Format: "HH:MM" (e.g., "19:00")
    days_of_week = db.Column(db.String, nullable=False) # Format: "0,1,2,3,4,5,6" (0=Sunday)
    fixed_price = db.Column(db.Float, nullable=False)  # Single price for all selected items
    is_active = db.Column(db.Boolean, nullable=False, default=True)
    restaurant_id = db.Column(db.String, db.ForeignKey('restaurants.id'), nullable=True)
    created_at = db.Column(db.DateTime, nullable=False, default=datetime.utcnow)
    
    def to_dict(self):
        # Get associated menu items
        items = HappyHourItem.query.filter_by(happy_hour_id=self.id).all()
        
        return {
            'id': self.id,
            'name': self.name,
            'startTime': self.start_time,
            'endTime': self.end_time,
            'daysOfWeek': self.days_of_week,
            'fixedPrice': self.fixed_price,
            'isActive': self.is_active,
            'restaurantId': self.restaurant_id,
            'createdAt': self.created_at.isoformat(),
            'itemIds': [item.menu_item_id for item in items],
            'items': [MenuItem.query.get(item.menu_item_id).to_dict() for item in items if MenuItem.query.get(item.menu_item_id)]
        }

class HappyHourItem(db.Model):
    __tablename__ = 'happy_hour_items'
    
    id = db.Column(db.Integer, primary_key=True)
    happy_hour_id = db.Column(db.String, db.ForeignKey('happy_hours.id', ondelete='CASCADE'), nullable=False)
    menu_item_id = db.Column(db.String, db.ForeignKey('menu_items.id', ondelete='CASCADE'), nullable=False)
    restaurant_id = db.Column(db.String, db.ForeignKey('restaurants.id'), nullable=True)
    
    def to_dict(self):
        return {
            'id': self.id,
            'happyHourId': self.happy_hour_id,
            'menuItemId': self.menu_item_id,
            'restaurantId': self.restaurant_id
        }
