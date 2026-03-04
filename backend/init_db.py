import os
import sys
import secrets
from app import app, db
from models import Table, KOTConfig, BillConfig, MenuItem, Category, Department, RestaurantSettings, KOTCounter, TableCategory, User, Restaurant
from sqlalchemy import inspect, text

def column_exists(table_name, column_name):
    """Check if a column exists in a table"""
    inspector = inspect(db.engine)
    columns = [column['name'] for column in inspector.get_columns(table_name)]
    return column_name in columns

def add_missing_columns():
    """Add missing columns to existing tables"""
    with app.app_context():
        inspector = inspect(db.engine)
        tables = inspector.get_table_names()
        
        # Check and add missing columns for kot_config table
        if 'kot_config' in tables:
            if not column_exists('kot_config', 'paper_size'):
                try:
                    with db.engine.connect() as conn:
                        conn.execute(text('ALTER TABLE kot_config ADD COLUMN paper_size VARCHAR'))
                        conn.commit()
                    print("Added paper_size column to kot_config table")
                except Exception as e:
                    print(f"Error adding paper_size column to kot_config: {e}")
            
            if not column_exists('kot_config', 'format_type'):
                try:
                    with db.engine.connect() as conn:
                        conn.execute(text('ALTER TABLE kot_config ADD COLUMN format_type VARCHAR'))
                        conn.commit()
                    print("Added format_type column to kot_config table")
                except Exception as e:
                    print(f"Error adding format_type column to kot_config: {e}")
        
        # Check and add missing columns for bill_config table
        if 'bill_config' in tables:
            if not column_exists('bill_config', 'paper_size'):
                try:
                    with db.engine.connect() as conn:
                        conn.execute(text('ALTER TABLE bill_config ADD COLUMN paper_size VARCHAR'))
                        conn.commit()
                    print("Added paper_size column to bill_config table")
                except Exception as e:
                    print(f"Error adding paper_size column to bill_config: {e}")
            
            if not column_exists('bill_config', 'format_type'):
                try:
                    with db.engine.connect() as conn:
                        conn.execute(text('ALTER TABLE bill_config ADD COLUMN format_type VARCHAR'))
                        conn.commit()
                    print("Added format_type column to bill_config table")
                except Exception as e:
                    print(f"Error adding format_type column to bill_config: {e}")

def init_database():
    """Initialize the database with sample data"""
    with app.app_context():
        # Create all tables
        db.create_all()
        
        # Add missing columns to existing tables
        add_missing_columns()
        
        # Check if we have admin user
        if User.query.filter_by(role='admin').first() is None:
            admin_user = User(
                id="admin_1",
                name="Admin",
                email="admin@pos.com",
                mobile="1234567890",
                role="admin",
                restaurant_id=None
            )
            admin_user.set_password("admin123")  # Default admin password
            db.session.add(admin_user)
            print("Added default admin user (email: admin@pos.com, password: admin123)")
        
        # Check if we have sample restaurant
        if Restaurant.query.first() is None:
            sample_restaurant = Restaurant(
                id="rest_1",
                name="Sample Restaurant",
                owner_name="John Doe",
                address="123 Main Street",
                phone="9876543210",
                email="contact@sample-restaurant.com",
                currency="INR",
                tax_rate=5.0
            )
            db.session.add(sample_restaurant)
            print("Added sample restaurant")
            
            # Create sample restaurant user
            restaurant_user = User(
                id="user_1",
                name="John Doe",
                email="owner@sample-restaurant.com",
                mobile="9876543210",
                role="restaurant_owner",
                restaurant_id="rest_1"
            )
            restaurant_user.set_password("owner123")  # Default restaurant owner password
            db.session.add(restaurant_user)
            print("Added sample restaurant user (email: owner@sample-restaurant.com, password: owner123)")
        
        # Check if we have table categories
        if TableCategory.query.first() is None:
            table_categories = [
                TableCategory(id="1", name="General"),
                TableCategory(id="2", name="Family"),
                TableCategory(id="3", name="Mandi"),
                TableCategory(id="4", name="Party Hall"),
            ]
            for cat in table_categories:
                db.session.add(cat)
            print("Added default table categories")
            
        # Check if we already have data
        if Table.query.first() is None:
            # Add sample tables for the sample restaurant
            sample_tables = [
                Table(id="1", name="A1", seats=2, category="General", status="available", restaurant_id="rest_1", qr_token=secrets.token_urlsafe(24), qr_enabled=True),
                Table(id="2", name="A2", seats=2, category="General", status="available", restaurant_id="rest_1", qr_token=secrets.token_urlsafe(24), qr_enabled=True),
                Table(id="3", name="B1", seats=4, category="Family", status="available", restaurant_id="rest_1", qr_token=secrets.token_urlsafe(24), qr_enabled=True),
                Table(id="4", name="B2", seats=4, category="Family", status="available", restaurant_id="rest_1", qr_token=secrets.token_urlsafe(24), qr_enabled=True),
                Table(id="5", name="M1", seats=6, category="Mandi", status="available", restaurant_id="rest_1", qr_token=secrets.token_urlsafe(24), qr_enabled=True),
                Table(id="6", name="M2", seats=6, category="Mandi", status="available", restaurant_id="rest_1", qr_token=secrets.token_urlsafe(24), qr_enabled=True),
                Table(id="7", name="VIP1", seats=8, category="Party Hall", status="available", restaurant_id="rest_1", qr_token=secrets.token_urlsafe(24), qr_enabled=True),
                Table(id="8", name="C1", seats=4, category="General", status="available", restaurant_id="rest_1", qr_token=secrets.token_urlsafe(24), qr_enabled=True),
            ]
            
            for table in sample_tables:
                db.session.add(table)
            
            print("Added sample tables to database")
        
        # Check if we have KOT config
        if KOTConfig.query.first() is None:
            kot_config = KOTConfig(
                print_by_department=False, 
                number_of_copies=1,
                paper_size="80mm",
                format_type="detailed"
            )
            db.session.add(kot_config)
            print("Added default KOT configuration")
        
        # Check if we have Bill config
        if BillConfig.query.first() is None:
            bill_config = BillConfig(
                auto_print_dine_in=False, 
                auto_print_takeaway=False,
                paper_size="80mm",
                format_type="standard"
            )
            db.session.add(bill_config)
            print("Added default Bill configuration")
        
        # Check if we have departments
        if Department.query.first() is None:
            departments = [
                Department(id="1", name="Kitchen"),
                Department(id="2", name="Bar"),
                Department(id="3", name="Grill"),
            ]
            for dept in departments:
                db.session.add(dept)
            print("Added default departments")
        
        # Check if we have categories
        if Category.query.first() is None:
            categories = [
                Category(id="1", name="Mains"),
                Category(id="2", name="Salads"),
                Category(id="3", name="Beverages"),
                Category(id="4", name="Desserts"),
                Category(id="5", name="Appetizers"),
            ]
            for cat in categories:
                db.session.add(cat)
            print("Added default categories")
        
        # Check if we have menu items
        if MenuItem.query.first() is None:
            menu_items = [
                MenuItem(id="1", name="Classic Burger", product_code="CB001", price=259, category="Mains", department="Kitchen", description="Beef patty with lettuce, tomato, cheese", restaurant_id="rest_1"),
                MenuItem(id="2", name="Caesar Salad", product_code="CS002", price=199, category="Salads", department="Kitchen", description="Romaine lettuce, croutons, parmesan", restaurant_id="rest_1"),
                MenuItem(id="3", name="Margherita Pizza", product_code="MP003", price=299, category="Mains", department="Kitchen", description="Fresh mozzarella, basil, tomato sauce", restaurant_id="rest_1"),
                MenuItem(id="4", name="Fish & Chips", product_code="FC004", price=319, category="Mains", department="Kitchen", description="Beer-battered fish with crispy fries", restaurant_id="rest_1"),
                MenuItem(id="5", name="Greek Salad", product_code="GS005", price=219, category="Salads", department="Kitchen", description="Feta, olives, cucumber, tomatoes", restaurant_id="rest_1"),
                MenuItem(id="6", name="Pasta Carbonara", product_code="PC006", price=279, category="Mains", department="Kitchen", description="Creamy sauce with bacon and parmesan", restaurant_id="rest_1"),
                MenuItem(id="7", name="Coca Cola", product_code="CC007", price=59, category="Beverages", department="Bar", description="330ml can", restaurant_id="rest_1"),
                MenuItem(id="8", name="Fresh Orange Juice", product_code="FOJ008", price=99, category="Beverages", department="Bar", description="Freshly squeezed", restaurant_id="rest_1"),
                MenuItem(id="9", name="Chocolate Cake", product_code="CHC009", price=139, category="Desserts", department="Kitchen", description="Rich chocolate layer cake", restaurant_id="rest_1"),
                MenuItem(id="10", name="Ice Cream Sundae", product_code="ICS010", price=119, category="Desserts", department="Kitchen", description="Vanilla ice cream with toppings", restaurant_id="rest_1"),
            ]
            for item in menu_items:
                db.session.add(item)
            print("Added sample menu items")
        
        # Check if we have restaurant settings
        if RestaurantSettings.query.first() is None:
            settings = RestaurantSettings(
                restaurant_name="My Restaurant",
                currency="INR",
                tax_rate=0.0,
                public_ordering_url=None
            )
            db.session.add(settings)
            print("Added default restaurant settings")
        
        # Commit changes
        try:
            db.session.commit()
            print("Database initialized successfully!")
        except Exception as e:
            db.session.rollback()
            print(f"Error committing changes: {e}")
            raise

if __name__ == "__main__":
    # Ensure the Flask app is properly configured before initializing the database
    with app.app_context():
        init_database()
