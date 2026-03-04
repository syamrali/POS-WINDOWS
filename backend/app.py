import os
import time
import uuid
import secrets
import base64
import json
import logging
import re
import smtplib
import ssl
from email.message import EmailMessage

import requests
from flask import Flask, request, jsonify, send_file, send_from_directory
from flask_cors import CORS
from datetime import datetime, timedelta
from openpyxl import Workbook, load_workbook
from openpyxl.styles import Font, PatternFill, Alignment, Protection
from openpyxl.drawing.image import Image as XLImage
from openpyxl.worksheet.datavalidation import DataValidation
from openpyxl.formatting.rule import CellIsRule, FormulaRule
from io import BytesIO
import zipfile
import tempfile
import shutil
from sqlalchemy.exc import IntegrityError
from werkzeug.security import generate_password_hash, check_password_hash

# Load environment variables from .env file
try:
    from dotenv import load_dotenv
    load_dotenv()
except ImportError:
    pass  # dotenv not installed or not needed

try:
    from PIL import Image, UnidentifiedImageError
except Exception:
    Image = None

    class UnidentifiedImageError(Exception):
        pass

MAX_IMAGE_SIZE_BYTES = 2 * 1024 * 1024
MAX_IMAGE_WIDTH = 2000
MAX_IMAGE_HEIGHT = 2000
ALLOWED_IMAGE_FORMATS = {"JPEG", "JPG", "PNG", "GIF", "WEBP"}

# Initialize Flask app
app = Flask(__name__)

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

QR_ORDER_MIN_QTY = 1
QR_ORDER_MAX_QTY = 20
MAX_SPECIAL_INSTRUCTION_LENGTH = 250
QR_ALLOWED_STATUSES = {'pending', 'accepted', 'rejected'}
QR_PUBLIC_HISTORY_LIMIT = 30
WAITER_CODE_REGEX = re.compile(r'^[A-Z0-9]{4,8}$')
WAITER_PIN_REGEX = re.compile(r'^\d{6}$')
RESTAURANT_CODE_LENGTH = 6
RESTAURANT_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
EMAIL_REGEX = re.compile(r'^[^@\s]+@[^@\s]+\.[^@\s]+$')
RESTAURANT_EMAIL_OTP_REGEX = re.compile(r'^\d{6}$')


def _int_env(name: str, default_value: int) -> int:
    raw_value = _normalize_env_value(os.environ.get(name))
    if raw_value in (None, ''):
        return default_value
    try:
        return int(raw_value)
    except ValueError:
        return default_value


def _normalize_env_value(raw_value):
    if raw_value is None:
        return None
    value = str(raw_value).strip()
    if len(value) >= 2 and value[0] == value[-1] and value[0] in {'"', "'"}:
        value = value[1:-1].strip()
    return value


def _bool_env(name: str, default_value: bool) -> bool:
    raw_value = _normalize_env_value(os.environ.get(name))
    if raw_value in (None, ''):
        return default_value
    return raw_value.strip().lower() in {'1', 'true', 'yes', 'on'}


RESTAURANT_EMAIL_OTP_TTL_MINUTES = _int_env('RESTAURANT_EMAIL_OTP_TTL_MINUTES', 10)
RESTAURANT_EMAIL_OTP_RESEND_COOLDOWN_SECONDS = _int_env('RESTAURANT_EMAIL_OTP_RESEND_COOLDOWN_SECONDS', 60)
RESTAURANT_EMAIL_OTP_MAX_ATTEMPTS = _int_env('RESTAURANT_EMAIL_OTP_MAX_ATTEMPTS', 5)
EMAIL_OTP_DEBUG_LOG = _bool_env('EMAIL_OTP_DEBUG_LOG', False)
RESTAURANT_EMAIL_OTP_ALLOW_DEBUG_FALLBACK = _bool_env('RESTAURANT_EMAIL_OTP_ALLOW_DEBUG_FALLBACK', True)
MENU_IMAGE_INLINE_STORAGE = _bool_env('MENU_IMAGE_INLINE_STORAGE', True)
UPLOADS_DIR_ENV = _normalize_env_value(os.environ.get('UPLOADS_DIR'))
UPLOADS_ROOT = os.path.abspath(
    os.path.expanduser(UPLOADS_DIR_ENV)
) if UPLOADS_DIR_ENV else os.path.join(os.path.dirname(__file__), "uploads")


def _normalize_email(raw_value):
    return str(raw_value or '').strip().lower()


def _validate_email(value, field_name='email'):
    if not value:
        return f'{field_name} is required'
    if not EMAIL_REGEX.fullmatch(value):
        return f'{field_name} is invalid'
    return None


def _validate_restaurant_email_otp(value):
    if not value:
        return 'otp is required'
    if not RESTAURANT_EMAIL_OTP_REGEX.fullmatch(str(value).strip()):
        return 'otp must be exactly 6 digits'
    return None


def _send_restaurant_otp_email(email: str, otp: str):
    smtp_host = _normalize_env_value(os.environ.get('SMTP_HOST'))
    smtp_port = _int_env('SMTP_PORT', 587)
    smtp_username = _normalize_env_value(os.environ.get('SMTP_USERNAME'))
    smtp_password = _normalize_env_value(os.environ.get('SMTP_PASSWORD'))
    smtp_from_email = _normalize_env_value(os.environ.get('SMTP_FROM_EMAIL'))

    if not smtp_host or not smtp_from_email or not smtp_username or not smtp_password:
        return False, 'SMTP is not configured. Set SMTP_HOST, SMTP_PORT, SMTP_USERNAME, SMTP_PASSWORD, and SMTP_FROM_EMAIL.'

    message = EmailMessage()
    message['Subject'] = 'Your OTP Code'
    message['From'] = smtp_from_email
    message['To'] = email
    message.set_content(f'Your OTP is: {otp}')

    try:
        with smtplib.SMTP(smtp_host, smtp_port, timeout=20) as smtp:
            smtp.ehlo()
            if smtp_port == 587:
                # Gmail STARTTLS flow on port 587
                smtp.starttls(context=ssl.create_default_context())
                smtp.ehlo()
            smtp.login(smtp_username, smtp_password)
            smtp.send_message(message)
        logger.info("OTP email sent successfully to %s", email)
        return True, None
    except Exception as e:
        logger.error("SMTP ERROR: %s", e)
        return False, f'SMTP ERROR: {str(e)}'


def _normalize_waiter_code(raw_value):
    if raw_value is None:
        return None
    value = str(raw_value).strip().upper()
    return value or None


def _validate_waiter_code(value, field_name):
    if not value:
        return f'{field_name} is required'
    if not WAITER_CODE_REGEX.fullmatch(value):
        return f'{field_name} must be 4-8 uppercase alphanumeric characters'
    return None


def _validate_waiter_pin(value):
    if not value:
        return 'waiterPIN is required'
    if not WAITER_PIN_REGEX.fullmatch(str(value).strip()):
        return 'waiterPIN must be exactly 6 digits'
    return None


def _is_external_or_embedded_image_url(path: str) -> bool:
    lowered = str(path or "").strip().lower()
    return lowered.startswith("http://") or lowered.startswith("https://") or lowered.startswith("data:")


def _image_mime_type(fmt: str) -> str:
    normalized = (fmt or "").upper()
    if normalized in {"JPG", "JPEG"}:
        return "image/jpeg"
    if normalized == "WEBP":
        return "image/webp"
    if normalized == "GIF":
        return "image/gif"
    return "image/png"


def _uploads_subdir_path(*parts: str) -> str:
    full_path = os.path.join(UPLOADS_ROOT, *parts)
    os.makedirs(full_path, exist_ok=True)
    return full_path


def _resolve_upload_full_path(stored_path: str, default_subdir: str = None) -> str:
    normalized = str(stored_path or "").replace("\\", "/").strip()
    if not normalized:
        raise ValueError("Empty upload path")

    if normalized.startswith("uploads/"):
        normalized = normalized[len("uploads/"):]
    elif default_subdir:
        normalized = f"{default_subdir.strip('/')}/{normalized.lstrip('/')}"

    uploads_root_abs = os.path.abspath(UPLOADS_ROOT)
    full_path = os.path.abspath(os.path.join(uploads_root_abs, normalized.replace("/", os.sep)))

    if os.path.commonpath([uploads_root_abs, full_path]) != uploads_root_abs:
        raise ValueError("Invalid upload path")

    return full_path


def _save_menu_item_image_from_bytes(image_bytes: bytes) -> str:
    if Image is None:
        raise RuntimeError("Image processing library is not available")
    if len(image_bytes) > MAX_IMAGE_SIZE_BYTES:
        raise ValueError("Image size exceeds 2MB limit")

    try:
        image = Image.open(BytesIO(image_bytes))
    except UnidentifiedImageError:
        raise ValueError("Invalid image file")

    fmt = (image.format or "").upper()
    if fmt not in ALLOWED_IMAGE_FORMATS:
        raise ValueError("Unsupported image format. Allowed formats: JPG, PNG, GIF, WEBP")

    width, height = image.size
    if width > MAX_IMAGE_WIDTH or height > MAX_IMAGE_HEIGHT:
        raise ValueError(
            f"Image dimensions exceed {MAX_IMAGE_WIDTH}x{MAX_IMAGE_HEIGHT}px limit"
        )

    if MENU_IMAGE_INLINE_STORAGE:
        encoded_bytes = base64.b64encode(image_bytes).decode('utf-8')
        return f"data:{_image_mime_type(fmt)};base64,{encoded_bytes}"

    ext_map = {
        "JPEG": ".jpg",
        "JPG": ".jpg",
        "PNG": ".png",
        "GIF": ".gif",
        "WEBP": ".webp",
    }
    ext = ext_map.get(fmt, ".png")
    uploads_dir = _uploads_subdir_path("menu_items")

    filename_base = f"menu_item_{int(time.time() * 1000)}"
    filename = f"{filename_base}{ext}"
    filepath = os.path.join(uploads_dir, filename)
    image.save(filepath, format=fmt)

    thumb = image.copy()
    thumb.thumbnail((400, 400))
    thumb_filename = f"{filename_base}_thumb{ext}"
    thumb_filepath = os.path.join(uploads_dir, thumb_filename)
    thumb.save(thumb_filepath, format=fmt)

    relative_path = f"uploads/menu_items/{filename}"
    return relative_path


def _save_menu_item_image_from_path(path: str) -> str:
    normalized_path = os.path.expanduser(path)
    if not os.path.isabs(normalized_path):
        normalized_path = os.path.abspath(normalized_path)

    if not os.path.exists(normalized_path):
        raise FileNotFoundError(normalized_path)

    if os.path.getsize(normalized_path) > MAX_IMAGE_SIZE_BYTES:
        raise ValueError("Image size exceeds 2MB limit")

    with open(normalized_path, "rb") as f:
        image_bytes = f.read()

    return _save_menu_item_image_from_bytes(image_bytes)


def _validate_image_bytes_for_embedding(image_bytes: bytes) -> bytes:
    if Image is None:
        raise RuntimeError("Image processing library is not available")
    if len(image_bytes) > MAX_IMAGE_SIZE_BYTES:
        raise ValueError("Image size exceeds 2MB limit")
    try:
        image = Image.open(BytesIO(image_bytes))
    except UnidentifiedImageError:
        raise ValueError("Invalid image file")
    fmt = (image.format or "").upper()
    if fmt not in ALLOWED_IMAGE_FORMATS:
        raise ValueError("Unsupported image format. Allowed formats: JPG, PNG, GIF, WEBP")
    width, height = image.size
    if width > MAX_IMAGE_WIDTH or height > MAX_IMAGE_HEIGHT:
        raise ValueError(
            f"Image dimensions exceed {MAX_IMAGE_WIDTH}x{MAX_IMAGE_HEIGHT}px limit"
        )
    buffer = BytesIO()
    image.save(buffer, format=fmt)
    return buffer.getvalue()


def _generate_qr_token() -> str:
    return secrets.token_urlsafe(24)


def _build_item_merge_key(item: dict) -> str:
    return f"{item.get('id')}|{(item.get('specialInstructions') or '').strip()}|{item.get('orderSource') or 'manual'}"


def _normalize_order_item(item: dict, default_order_source: str = 'manual') -> dict:
    normalized = dict(item)
    normalized['quantity'] = int(normalized.get('quantity', 0))
    normalized['sentToKitchen'] = bool(normalized.get('sentToKitchen', False))
    normalized['orderSource'] = normalized.get('orderSource') or default_order_source

    special_instructions = normalized.get('specialInstructions')
    if isinstance(special_instructions, str):
        normalized['specialInstructions'] = special_instructions.strip()
    elif special_instructions is not None:
        normalized['specialInstructions'] = str(special_instructions).strip()

    return normalized


def _merge_order_items(existing_items: list, new_items: list, default_order_source: str = 'manual') -> list:
    merged_items = [_normalize_order_item(item, default_order_source=default_order_source) for item in existing_items]

    for raw_item in new_items:
        new_item = _normalize_order_item(raw_item, default_order_source=default_order_source)
        if new_item.get('quantity', 0) <= 0:
            continue

        existing_item_index = None
        for index, item in enumerate(merged_items):
            if item.get('sentToKitchen', False):
                continue
            if _build_item_merge_key(item) == _build_item_merge_key(new_item):
                existing_item_index = index
                break

        if existing_item_index is None:
            merged_items.append(new_item)
        else:
            merged_items[existing_item_index]['quantity'] += new_item['quantity']

    return merged_items

# Configure CORS - Allow requests from Electron app (file:// protocol)
CORS(app, resources={r"/api/*": {"origins": "*"}}, supports_credentials=False)

# Database configuration
database_url = os.environ.get('DATABASE_URL', 'postgresql://pos_user:pos_password@localhost:5432/pos_db')

# Handle MySQL URL format (PythonAnywhere uses mysql:// but SQLAlchemy needs mysql+pymysql://)
if database_url.startswith('mysql://'):
    database_url = database_url.replace('mysql://', 'mysql+pymysql://')

# Update postgresql:// to use psycopg (psycopg3) driver
if database_url.startswith('postgresql://'):
    database_url = database_url.replace('postgresql://', 'postgresql+psycopg://')
elif database_url.startswith('postgres://'):
    database_url = database_url.replace('postgres://', 'postgresql+psycopg://')

app.config['SQLALCHEMY_DATABASE_URI'] = database_url
app.config['SQLALCHEMY_TRACK_MODIFICATIONS'] = False
app.config['SQLALCHEMY_ENGINE_OPTIONS'] = {
    'pool_recycle': 280,  # Prevent MySQL connection timeout
    'pool_pre_ping': True,  # Verify connections before using
}

# Import models after db initialization
from models import db, Table, TableOrder, Invoice, KOTConfig, BillConfig, MenuItem, Category, Department, RestaurantSettings, KOTCounter, TableCategory, User, Restaurant, RestaurantEmailOTP, Offer, OfferItem, OfferCategory, OfferCategoryItem, HappyHour, HappyHourItem, QROrder
from auth import (
    generate_token,
    token_required,
    admin_required,
    roles_required,
    waiter_or_staff_or_owner_required,
    app_scope_required,
    get_current_user_restaurant,
    get_current_user_role,
)
from dateutil.relativedelta import relativedelta

# Initialize database
db.init_app(app)

# Retry database connection
def connect_db():
    retries = 5
    while retries > 0:
        try:
            with app.app_context():
                db.create_all()
            logger.info("Database connected successfully")
            return True
        except Exception as e:
            logger.error(f"Database connection failed: {e}")
            retries -= 1
            if retries == 0:
                raise e
            logger.info(f"Retrying in 5 seconds... ({retries} attempts left)")
            time.sleep(5)

# Connect to database
try:
    connect_db()
except Exception as e:
    logger.error(f"Failed to connect to database after retries: {e}")


def _generate_restaurant_code(length=RESTAURANT_CODE_LENGTH):
    return ''.join(secrets.choice(RESTAURANT_CODE_ALPHABET) for _ in range(length))


def _generate_unique_restaurant_code(max_attempts=50):
    for _ in range(max_attempts):
        restaurant_code = _generate_restaurant_code()
        if not Restaurant.query.filter_by(waiter_login_code=restaurant_code).first():
            return restaurant_code
    raise RuntimeError('Unable to generate a unique restaurant code')


# Routes


# ============= STATIC FILES ROUTES =============

@app.route('/uploads/<path:filename>')
def serve_uploads(filename):
    """Serve files from the uploads directory"""
    return send_from_directory(UPLOADS_ROOT, filename)


# ============= AUTHENTICATION ROUTES =============

@app.route('/api/auth/login', methods=['POST'])
def login():
    """Login endpoint for all users (admin and restaurant users)"""
    try:
        data = request.get_json() or {}
        email = data.get('email')
        password = data.get('password')
        
        if not email or not password:
            return jsonify({'error': 'Email and password are required'}), 400
        
        # Find user by email
        user = User.query.filter_by(email=email).first()
        
        if not user or not user.check_password(password):
            return jsonify({'error': 'Invalid email or password'}), 401
        
        if not user.is_active:
            return jsonify({'error': 'Account is deactivated'}), 403

        if user.role == 'waiter':
            return jsonify({'error': 'Waiter users must login using the waiter app'}), 403
        
        # Update last login
        user.last_login = datetime.now()
        db.session.commit()
        
        # Generate JWT token
        token = generate_token(user, app_scope='web')
        
        # Get restaurant info if user is not admin
        restaurant_data = None
        if user.restaurant_id:
            restaurant = Restaurant.query.get(user.restaurant_id)
            if restaurant:
                include_waiter_login_code = user.role in {'admin', 'restaurant_owner'}
                restaurant_data = restaurant.to_dict(include_waiter_login_code=include_waiter_login_code)
        
        return jsonify({
            'token': token,
            'user': user.to_dict(),
            'restaurant': restaurant_data
        }), 200
        
    except Exception as e:
        logger.error(f"Login error: {e}")
        return jsonify({'error': 'Login failed'}), 500

@app.route('/api/auth/me', methods=['GET'])
@token_required
def get_current_user():
    """Get current authenticated user info"""
    try:
        user = User.query.get(request.user_id)
        if not user:
            return jsonify({'error': 'User not found'}), 404

        if user.role == 'waiter':
            return jsonify({'error': 'Waiter users must use /api/waiter/auth/me'}), 403
        
        restaurant_data = None
        if user.restaurant_id:
            restaurant = Restaurant.query.get(user.restaurant_id)
            if restaurant:
                include_waiter_login_code = user.role in {'admin', 'restaurant_owner'}
                restaurant_data = restaurant.to_dict(include_waiter_login_code=include_waiter_login_code)
        
        return jsonify({
            'user': user.to_dict(),
            'restaurant': restaurant_data
        }), 200
    except Exception as e:
        logger.error(f"Get current user error: {e}")
        return jsonify({'error': 'Failed to get user info'}), 500


@app.route('/api/waiter/auth/login', methods=['POST'])
def waiter_login():
    """Waiter app login using restaurant code + waiter code + 6-digit PIN."""
    try:
        data = request.get_json() or {}
        restaurant_code = _normalize_waiter_code(data.get('restaurantCode'))
        waiter_code = _normalize_waiter_code(data.get('waiterCode'))
        pin = str(data.get('pin') or '').strip()

        restaurant_code_error = _validate_waiter_code(restaurant_code, 'restaurantCode')
        if restaurant_code_error:
            return jsonify({'error': restaurant_code_error}), 400

        waiter_code_error = _validate_waiter_code(waiter_code, 'waiterCode')
        if waiter_code_error:
            return jsonify({'error': waiter_code_error}), 400

        waiter_pin_error = _validate_waiter_pin(pin)
        if waiter_pin_error:
            return jsonify({'error': waiter_pin_error}), 400

        restaurant = Restaurant.query.filter_by(waiter_login_code=restaurant_code).first()
        if not restaurant:
            return jsonify({'error': 'Invalid restaurant code'}), 401

        if not restaurant.is_active:
            return jsonify({'error': 'Restaurant account is deactivated'}), 403

        user = User.query.filter_by(
            role='waiter',
            restaurant_id=restaurant.id,
            waiter_code=waiter_code,
        ).first()

        if not user:
            return jsonify({'error': 'Invalid waiter code'}), 401

        if not user.is_active:
            return jsonify({'error': 'Account is deactivated'}), 403

        if not user.check_waiter_pin(pin):
            return jsonify({'error': 'Invalid PIN'}), 401

        user.last_login = datetime.now()
        db.session.commit()

        token = generate_token(user, app_scope='waiter')
        return jsonify({
            'token': token,
            'user': user.to_dict(),
            'restaurant': restaurant.to_dict(),
            'appScope': 'waiter',
        }), 200
    except Exception as e:
        logger.error(f"Waiter login error: {e}")
        return jsonify({'error': 'Waiter login failed'}), 500


@app.route('/api/waiter/auth/me', methods=['GET'])
@roles_required('waiter')
@app_scope_required('waiter')
def waiter_current_user():
    """Get current waiter user profile for waiter app."""
    try:
        user = User.query.get(request.user_id)
        if not user or user.role != 'waiter':
            return jsonify({'error': 'Waiter user not found'}), 404

        restaurant_data = None
        if user.restaurant_id:
            restaurant = Restaurant.query.get(user.restaurant_id)
            if restaurant:
                restaurant_data = restaurant.to_dict()

        return jsonify({
            'user': user.to_dict(),
            'restaurant': restaurant_data,
            'appScope': 'waiter',
        }), 200
    except Exception as e:
        logger.error(f"Waiter current user error: {e}")
        return jsonify({'error': 'Failed to get waiter user info'}), 500

# ============= ADMIN ROUTES =============

@app.route('/api/admin/restaurants', methods=['GET'])
@admin_required
def get_all_restaurants():
    """Admin: Get all restaurants"""
    try:
        restaurants = Restaurant.query.all()
        return jsonify([r.to_dict(include_waiter_login_code=True) for r in restaurants]), 200
    except Exception as e:
        logger.error(f"Get restaurants error: {e}")
        return jsonify({'error': 'Failed to get restaurants'}), 500


@app.route('/api/admin/restaurants/email-otp/send', methods=['POST'])
@admin_required
def send_restaurant_email_otp():
    """Admin: Send OTP to restaurant owner email before creating restaurant."""
    try:
        data = request.get_json() or {}
        restaurant_email = _normalize_email(data.get('email'))

        email_error = _validate_email(restaurant_email, 'email')
        if email_error:
            return jsonify({'error': email_error}), 400

        if User.query.filter_by(email=restaurant_email).first():
            return jsonify({'error': 'Owner email already exists. Use a different owner email for each restaurant.'}), 400

        now_utc = datetime.utcnow()
        latest_otp = (
            RestaurantEmailOTP.query
            .filter_by(email=restaurant_email)
            .order_by(RestaurantEmailOTP.created_at.desc())
            .first()
        )
        if latest_otp:
            seconds_since_last = int((now_utc - latest_otp.created_at).total_seconds())
            if seconds_since_last < RESTAURANT_EMAIL_OTP_RESEND_COOLDOWN_SECONDS:
                seconds_remaining = RESTAURANT_EMAIL_OTP_RESEND_COOLDOWN_SECONDS - seconds_since_last
                return jsonify({'error': f'Please wait {seconds_remaining}s before requesting a new OTP'}), 429

        otp = f"{secrets.randbelow(900000) + 100000:06d}"
        otp_record = RestaurantEmailOTP(
            email=restaurant_email,
            otp_hash=generate_password_hash(otp),
            expires_at=now_utc + timedelta(minutes=RESTAURANT_EMAIL_OTP_TTL_MINUTES),
            requested_by_user_id=getattr(request, 'user_id', None),
        )
        db.session.add(otp_record)
        db.session.commit()

        sent, send_error = _send_restaurant_otp_email(restaurant_email, otp)
        delivery_failed = not sent
        if delivery_failed and not (EMAIL_OTP_DEBUG_LOG or RESTAURANT_EMAIL_OTP_ALLOW_DEBUG_FALLBACK):
            db.session.delete(otp_record)
            db.session.commit()
            return jsonify({'error': send_error or 'Failed to send OTP email'}), 500

        if delivery_failed:
            logger.warning(
                "Restaurant OTP email delivery failed for %s: %s. Returning OTP fallback to admin client.",
                restaurant_email,
                send_error or "unknown SMTP error",
            )

        payload = {
            'message': 'OTP sent successfully',
            'expiresInMinutes': RESTAURANT_EMAIL_OTP_TTL_MINUTES,
        }
        if delivery_failed:
            payload['message'] = 'OTP generated, but email delivery failed. Use the OTP shown below.'
            payload['deliveryFailed'] = True
            payload['deliveryError'] = send_error or 'Failed to send OTP email'
            payload['debugOTP'] = otp
        elif EMAIL_OTP_DEBUG_LOG:
            payload['debugOTP'] = otp

        return jsonify(payload), 200
    except Exception as e:
        logger.error(f"Send restaurant email OTP error: {e}")
        db.session.rollback()
        return jsonify({'error': 'Failed to send OTP'}), 500


@app.route('/api/admin/restaurants/email-otp/verify', methods=['POST'])
@admin_required
def verify_restaurant_email_otp():
    """Admin: Verify restaurant owner email OTP and return verification id."""
    try:
        data = request.get_json() or {}
        restaurant_email = _normalize_email(data.get('email'))
        otp = str(data.get('otp') or '').strip()

        email_error = _validate_email(restaurant_email, 'email')
        if email_error:
            return jsonify({'error': email_error}), 400

        otp_error = _validate_restaurant_email_otp(otp)
        if otp_error:
            return jsonify({'error': otp_error}), 400

        otp_record = (
            RestaurantEmailOTP.query
            .filter_by(email=restaurant_email, consumed_at=None)
            .order_by(RestaurantEmailOTP.created_at.desc())
            .first()
        )

        if not otp_record:
            return jsonify({'error': 'No OTP request found for this email'}), 404

        now_utc = datetime.utcnow()
        if otp_record.expires_at < now_utc:
            return jsonify({'error': 'OTP has expired. Please request a new OTP'}), 400

        if otp_record.attempt_count >= RESTAURANT_EMAIL_OTP_MAX_ATTEMPTS:
            return jsonify({'error': 'Too many invalid attempts. Please request a new OTP'}), 429

        if not check_password_hash(otp_record.otp_hash, otp):
            otp_record.attempt_count = otp_record.attempt_count + 1
            db.session.commit()
            remaining_attempts = max(0, RESTAURANT_EMAIL_OTP_MAX_ATTEMPTS - otp_record.attempt_count)
            return jsonify({'error': 'Invalid OTP', 'remainingAttempts': remaining_attempts}), 400

        # Mark OTP as verified. It should be consumed only after successful
        # restaurant creation so the returned verification id can be used once.
        otp_record.verified_at = now_utc
        db.session.commit()

        return jsonify({
            'message': 'Email verified successfully',
            'verified': True,
            'emailVerificationId': otp_record.id,
            'expiresAt': otp_record.expires_at.isoformat(),
        }), 200
    except Exception as e:
        logger.error(f"Verify restaurant email OTP error: {e}")
        db.session.rollback()
        return jsonify({'error': 'Failed to verify OTP'}), 500


@app.route('/api/admin/restaurants', methods=['POST'])
@admin_required
def create_restaurant():
    """Admin: Create a new restaurant with subscription"""
    try:
        data = request.get_json() or {}
        restaurant_name = str(data.get('name') or '').strip()
        owner_name = str(data.get('ownerName') or '').strip()
        restaurant_email = _normalize_email(data.get('email'))
        owner_password = str(data.get('ownerPassword') or '').strip()
        email_verification_id = data.get('emailVerificationId')

        if not restaurant_name:
            return jsonify({'error': 'name is required'}), 400
        if not owner_name:
            return jsonify({'error': 'ownerName is required'}), 400
        email_error = _validate_email(restaurant_email, 'email')
        if email_error:
            return jsonify({'error': email_error}), 400
        if User.query.filter_by(email=restaurant_email).first():
            return jsonify({'error': 'Owner email already exists. Use a different owner email for each restaurant.'}), 400
        if email_verification_id is None:
            return jsonify({'error': 'emailVerificationId is required'}), 400

        try:
            email_verification_id = int(email_verification_id)
        except (TypeError, ValueError):
            return jsonify({'error': 'emailVerificationId is invalid'}), 400

        otp_record = RestaurantEmailOTP.query.get(email_verification_id)
        if not otp_record or otp_record.email != restaurant_email:
            return jsonify({'error': 'Email verification not found for this email'}), 400
        if otp_record.consumed_at is not None:
            return jsonify({'error': 'Email verification has already been used'}), 400
        if otp_record.verified_at is None:
            return jsonify({'error': 'Email is not verified'}), 400
        if otp_record.expires_at < datetime.utcnow():
            return jsonify({'error': 'Email verification expired. Please verify again'}), 400
        
        restaurant_id = str(int(time.time() * 1000))
        restaurant_code = _generate_unique_restaurant_code()
        
        # Calculate subscription dates
        subscription_plan = data.get('subscriptionPlan', 1)  # Default 1 unit
        subscription_plan_type = data.get('subscriptionPlanType', 'month')  # 'day' or 'month'
        start_date = datetime.now()
        
        # Calculate end date based on plan type
        if subscription_plan_type == 'day':
            end_date = start_date + timedelta(days=subscription_plan)
        else:  # month
            end_date = start_date + relativedelta(months=subscription_plan)
        
        new_restaurant = Restaurant(
            id=restaurant_id,
            name=restaurant_name,
            owner_name=owner_name,
            address=data.get('address'),
            phone=data.get('phone'),
            email=restaurant_email,
            currency=data.get('currency', 'INR'),
            tax_rate=data.get('taxRate', 0.0),
            waiter_login_code=restaurant_code,
            subscription_plan=subscription_plan,
            subscription_plan_type=subscription_plan_type,
            subscription_start_date=start_date,
            subscription_end_date=end_date,
            subscription_status='active'
        )

        owner_user = User(
            id=f"owner_{restaurant_id}",
            name=owner_name,
            email=restaurant_email,
            mobile=data.get('phone'),
            role='restaurant_owner',
            restaurant_id=restaurant_id,
        )
        owner_user.set_password(owner_password or 'owner123')
        
        db.session.add(new_restaurant)
        db.session.add(owner_user)
        otp_record.consumed_at = datetime.utcnow()
        db.session.commit()

        response_payload = new_restaurant.to_dict(include_waiter_login_code=True)
        response_payload['ownerUser'] = owner_user.to_dict()
        if not owner_password:
            response_payload['ownerDefaultPassword'] = 'owner123'

        return jsonify(response_payload), 201
    except IntegrityError as e:
        logger.error(f"Create restaurant integrity error: {e}")
        db.session.rollback()
        error_text = str(e).lower()
        if 'waiter_login_code' in error_text:
            return jsonify({'error': 'restaurantCode already exists'}), 400
        if 'users.email' in error_text:
            return jsonify({'error': 'Owner email already exists. Use a different owner email for each restaurant.'}), 400
        return jsonify({'error': 'Failed to create restaurant'}), 400
    except Exception as e:
        logger.error(f"Create restaurant error: {e}")
        db.session.rollback()
        return jsonify({'error': 'Failed to create restaurant'}), 500

@app.route('/api/admin/restaurants/<string:restaurant_id>', methods=['PUT'])
@admin_required
def update_restaurant(restaurant_id):
    """Admin: Update restaurant metadata."""
    try:
        restaurant = Restaurant.query.get(restaurant_id)
        if not restaurant:
            return jsonify({'error': 'Restaurant not found'}), 404

        data = request.get_json() or {}

        if 'name' in data:
            restaurant.name = data['name']
        if 'ownerName' in data:
            restaurant.owner_name = data['ownerName']
        if 'address' in data:
            restaurant.address = data['address']
        if 'phone' in data:
            restaurant.phone = data['phone']
        if 'email' in data:
            restaurant.email = data['email']
        if 'currency' in data:
            restaurant.currency = data['currency']
        if 'taxRate' in data:
            restaurant.tax_rate = float(data['taxRate'])

        if 'restaurantCode' in data or 'waiterLoginCode' in data:
            return jsonify({'error': 'restaurantCode is generated automatically and cannot be updated'}), 400

        db.session.commit()
        return jsonify(restaurant.to_dict(include_waiter_login_code=True)), 200
    except IntegrityError as e:
        logger.error(f"Update restaurant integrity error: {e}")
        db.session.rollback()
        return jsonify({'error': 'Failed to update restaurant'}), 400
    except Exception as e:
        logger.error(f"Update restaurant error: {e}")
        db.session.rollback()
        return jsonify({'error': 'Failed to update restaurant'}), 500

@app.route('/api/admin/restaurants/<string:restaurant_id>', methods=['DELETE'])
@admin_required
def delete_restaurant(restaurant_id):
    """Admin: Delete restaurant and all related data"""
    try:
        restaurant = Restaurant.query.get(restaurant_id)
        if not restaurant:
            return jsonify({'error': 'Restaurant not found'}), 404
        
        # Delete all related data (hard delete for this restaurant).

        # Delete QR orders first (FK to tables)
        QROrder.query.filter_by(restaurant_id=restaurant_id).delete()
        
        # Delete tables
        Table.query.filter_by(restaurant_id=restaurant_id).delete()
        
        # Delete table orders
        TableOrder.query.filter_by(restaurant_id=restaurant_id).delete()
        
        # Delete invoices
        Invoice.query.filter_by(restaurant_id=restaurant_id).delete()

        # Delete KOT config
        KOTConfig.query.filter_by(restaurant_id=restaurant_id).delete()
        
        # Delete bill config
        BillConfig.query.filter_by(restaurant_id=restaurant_id).delete()
        
        # Delete menu items
        MenuItem.query.filter_by(restaurant_id=restaurant_id).delete()
        
        # Delete table categories
        TableCategory.query.filter_by(restaurant_id=restaurant_id).delete()
        
        # Delete categories
        Category.query.filter_by(restaurant_id=restaurant_id).delete()
        
        # Delete departments
        Department.query.filter_by(restaurant_id=restaurant_id).delete()
        
        # Delete offer items
        OfferItem.query.filter_by(restaurant_id=restaurant_id).delete()
        
        # Delete offers
        Offer.query.filter_by(restaurant_id=restaurant_id).delete()
        
        # Delete restaurant settings
        RestaurantSettings.query.filter_by(restaurant_id=restaurant_id).delete()
        
        # Delete KOT counter
        KOTCounter.query.filter_by(restaurant_id=restaurant_id).delete()

        # Delete users (owner/staff/waiter) tied to this restaurant.
        User.query.filter_by(restaurant_id=restaurant_id).delete()
        
        # Finally delete the restaurant
        db.session.delete(restaurant)
        db.session.commit()
        
        return jsonify({'message': 'Restaurant deleted successfully'}), 200
    except Exception as e:
        logger.error(f"Delete restaurant error: {e}")
        db.session.rollback()
        return jsonify({'error': f'Failed to delete restaurant: {str(e)}'}), 500

@app.route('/api/admin/restaurants/<string:restaurant_id>/subscription', methods=['PUT'])
@admin_required
def extend_subscription(restaurant_id):
    """Admin: Extend or renew restaurant subscription"""
    try:
        restaurant = Restaurant.query.get(restaurant_id)
        if not restaurant:
            return jsonify({'error': 'Restaurant not found'}), 404
        
        # Check if subscription fields exist
        if not hasattr(restaurant, 'subscription_plan_type'):
            return jsonify({'error': 'Subscription feature not available. Please run database migration.'}), 503
        
        data = request.get_json()
        subscription_plan = data.get('subscriptionPlan', 1)  # units
        subscription_plan_type = data.get('subscriptionPlanType', 'month')  # 'day' or 'month'
        
        # If subscription is expired or new, start from now
        # If active, extend from current end date
        if restaurant.subscription_status == 'expired' or not restaurant.subscription_end_date:
            start_date = datetime.now()
        else:
            # Extend from current end date
            start_date = restaurant.subscription_end_date if restaurant.subscription_end_date > datetime.now() else datetime.now()
        
        # Calculate end date based on plan type
        if subscription_plan_type == 'day':
            end_date = start_date + timedelta(days=subscription_plan)
        else:  # month
            end_date = start_date + relativedelta(months=subscription_plan)
        
        restaurant.subscription_plan = subscription_plan
        restaurant.subscription_plan_type = subscription_plan_type
        restaurant.subscription_start_date = datetime.now() if not restaurant.subscription_start_date else restaurant.subscription_start_date
        restaurant.subscription_end_date = end_date
        restaurant.subscription_status = 'active'
        
        db.session.commit()
        
        return jsonify(restaurant.to_dict(include_waiter_login_code=True)), 200
    except AttributeError as e:
        logger.error(f"Extend subscription AttributeError: {e}")
        return jsonify({'error': 'Subscription feature not available. Database migration required.'}), 503
    except Exception as e:
        logger.error(f"Extend subscription error: {e}")
        db.session.rollback()
        return jsonify({'error': 'Failed to extend subscription'}), 500

@app.route('/api/auth/check-subscription', methods=['GET'])
@token_required
def check_subscription():
    """Check if user's restaurant subscription is valid"""
    try:
        user = User.query.get(request.user_id)
        if not user:
            return jsonify({'error': 'User not found'}), 404
        
        # Admin users don't need subscription
        if user.role == 'admin':
            return jsonify({'subscriptionValid': True, 'isAdmin': True}), 200
        
        if not user.restaurant_id:
            return jsonify({'error': 'No restaurant associated'}), 400
        
        restaurant = Restaurant.query.get(user.restaurant_id)
        if not restaurant:
            return jsonify({'error': 'Restaurant not found'}), 404
        
        # Check if subscription fields exist
        if not hasattr(restaurant, 'subscription_end_date'):
            # Migration hasn't run yet - allow access for now
            return jsonify({'subscriptionValid': True, 'isAdmin': False}), 200
        
        # Check if subscription is expired
        now = datetime.now()
        is_expired = False
        days_remaining = 0
        
        if restaurant.subscription_end_date:
            is_expired = restaurant.subscription_end_date < now
            days_remaining = (restaurant.subscription_end_date - now).days if not is_expired else 0
            
            # Update status if expired
            if is_expired and restaurant.subscription_status != 'expired':
                restaurant.subscription_status = 'expired'
                db.session.commit()
        
        return jsonify({
            'subscriptionValid': not is_expired,
            'subscriptionStatus': restaurant.subscription_status,
            'subscriptionEndDate': restaurant.subscription_end_date.isoformat() if restaurant.subscription_end_date else None,
            'daysRemaining': days_remaining,
            'isAdmin': False
        }), 200
        
    except AttributeError as e:
        logger.error(f"Check subscription AttributeError: {e}")
        # If subscription fields don't exist, allow access until migration runs
        return jsonify({'subscriptionValid': True, 'isAdmin': False}), 200
    except Exception as e:
        logger.error(f"Check subscription error: {e}")
        return jsonify({'error': 'Failed to check subscription'}), 500

@app.route('/api/admin/users', methods=['GET'])
@admin_required
def get_all_users():
    """Admin: Get all users"""
    try:
        users = User.query.all()
        return jsonify([u.to_dict() for u in users]), 200
    except Exception as e:
        logger.error(f"Get users error: {e}")
        return jsonify({'error': 'Failed to get users'}), 500

@app.route('/api/admin/users', methods=['POST'])
@admin_required
def create_user():
    """Admin: Create a new user"""
    try:
        data = request.get_json() or {}
        email = str(data.get('email') or '').strip().lower()
        name = str(data.get('name') or '').strip()
        role = data.get('role')
        restaurant_id = data.get('restaurantId')

        if not name:
            return jsonify({'error': 'name is required'}), 400
        if not email:
            return jsonify({'error': 'email is required'}), 400
        if not role:
            return jsonify({'error': 'role is required'}), 400
        
        # Check if email already exists
        existing_user = User.query.filter_by(email=email).first()
        if existing_user:
            return jsonify({'error': 'Email already exists'}), 400

        allowed_roles = {'admin', 'restaurant_owner', 'staff', 'waiter'}
        if role not in allowed_roles:
            return jsonify({'error': 'Invalid role'}), 400
        if role != 'admin' and not restaurant_id:
            return jsonify({'error': 'restaurantId is required for non-admin users'}), 400

        waiter_code = _normalize_waiter_code(data.get('waiterCode'))
        waiter_pin = str(data.get('waiterPIN') or '').strip()

        if role == 'waiter':
            waiter_code_error = _validate_waiter_code(waiter_code, 'waiterCode')
            if waiter_code_error:
                return jsonify({'error': waiter_code_error}), 400
            waiter_pin_error = _validate_waiter_pin(waiter_pin)
            if waiter_pin_error:
                return jsonify({'error': waiter_pin_error}), 400
        
        user_id = str(int(time.time() * 1000))
        new_user = User(
            id=user_id,
            name=name,
            email=email,
            mobile=data.get('mobile'),
            role=role,
            restaurant_id=restaurant_id,
            waiter_code=waiter_code if role == 'waiter' else None,
        )
        
        # Set password (admin provides initial password)
        new_user.set_password(data.get('password', 'password123'))
        if role == 'waiter':
            new_user.set_waiter_pin(waiter_pin)
        
        db.session.add(new_user)
        db.session.commit()
        
        return jsonify(new_user.to_dict()), 201
    except IntegrityError as e:
        logger.error(f"Create user integrity error: {e}")
        db.session.rollback()
        error_text = str(e).lower()
        if 'users.email' in error_text:
            return jsonify({'error': 'Email already exists'}), 400
        if 'uq_users_restaurant_waiter_code' in error_text or 'waiter_code' in error_text:
            return jsonify({'error': 'waiterCode must be unique within the restaurant'}), 400
        return jsonify({'error': 'Failed to create user'}), 400
    except Exception as e:
        logger.error(f"Create user error: {e}")
        db.session.rollback()
        return jsonify({'error': 'Failed to create user'}), 500

@app.route('/api/admin/users/<string:user_id>', methods=['PUT'])
@admin_required
def update_user(user_id):
    """Admin: Update user"""
    try:
        user = User.query.get(user_id)
        if not user:
            return jsonify({'error': 'User not found'}), 404
        
        data = request.get_json() or {}
        
        if 'name' in data:
            user.name = data['name']
        if 'mobile' in data:
            user.mobile = data['mobile']
        if 'isActive' in data:
            user.is_active = data['isActive']
        if 'role' in data:
            allowed_roles = {'admin', 'restaurant_owner', 'staff', 'waiter'}
            if data['role'] not in allowed_roles:
                return jsonify({'error': 'Invalid role'}), 400
            user.role = data['role']
        if 'restaurantId' in data:
            user.restaurant_id = data['restaurantId']
        if 'password' in data and data['password']:
            user.set_password(data['password'])

        role_for_validation = user.role
        waiter_code_in_payload = 'waiterCode' in data
        waiter_pin_in_payload = 'waiterPIN' in data and str(data.get('waiterPIN') or '').strip() != ''
        waiter_code = _normalize_waiter_code(data.get('waiterCode')) if waiter_code_in_payload else user.waiter_code

        if role_for_validation == 'waiter':
            if not user.restaurant_id:
                return jsonify({'error': 'restaurantId is required for waiter users'}), 400

            waiter_code_error = _validate_waiter_code(waiter_code, 'waiterCode')
            if waiter_code_error:
                return jsonify({'error': waiter_code_error}), 400

            user.waiter_code = waiter_code

            if waiter_pin_in_payload:
                waiter_pin_error = _validate_waiter_pin(data.get('waiterPIN'))
                if waiter_pin_error:
                    return jsonify({'error': waiter_pin_error}), 400
                user.set_waiter_pin(str(data.get('waiterPIN')).strip())
        else:
            user.waiter_code = None
            user.waiter_pin_hash = None
        
        db.session.commit()
        
        return jsonify(user.to_dict()), 200
    except IntegrityError as e:
        logger.error(f"Update user integrity error: {e}")
        db.session.rollback()
        return jsonify({'error': 'waiterCode must be unique within the restaurant'}), 400
    except Exception as e:
        logger.error(f"Update user error: {e}")
        db.session.rollback()
        return jsonify({'error': 'Failed to update user'}), 500

@app.route('/api/admin/users/<string:user_id>', methods=['DELETE'])
@admin_required
def delete_user(user_id):
    """Admin: Delete user"""
    try:
        user = User.query.get(user_id)
        if not user:
            return jsonify({'error': 'User not found'}), 404
        
        db.session.delete(user)
        db.session.commit()
        
        return jsonify({'message': 'User deleted successfully'}), 200
    except Exception as e:
        logger.error(f"Delete user error: {e}")
        db.session.rollback()
        return jsonify({'error': 'Failed to delete user'}), 500

# ============= RESTAURANT DATA ROUTES =============

@app.route('/api/tables', methods=['GET'])
@waiter_or_staff_or_owner_required
def get_tables():
    """Get all tables for the current restaurant"""
    try:
        restaurant_id = get_current_user_restaurant()
        if restaurant_id:
            tables = Table.query.filter_by(restaurant_id=restaurant_id).all()
        else:
            # Admin can see all tables
            tables = Table.query.all()
        return jsonify([table.to_dict() for table in tables])
    except Exception as e:
        logger.error(f"Error getting tables: {e}")
        return jsonify({'error': 'Failed to retrieve tables'}), 500

@app.route('/api/tables', methods=['POST'])
@roles_required('admin', 'restaurant_owner', 'staff')
def create_table():
    """Create a new table"""
    try:
        data = request.get_json()
        restaurant_id = get_current_user_restaurant()
        
        # Find the next available serial number
        # First, get all existing serial numbers for this restaurant
        if restaurant_id:
            existing_tables = Table.query.filter_by(restaurant_id=restaurant_id).all()
        else:
            existing_tables = Table.query.all()
        
        # Get all used serial numbers
        used_serial_numbers = set(
            table.serial_number for table in existing_tables 
            if table.serial_number is not None
        )
        
        # Find the smallest available serial number (1, 2, 3...)
        serial_number = 1
        while serial_number in used_serial_numbers:
            serial_number += 1

        qr_token = _generate_qr_token()
        while Table.query.filter_by(qr_token=qr_token).first() is not None:
            qr_token = _generate_qr_token()
        
        new_table = Table(
            id=data.get('id', str(int(time.time() * 1000))),
            name=data['name'],
            serial_number=serial_number,
            seats=data['seats'],
            category=data['category'],
            status=data.get('status', 'available'),
            restaurant_id=restaurant_id,
            qr_token=qr_token,
            qr_enabled=data.get('qrEnabled', True)
        )
        
        db.session.add(new_table)
        db.session.commit()
        
        return jsonify(new_table.to_dict()), 201
    except Exception as e:
        logger.error(f"Error creating table: {e}")
        return jsonify({'error': 'Failed to create table'}), 500

@app.route('/api/tables/<string:table_id>', methods=['PUT'])
@waiter_or_staff_or_owner_required
def update_table(table_id):
    """Update a table"""
    try:
        restaurant_id = get_current_user_restaurant()
        
        if restaurant_id:
            table = Table.query.filter_by(id=table_id, restaurant_id=restaurant_id).first()
        else:
            table = Table.query.get(table_id)
            
        if not table:
            return jsonify({'error': 'Table not found'}), 404
        
        data = request.get_json()
        table.name = data.get('name', table.name)
        table.seats = data.get('seats', table.seats)
        table.category = data.get('category', table.category)
        table.status = data.get('status', table.status)
        if 'qrEnabled' in data:
            table.qr_enabled = bool(data.get('qrEnabled'))
        # Serial number is not updated - it remains permanent once assigned
        
        db.session.commit()
        
        return jsonify(table.to_dict())
    except Exception as e:
        logger.error(f"Error updating table: {e}")
        return jsonify({'error': 'Failed to update table'}), 500

@app.route('/api/tables/<string:table_id>/qr/regenerate', methods=['POST'])
@roles_required('admin', 'restaurant_owner', 'staff')
def regenerate_table_qr(table_id):
    """Regenerate QR token for a table"""
    try:
        restaurant_id = get_current_user_restaurant()

        if restaurant_id:
            table = Table.query.filter_by(id=table_id, restaurant_id=restaurant_id).first()
        else:
            table = Table.query.get(table_id)

        if not table:
            return jsonify({'error': 'Table not found'}), 404

        new_token = _generate_qr_token()
        while Table.query.filter_by(qr_token=new_token).first() is not None:
            new_token = _generate_qr_token()

        table.qr_token = new_token
        table.qr_enabled = True
        db.session.commit()

        return jsonify(table.to_dict()), 200
    except Exception as e:
        logger.error(f"Error regenerating table QR: {e}")
        db.session.rollback()
        return jsonify({'error': 'Failed to regenerate table QR'}), 500

@app.route('/api/tables/<string:table_id>', methods=['DELETE'])
@roles_required('admin', 'restaurant_owner', 'staff')
def delete_table(table_id):
    """Delete a table (serial number will be freed for reuse)"""
    try:
        restaurant_id = get_current_user_restaurant()
        
        if restaurant_id:
            table = Table.query.filter_by(id=table_id, restaurant_id=restaurant_id).first()
        else:
            table = Table.query.get(table_id)
            
        if not table:
            return jsonify({'error': 'Table not found'}), 404
        
        # Delete related QR orders first to satisfy FK constraints
        if restaurant_id:
            QROrder.query.filter_by(table_id=table_id, restaurant_id=restaurant_id).delete()
        else:
            QROrder.query.filter_by(table_id=table_id).delete()

        # When a table is deleted, its serial number becomes available for reuse
        db.session.delete(table)
        db.session.commit()
        
        return jsonify({'message': 'Table deleted successfully'})
    except Exception as e:
        logger.error(f"Error deleting table: {e}")
        return jsonify({'error': 'Failed to delete table'}), 500

@app.route('/api/tables/merge', methods=['POST'])
@waiter_or_staff_or_owner_required
def merge_tables():
    """Merge multiple tables within the same category"""
    try:
        data = request.get_json()
        table_ids = data.get('tableIds', [])
        
        if len(table_ids) < 2:
            return jsonify({'error': 'At least 2 tables required to merge'}), 400
        
        restaurant_id = get_current_user_restaurant()

        # Get all tables to merge
        query = Table.query.filter(Table.id.in_(table_ids))
        if restaurant_id:
            query = query.filter_by(restaurant_id=restaurant_id)
        tables = query.all()
        
        if len(tables) != len(table_ids):
            return jsonify({'error': 'One or more tables not found'}), 404
        
        # Verify all tables are available
        occupied_tables = [t for t in tables if t.status != 'available']
        if occupied_tables:
            return jsonify({'error': 'All tables must be available to merge'}), 400
        
        # Verify all tables are in the same category
        categories = set(t.category for t in tables)
        if len(categories) > 1:
            return jsonify({'error': 'Tables must be in the same category to merge'}), 400
        
        # Use first table as primary (where order will be merged to)
        primary_table = tables[0]
        secondary_tables = tables[1:]
        
        # Update merged_with field for primary table
        merged_table_ids = [t.id for t in secondary_tables]
        primary_table.merged_with = json.dumps(merged_table_ids)
        primary_table.is_merged = True
        # Primary table keeps available status - will change to occupied when order is placed
        
        # Mark secondary tables as merged and set status to 'merged'
        for secondary_table in secondary_tables:
            secondary_table.is_merged = True
            secondary_table.status = 'merged'  # Custom status to indicate merged state
        
        db.session.commit()
        
        return jsonify({
            'message': 'Tables merged successfully',
            'primaryTable': primary_table.to_dict()
        })
    except Exception as e:
        logger.error(f"Error merging tables: {e}")
        db.session.rollback()
        return jsonify({'error': 'Failed to merge tables'}), 500

@app.route('/api/tables/unmerge/<string:table_id>', methods=['POST'])
@waiter_or_staff_or_owner_required
def unmerge_tables(table_id):
    """Unmerge tables after bill completion"""
    try:
        restaurant_id = get_current_user_restaurant()
        if restaurant_id:
            primary_table = Table.query.filter_by(id=table_id, restaurant_id=restaurant_id).first()
        else:
            primary_table = Table.query.get(table_id)
        if not primary_table:
            return jsonify({'error': 'Table not found'}), 404
        
        # Get merged table IDs
        merged_table_ids = json.loads(primary_table.merged_with) if primary_table.merged_with else []
        
        # Reset primary table
        primary_table.merged_with = None
        primary_table.is_merged = False
        primary_table.status = 'available'
        
        # Reset secondary tables
        if merged_table_ids:
            secondary_query = Table.query.filter(Table.id.in_(merged_table_ids))
            if restaurant_id:
                secondary_query = secondary_query.filter_by(restaurant_id=restaurant_id)
            secondary_tables = secondary_query.all()
            for table in secondary_tables:
                table.is_merged = False
                table.status = 'available'  # Reset to available when unmerged
        
        db.session.commit()
        
        return jsonify({'message': 'Tables unmerged successfully'})
    except Exception as e:
        logger.error(f"Error unmerging tables: {e}")
        db.session.rollback()
        return jsonify({'error': 'Failed to unmerge tables'}), 500

@app.route('/api/tables/shift', methods=['POST'])
@waiter_or_staff_or_owner_required
def shift_table():
    """Shift order from one table to another"""
    try:
        data = request.get_json()
        from_table_id = data.get('fromTableId')
        to_table_id = data.get('toTableId')
        
        if not from_table_id or not to_table_id:
            return jsonify({'error': 'Both fromTableId and toTableId are required'}), 400
        
        restaurant_id = get_current_user_restaurant()

        # Get tables
        if restaurant_id:
            from_table = Table.query.filter_by(id=from_table_id, restaurant_id=restaurant_id).first()
            to_table = Table.query.filter_by(id=to_table_id, restaurant_id=restaurant_id).first()
        else:
            from_table = Table.query.get(from_table_id)
            to_table = Table.query.get(to_table_id)
        
        if not from_table or not to_table:
            return jsonify({'error': 'One or more tables not found'}), 404
        
        # Check if destination table is available
        if to_table.status == 'occupied':
            return jsonify({'error': 'Destination table is already occupied'}), 400
        
        # Get order from source table
        if restaurant_id:
            from_order = TableOrder.query.filter_by(table_id=from_table_id, restaurant_id=restaurant_id).first()
        else:
            from_order = TableOrder.query.filter_by(table_id=from_table_id).first()
        if not from_order:
            return jsonify({'error': 'No order found on source table'}), 404
        
        # Update order with new table
        from_order.table_id = to_table_id
        from_order.table_name = to_table.name
        
        # Update table statuses
        from_table.status = 'available'
        to_table.status = 'occupied'
        
        db.session.commit()
        
        return jsonify({
            'message': 'Order shifted successfully',
            'order': from_order.to_dict()
        })
    except Exception as e:
        logger.error(f"Error shifting table: {e}")
        db.session.rollback()
        return jsonify({'error': 'Failed to shift table'}), 500

@app.route('/api/table-categories', methods=['GET'])
@roles_required('admin', 'restaurant_owner', 'staff')
def get_table_categories():
    """Get all table categories for the current restaurant"""
    try:
        restaurant_id = get_current_user_restaurant()
        if restaurant_id:
            categories = TableCategory.query.filter_by(restaurant_id=restaurant_id).all()
        else:
            categories = TableCategory.query.all()
        return jsonify([cat.to_dict() for cat in categories])
    except Exception as e:
        logger.error(f"Error getting table categories: {e}")
        return jsonify({'error': 'Failed to retrieve table categories'}), 500

@app.route('/api/table-categories', methods=['POST'])
@roles_required('admin', 'restaurant_owner', 'staff')
def create_table_category():
    """Create a new table category"""
    try:
        data = request.get_json()
        restaurant_id = get_current_user_restaurant()
        
        new_cat = TableCategory(
            id=str(int(time.time() * 1000)),
            name=data['name'],
            restaurant_id=restaurant_id
        )
        db.session.add(new_cat)
        db.session.commit()
        return jsonify(new_cat.to_dict()), 201
    except Exception as e:
        logger.error(f"Error creating table category: {e}")
        return jsonify({'error': 'Failed to create table category'}), 500

@app.route('/api/table-categories/<string:category_id>', methods=['DELETE'])
@roles_required('admin', 'restaurant_owner', 'staff')
def delete_table_category(category_id):
    """Delete a table category"""
    try:
        cat = TableCategory.query.get(category_id)
        if not cat:
            return jsonify({'error': 'Table category not found'}), 404
        
        db.session.delete(cat)
        db.session.commit()
        return jsonify({'message': 'Table category deleted successfully'})
    except Exception as e:
        logger.error(f"Error deleting table category: {e}")
        return jsonify({'error': 'Failed to delete table category'}), 500


# ============= PUBLIC QR ORDERING API =============

@app.route('/api/public/qr/bootstrap', methods=['GET'])
def public_qr_bootstrap():
    """Bootstrap public QR ordering context for a table token"""
    try:
        token = (request.args.get('token') or '').strip()
        if not token:
            return jsonify({'error': 'QR token is required'}), 400

        table = Table.query.filter_by(qr_token=token, qr_enabled=True).first()
        if not table:
            return jsonify({'error': 'Invalid or disabled QR token'}), 404

        if table.restaurant_id:
            menu_items = MenuItem.query.filter_by(
                restaurant_id=table.restaurant_id,
                is_available=True
            ).all()
            categories = Category.query.filter_by(restaurant_id=table.restaurant_id).all()
            restaurant = Restaurant.query.get(table.restaurant_id)
            settings = RestaurantSettings.query.filter_by(restaurant_id=table.restaurant_id).first()
        else:
            menu_items = MenuItem.query.filter_by(is_available=True).all()
            categories = Category.query.all()
            restaurant = None
            settings = RestaurantSettings.query.first()

        return jsonify({
            'table': {
                'id': table.id,
                'name': table.name,
                'serialNumber': table.serial_number,
                'category': table.category,
            },
            'restaurant': {
                'id': restaurant.id if restaurant else None,
                'name': (settings.restaurant_name if settings else None) or (restaurant.name if restaurant else 'Restaurant'),
                'currency': (settings.currency if settings else None) or (restaurant.currency if restaurant else 'INR'),
                'taxRate': (settings.tax_rate if settings else None) or (restaurant.tax_rate if restaurant else 0.0),
                'address': settings.address if settings else (restaurant.address if restaurant else None),
                'phone': settings.phone if settings else (restaurant.phone if restaurant else None),
            },
            'categories': [category.to_dict() for category in categories],
            'menuItems': [item.to_dict() for item in menu_items],
        }), 200
    except Exception as e:
        logger.error(f"Error bootstrapping public QR order: {e}")
        return jsonify({'error': 'Failed to load QR ordering context'}), 500


@app.route('/api/public/qr/orders', methods=['POST'])
def create_public_qr_order():
    """Create a pending QR order from a public customer flow"""
    try:
        data = request.get_json() or {}
        token = (data.get('token') or '').strip()
        request_items = data.get('items') or []

        if not token:
            return jsonify({'error': 'QR token is required'}), 400
        if not isinstance(request_items, list) or len(request_items) == 0:
            return jsonify({'error': 'At least one item is required'}), 400

        table = Table.query.filter_by(qr_token=token, qr_enabled=True).first()
        if not table:
            return jsonify({'error': 'Invalid or disabled QR token'}), 404

        order_items = []
        for item in request_items:
            item_id = (item.get('itemId') or '').strip()
            quantity = item.get('quantity', 0)
            special_instructions = item.get('specialInstructions')

            if not item_id:
                return jsonify({'error': 'Each item must include itemId'}), 400

            try:
                quantity = int(quantity)
            except Exception:
                return jsonify({'error': 'Quantity must be a valid number'}), 400

            if quantity < QR_ORDER_MIN_QTY or quantity > QR_ORDER_MAX_QTY:
                return jsonify({'error': f'Quantity must be between {QR_ORDER_MIN_QTY} and {QR_ORDER_MAX_QTY}'}), 400

            if special_instructions is not None:
                if not isinstance(special_instructions, str):
                    return jsonify({'error': 'specialInstructions must be a string'}), 400
                special_instructions = special_instructions.strip()
                if len(special_instructions) > MAX_SPECIAL_INSTRUCTION_LENGTH:
                    return jsonify({'error': f'specialInstructions exceeds {MAX_SPECIAL_INSTRUCTION_LENGTH} characters'}), 400

            if table.restaurant_id:
                menu_item = MenuItem.query.filter_by(
                    id=item_id,
                    restaurant_id=table.restaurant_id,
                    is_available=True
                ).first()
            else:
                menu_item = MenuItem.query.filter_by(
                    id=item_id,
                    is_available=True
                ).first()

            if not menu_item:
                return jsonify({'error': f'Item not available: {item_id}'}), 400

            order_items.append({
                'id': menu_item.id,
                'name': menu_item.name,
                'price': menu_item.price,
                'category': menu_item.category,
                'department': menu_item.department,
                'quantity': quantity,
                'specialInstructions': special_instructions or '',
                'sentToKitchen': False,
                'orderSource': 'qr_ordering'
            })

        normalized_items = _merge_order_items([], order_items, default_order_source='qr_ordering')

        qr_order = QROrder(
            id=str(uuid.uuid4()),
            restaurant_id=table.restaurant_id,
            table_id=table.id,
            table_name=table.name,
            items=json.dumps(normalized_items),
            status='pending',
            order_source='qr_ordering'
        )

        db.session.add(qr_order)
        db.session.commit()

        return jsonify({
            'orderId': qr_order.id,
            'status': qr_order.status,
            'createdAt': qr_order.created_at.isoformat()
        }), 201
    except Exception as e:
        logger.error(f"Error creating public QR order: {e}")
        db.session.rollback()
        return jsonify({'error': 'Failed to create QR order'}), 500


@app.route('/api/public/qr/orders', methods=['GET'])
def get_public_qr_orders():
    """Get recent public QR orders for a table token"""
    try:
        token = (request.args.get('token') or '').strip()
        if not token:
            return jsonify({'error': 'QR token is required'}), 400

        table = Table.query.filter_by(qr_token=token, qr_enabled=True).first()
        if not table:
            return jsonify({'error': 'Invalid or disabled QR token'}), 404

        orders = (
            QROrder.query
            .filter_by(table_id=table.id)
            .filter(QROrder.status.in_(['pending', 'accepted']))
            .order_by(QROrder.created_at.desc())
            .limit(QR_PUBLIC_HISTORY_LIMIT)
            .all()
        )

        return jsonify([order.to_dict() for order in orders]), 200
    except Exception as e:
        logger.error(f"Error getting public QR orders: {e}")
        return jsonify({'error': 'Failed to fetch QR orders'}), 500


@app.route('/api/public/qr/orders/<string:order_id>', methods=['GET'])
def get_public_qr_order_status(order_id):
    """Get public status of a QR order by order_id + table token"""
    try:
        token = (request.args.get('token') or '').strip()
        if not token:
            return jsonify({'error': 'QR token is required'}), 400

        table = Table.query.filter_by(qr_token=token, qr_enabled=True).first()
        if not table:
            return jsonify({'error': 'Invalid or disabled QR token'}), 404

        qr_order = QROrder.query.filter_by(id=order_id, table_id=table.id).first()
        if not qr_order:
            return jsonify({'error': 'QR order not found'}), 404

        return jsonify({
            'orderId': qr_order.id,
            'status': qr_order.status,
            'rejectionReasonCode': qr_order.rejection_reason_code,
            'rejectionReasonText': qr_order.rejection_reason_text,
            'createdAt': qr_order.created_at.isoformat(),
            'reviewedAt': qr_order.reviewed_at.isoformat() if qr_order.reviewed_at else None
        }), 200
    except Exception as e:
        logger.error(f"Error getting public QR order status: {e}")
        return jsonify({'error': 'Failed to fetch QR order status'}), 500


# ============= STAFF QR ORDERING API =============

@app.route('/api/qr-orders', methods=['GET'])
@waiter_or_staff_or_owner_required
def get_qr_orders():
    """Get QR orders for staff review"""
    try:
        restaurant_id = get_current_user_restaurant()

        query = QROrder.query
        if restaurant_id:
            query = query.filter_by(restaurant_id=restaurant_id)

        status_filter = (request.args.get('status') or '').strip().lower()
        table_id_filter = (request.args.get('tableId') or '').strip()
        date_from = (request.args.get('dateFrom') or '').strip()
        date_to = (request.args.get('dateTo') or '').strip()

        if status_filter:
            if status_filter not in QR_ALLOWED_STATUSES:
                return jsonify({'error': f'Invalid status filter. Allowed: {", ".join(sorted(QR_ALLOWED_STATUSES))}'}), 400
            query = query.filter_by(status=status_filter)

        if table_id_filter:
            query = query.filter_by(table_id=table_id_filter)

        if date_from:
            try:
                from_dt = datetime.fromisoformat(date_from.replace('Z', '+00:00'))
            except Exception:
                return jsonify({'error': 'Invalid dateFrom format'}), 400
            query = query.filter(QROrder.created_at >= from_dt)

        if date_to:
            try:
                to_dt = datetime.fromisoformat(date_to.replace('Z', '+00:00'))
            except Exception:
                return jsonify({'error': 'Invalid dateTo format'}), 400
            query = query.filter(QROrder.created_at <= to_dt)

        orders = query.order_by(QROrder.created_at.desc()).all()
        return jsonify([order.to_dict() for order in orders]), 200
    except Exception as e:
        logger.error(f"Error getting QR orders: {e}")
        return jsonify({'error': 'Failed to fetch QR orders'}), 500


@app.route('/api/qr-orders/<string:order_id>/decision', methods=['POST'])
@waiter_or_staff_or_owner_required
def decide_qr_order(order_id):
    """Accept or reject a pending QR order"""
    try:
        restaurant_id = get_current_user_restaurant()
        if restaurant_id:
            qr_order = QROrder.query.filter_by(id=order_id, restaurant_id=restaurant_id).first()
        else:
            qr_order = QROrder.query.filter_by(id=order_id).first()

        if not qr_order:
            return jsonify({'error': 'QR order not found'}), 404

        if qr_order.status != 'pending':
            return jsonify({'error': 'QR order is already reviewed'}), 400

        data = request.get_json() or {}
        action = (data.get('action') or '').strip().lower()
        if action not in {'accept', 'reject'}:
            return jsonify({'error': 'action must be accept or reject'}), 400

        now = datetime.now()

        if action == 'reject':
            reason_code = (data.get('reasonCode') or '').strip().upper()
            reason_text = (data.get('reasonText') or '').strip()
            if not reason_code:
                return jsonify({'error': 'reasonCode is required for rejection'}), 400
            if reason_code == 'OTHER' and not reason_text:
                return jsonify({'error': 'reasonText is required when reasonCode is OTHER'}), 400
            if len(reason_text) > MAX_SPECIAL_INSTRUCTION_LENGTH:
                return jsonify({'error': f'reasonText exceeds {MAX_SPECIAL_INSTRUCTION_LENGTH} characters'}), 400

            qr_order.status = 'rejected'
            qr_order.rejection_reason_code = reason_code
            qr_order.rejection_reason_text = reason_text or None
            qr_order.reviewed_at = now
            qr_order.reviewed_by_user_id = request.user_id

            db.session.commit()
            return jsonify(qr_order.to_dict()), 200

        # Accept flow
        if restaurant_id:
            table = Table.query.filter_by(id=qr_order.table_id, restaurant_id=restaurant_id).first()
            table_order = TableOrder.query.filter_by(table_id=qr_order.table_id, restaurant_id=restaurant_id).first()
        else:
            table = Table.query.get(qr_order.table_id)
            table_order = TableOrder.query.filter_by(table_id=qr_order.table_id).first()

        if not table:
            return jsonify({'error': 'Table not found for this QR order'}), 404

        qr_items = json.loads(qr_order.items) if qr_order.items else []

        if not table_order:
            table_order = TableOrder(
                table_id=table.id,
                table_name=table.name,
                items=json.dumps(_merge_order_items([], qr_items, default_order_source='qr_ordering')),
                start_time=now,
                restaurant_id=table.restaurant_id
            )
            db.session.add(table_order)
        else:
            existing_items = json.loads(table_order.items) if table_order.items else []
            merged_items = _merge_order_items(existing_items, qr_items, default_order_source='qr_ordering')
            table_order.items = json.dumps(merged_items)
            table_order.table_name = table.name

        table.status = 'occupied'

        qr_order.status = 'accepted'
        qr_order.rejection_reason_code = None
        qr_order.rejection_reason_text = None
        qr_order.reviewed_at = now
        qr_order.reviewed_by_user_id = request.user_id

        db.session.commit()
        return jsonify(qr_order.to_dict()), 200
    except Exception as e:
        logger.error(f"Error deciding QR order: {e}")
        db.session.rollback()
        return jsonify({'error': 'Failed to process QR order decision'}), 500

@app.route('/api/orders', methods=['GET'])
@roles_required('admin', 'restaurant_owner', 'staff')
def get_orders():
    """Get all orders for the current restaurant"""
    try:
        restaurant_id = get_current_user_restaurant()
        if restaurant_id:
            orders = TableOrder.query.filter_by(restaurant_id=restaurant_id).all()
        else:
            orders = TableOrder.query.all()
        return jsonify([order.to_dict() for order in orders])
    except Exception as e:
        logger.error(f"Error getting orders: {e}")
        return jsonify({'error': 'Failed to retrieve orders'}), 500

@app.route('/api/orders/table/<string:table_id>', methods=['GET'])
@waiter_or_staff_or_owner_required
def get_table_order(table_id):
    """Get order for a specific table"""
    try:
        restaurant_id = get_current_user_restaurant()
        if restaurant_id:
            order = TableOrder.query.filter_by(table_id=table_id, restaurant_id=restaurant_id).first()
        else:
            order = TableOrder.query.filter_by(table_id=table_id).first()
        if order:
            return jsonify(order.to_dict())
        return jsonify(None)
    except Exception as e:
        logger.error(f"Error getting table order: {e}")
        return jsonify({'error': 'Failed to retrieve table order'}), 500

@app.route('/api/orders/table/<string:table_id>', methods=['POST'])
@waiter_or_staff_or_owner_required
def add_items_to_table(table_id):
    """Add items to a table order"""
    try:
        data = request.get_json()
        restaurant_id = get_current_user_restaurant()
        
        if restaurant_id:
            table = Table.query.filter_by(id=table_id, restaurant_id=restaurant_id).first()
        else:
            table = Table.query.get(table_id)

        if not table:
            return jsonify({'error': 'Table not found'}), 404

        # Check if order exists for this table
        if restaurant_id:
            order = TableOrder.query.filter_by(table_id=table_id, restaurant_id=restaurant_id).first()
        else:
            order = TableOrder.query.filter_by(table_id=table_id).first()
        
        if not order:
            # Create new order
            order = TableOrder(
                table_id=table_id,
                table_name=table.name,
                items=json.dumps(_merge_order_items([], data['items'])),
                start_time=datetime.now(),
                restaurant_id=restaurant_id
            )
            db.session.add(order)
            
            # Update table status
            if table:
                table.status = 'occupied'
        else:
            # Update existing order
            existing_items = json.loads(order.items) if order.items else []
            new_items = data['items']

            merged_items = _merge_order_items(existing_items, new_items)
            order.items = json.dumps(merged_items)
            
            # Update table status
            if table:
                table.status = 'occupied'
        
        db.session.commit()
        
        return jsonify(order.to_dict())
    except Exception as e:
        logger.error(f"Error adding items to table: {e}")
        return jsonify({'error': 'Failed to add items to table'}), 500

@app.route('/api/orders/table/<string:table_id>/sent', methods=['POST'])
@waiter_or_staff_or_owner_required
def mark_items_as_sent(table_id):
    """Mark all items in an order as sent to kitchen"""
    try:
        restaurant_id = get_current_user_restaurant()
        if restaurant_id:
            order = TableOrder.query.filter_by(table_id=table_id, restaurant_id=restaurant_id).first()
        else:
            order = TableOrder.query.filter_by(table_id=table_id).first()
        if not order:
            return jsonify({'error': 'Order not found'}), 404
        
        items = json.loads(order.items) if order.items else []
        for item in items:
            item['sentToKitchen'] = True
        
        order.items = json.dumps(items)
        db.session.commit()
        
        return jsonify(order.to_dict())
    except Exception as e:
        logger.error(f"Error marking items as sent: {e}")
        return jsonify({'error': 'Failed to mark items as sent'}), 500

@app.route('/api/orders/table/<string:table_id>/complete', methods=['POST'])
@roles_required('admin', 'restaurant_owner', 'staff')
def complete_table_order(table_id):
    """Complete an order and remove it"""
    try:
        restaurant_id = get_current_user_restaurant()
        if restaurant_id:
            order = TableOrder.query.filter_by(table_id=table_id, restaurant_id=restaurant_id).first()
            table = Table.query.filter_by(id=table_id, restaurant_id=restaurant_id).first()
        else:
            order = TableOrder.query.filter_by(table_id=table_id).first()
            table = Table.query.get(table_id)

        if order:
            db.session.delete(order)
        
        # Update table status
        if table:
            table.status = 'available'
        
        db.session.commit()
        
        return jsonify({'message': 'Order completed successfully'})
    except Exception as e:
        logger.error(f"Error completing table order: {e}")
        return jsonify({'error': 'Failed to complete order'}), 500

@app.route('/api/invoices', methods=['GET'])
@roles_required('admin', 'restaurant_owner', 'staff')
def get_invoices():
    """Get all invoices for the current restaurant"""
    try:
        restaurant_id = get_current_user_restaurant()
        if restaurant_id:
            invoices = Invoice.query.filter_by(restaurant_id=restaurant_id).all()
        else:
            invoices = Invoice.query.all()
        return jsonify([invoice.to_dict() for invoice in invoices])
    except Exception as e:
        logger.error(f"Error getting invoices: {e}")
        return jsonify({'error': 'Failed to retrieve invoices'}), 500

@app.route('/api/invoices', methods=['POST'])
@roles_required('admin', 'restaurant_owner', 'staff')
def add_invoice():
    """Add a new invoice"""
    try:
        data = request.get_json()
        restaurant_id = get_current_user_restaurant()
        
        new_invoice = Invoice(
            id=data.get('id', str(int(time.time() * 1000))),  # Generate ID if not provided
            bill_number=data['billNumber'],
            order_type=data['orderType'],
            table_name=data.get('tableName'),
            items=json.dumps(data['items']),
            subtotal=data['subtotal'],
            tax=data['tax'],
            total=data['total'],
            timestamp=datetime.fromisoformat(data['timestamp'].replace('Z', '+00:00')),
            restaurant_id=restaurant_id
        )
        
        db.session.add(new_invoice)
        db.session.commit()
        
        return jsonify(new_invoice.to_dict()), 201
    except Exception as e:
        logger.error(f"Error adding invoice: {e}")
        return jsonify({'error': 'Failed to add invoice'}), 500

@app.route('/api/config/kot', methods=['GET'])
@roles_required('admin', 'restaurant_owner', 'staff')
def get_kot_config():
    """Get KOT configuration for the current restaurant"""
    try:
        restaurant_id = get_current_user_restaurant()
        
        if restaurant_id:
            config = KOTConfig.query.filter_by(restaurant_id=restaurant_id).first()
        else:
            config = KOTConfig.query.first()
            
        if not config:
            # Create default config
            config = KOTConfig(
                print_by_department=False,
                number_of_copies=1,
                restaurant_id=restaurant_id
            )
            db.session.add(config)
            db.session.commit()
        
        return jsonify(config.to_dict())
    except Exception as e:
        logger.error(f"Error getting KOT config: {e}")
        return jsonify({'error': 'Failed to retrieve KOT configuration'}), 500

@app.route('/api/config/kot', methods=['PUT'])
@roles_required('admin', 'restaurant_owner', 'staff')
def update_kot_config():
    """Update KOT configuration for the current restaurant"""
    try:
        restaurant_id = get_current_user_restaurant()
        
        if restaurant_id:
            config = KOTConfig.query.filter_by(restaurant_id=restaurant_id).first()
        else:
            config = KOTConfig.query.first()
            
        if not config:
            config = KOTConfig(restaurant_id=restaurant_id)
            db.session.add(config)
        
        data = request.get_json()
        config.print_by_department = data.get('printByDepartment', config.print_by_department)
        config.number_of_copies = data.get('numberOfCopies', config.number_of_copies)
        config.selected_printer = data.get('selectedPrinter', config.selected_printer)
        config.paper_size = data.get('paperSize', config.paper_size)
        config.format_type = data.get('formatType', config.format_type)
        
        db.session.commit()
        
        return jsonify(config.to_dict())
    except Exception as e:
        logger.error(f"Error updating KOT config: {e}")
        return jsonify({'error': 'Failed to update KOT configuration'}), 500

@app.route('/api/config/bill', methods=['GET'])
@roles_required('admin', 'restaurant_owner', 'staff')
def get_bill_config():
    """Get bill configuration for the current restaurant"""
    try:
        restaurant_id = get_current_user_restaurant()
        
        if restaurant_id:
            config = BillConfig.query.filter_by(restaurant_id=restaurant_id).first()
        else:
            config = BillConfig.query.first()
            
        if not config:
            # Create default config
            config = BillConfig(
                auto_print_dine_in=False,
                auto_print_takeaway=False,
                restaurant_id=restaurant_id
            )
            db.session.add(config)
            db.session.commit()
        
        return jsonify(config.to_dict())
    except Exception as e:
        logger.error(f"Error getting bill config: {e}")
        return jsonify({'error': 'Failed to retrieve bill configuration'}), 500

@app.route('/api/config/bill', methods=['PUT'])
@roles_required('admin', 'restaurant_owner', 'staff')
def update_bill_config():
    """Update bill configuration for the current restaurant"""
    try:
        restaurant_id = get_current_user_restaurant()
        
        if restaurant_id:
            config = BillConfig.query.filter_by(restaurant_id=restaurant_id).first()
        else:
            config = BillConfig.query.first()
            
        if not config:
            config = BillConfig(restaurant_id=restaurant_id)
            db.session.add(config)
        
        data = request.get_json()
        config.auto_print_dine_in = data.get('autoPrintDineIn', config.auto_print_dine_in)
        config.auto_print_takeaway = data.get('autoPrintTakeaway', config.auto_print_takeaway)
        config.selected_printer = data.get('selectedPrinter', config.selected_printer)
        config.paper_size = data.get('paperSize', config.paper_size)
        config.format_type = data.get('formatType', config.format_type)
        config.display_logo_in_header = data.get('displayLogoInHeader', config.display_logo_in_header)
        
        # Handle logo path if provided
        if 'logoPath' in data:
            config.logo_path = data.get('logoPath')
        
        db.session.commit()
        
        return jsonify(config.to_dict())
    except Exception as e:
        logger.error(f"Error updating bill config: {e}")
        return jsonify({'error': 'Failed to update bill configuration'}), 500

@app.route('/api/config/bill/logo', methods=['POST'])
@roles_required('admin', 'restaurant_owner', 'staff')
def upload_logo():
    """Upload logo image for bills"""
    try:
        data = request.get_json()
        
        if not data or 'image' not in data:
            return jsonify({'error': 'No image data provided'}), 400
        
        # Extract base64 image data
        image_data = data['image']
        
        # Remove data URL prefix if present (e.g., "data:image/png;base64,")
        if ',' in image_data:
            image_data = image_data.split(',')[1]
        
        # Decode base64 image
        try:
            image_bytes = base64.b64decode(image_data)
        except Exception as e:
            return jsonify({'error': f'Invalid image data: {str(e)}'}), 400
        
        # Create uploads directory if it doesn't exist
        uploads_dir = _uploads_subdir_path('logos')
        
        # Generate unique filename
        filename = f"logo_{int(time.time() * 1000)}.png"
        filepath = os.path.join(uploads_dir, filename)
        
        # Save image file
        with open(filepath, 'wb') as f:
            f.write(image_bytes)
        
        # Store relative path in database
        relative_path = f"uploads/logos/{filename}"
        
        # Update bill config with logo path
        restaurant_id = get_current_user_restaurant()
        if restaurant_id:
            config = BillConfig.query.filter_by(restaurant_id=restaurant_id).first()
        else:
            config = BillConfig.query.first()
        
        if not config:
            config = BillConfig(restaurant_id=restaurant_id)
            db.session.add(config)
        
        config.logo_path = relative_path
        db.session.commit()
        
        return jsonify({
            'message': 'Logo uploaded successfully',
            'logoPath': relative_path
        }), 200
        
    except Exception as e:
        logger.error(f"Error uploading logo: {e}")
        return jsonify({'error': 'Failed to upload logo'}), 500

@app.route('/api/config/bill/logo', methods=['GET'])
@roles_required('admin', 'restaurant_owner', 'staff')
def get_logo():
    """Get logo image for bills"""
    try:
        restaurant_id = get_current_user_restaurant()
        if restaurant_id:
            config = BillConfig.query.filter_by(restaurant_id=restaurant_id).first()
        else:
            config = BillConfig.query.first()
        
        if not config or not config.logo_path:
            return jsonify({'logoPath': None, 'logoData': None}), 200
        
        # Get absolute path
        logo_path = _resolve_upload_full_path(config.logo_path)
        
        if not os.path.exists(logo_path):
            return jsonify({'logoPath': None, 'logoData': None}), 200
        
        # Read and encode image as base64
        with open(logo_path, 'rb') as f:
            image_data = base64.b64encode(f.read()).decode('utf-8')
        
        return jsonify({
            'logoPath': config.logo_path,
            'logoData': f"data:image/png;base64,{image_data}"
        }), 200
        
    except Exception as e:
        logger.error(f"Error getting logo: {e}")
        return jsonify({'error': 'Failed to get logo'}), 500

# Menu Item API
@app.route('/api/menu-items', methods=['GET'])
@waiter_or_staff_or_owner_required
def get_menu_items():
    """Get all menu items for the current restaurant"""
    try:
        restaurant_id = get_current_user_restaurant()
        if restaurant_id:
            items = MenuItem.query.filter_by(restaurant_id=restaurant_id).all()
        else:
            items = MenuItem.query.all()

        response_items = []
        updated_items = False

        for item in items:
            image_url = item.image_url

            # Graceful handling for legacy file-based image URLs.
            if image_url and not _is_external_or_embedded_image_url(image_url):
                try:
                    full_path = _resolve_upload_full_path(image_url, default_subdir='menu_items')
                except ValueError:
                    full_path = None

                if full_path and os.path.exists(full_path):
                    if MENU_IMAGE_INLINE_STORAGE:
                        try:
                            with open(full_path, 'rb') as f:
                                image_bytes = f.read()
                            inline_url = _save_menu_item_image_from_bytes(image_bytes)
                            item.image_url = inline_url
                            image_url = inline_url
                            updated_items = True
                        except Exception as inline_error:
                            logger.warning(f"Failed to inline menu image for item {item.id}: {inline_error}")
                else:
                    # Prevent broken image backgrounds in UI when file is missing.
                    image_url = None

            item_payload = item.to_dict()
            item_payload['imageUrl'] = image_url
            response_items.append(item_payload)

        if updated_items:
            try:
                db.session.commit()
            except Exception as commit_error:
                db.session.rollback()
                logger.warning(f"Failed to persist inlined menu images: {commit_error}")

        return jsonify(response_items)
    except Exception as e:
        logger.error(f"Error getting menu items: {e}")
        return jsonify({'error': 'Failed to retrieve menu items'}), 500

@app.route('/api/menu-items/upload-image', methods=['POST'])
@roles_required('admin', 'restaurant_owner', 'staff')
def upload_menu_item_image():
    """Upload image for menu item"""
    try:
        data = request.get_json()
        
        if not data or 'image' not in data:
            return jsonify({'error': 'No image data provided'}), 400
        
        image_data = data['image']
        if ',' in image_data:
            image_data = image_data.split(',')[1]
        try:
            image_bytes = base64.b64decode(image_data)
        except Exception as e:
            return jsonify({'error': f'Invalid image data: {str(e)}'}), 400
        try:
            stored_image_ref = _save_menu_item_image_from_bytes(image_bytes)
        except ValueError as e:
            return jsonify({'error': str(e)}), 400
        except Exception as e:
            logger.error(f"Error processing menu item image: {e}")
            return jsonify({'error': 'Failed to process image'}), 500
        
        return jsonify({
            'message': 'Image uploaded successfully',
            'imagePath': stored_image_ref
        }), 200
        
    except Exception as e:
        logger.error(f"Error uploading menu item image: {e}")
        return jsonify({'error': 'Failed to upload image'}), 500

@app.route('/api/menu-items/image/<path:image_path>', methods=['GET'])
def get_menu_item_image(image_path):
    """Get menu item image"""
    try:
        full_path = _resolve_upload_full_path(image_path, default_subdir='menu_items')
        
        if not os.path.exists(full_path):
            return jsonify({'error': 'Image file not found'}), 404
        
        # Read and encode image as base64
        with open(full_path, 'rb') as f:
            image_data = base64.b64encode(f.read()).decode('utf-8')
        
        # Determine image type from file extension
        ext = os.path.splitext(image_path)[1].lower()
        mime_type = 'image/png'
        if ext in ['.jpg', '.jpeg']:
            mime_type = 'image/jpeg'
        elif ext == '.webp':
            mime_type = 'image/webp'
        
        return jsonify({
            'imageData': f"data:{mime_type};base64,{image_data}"
        }), 200
        
    except Exception as e:
        logger.error(f"Error getting menu item image: {e}")
        return jsonify({'error': 'Failed to get image'}), 500

@app.route('/api/menu-items', methods=['POST'])
@roles_required('admin', 'restaurant_owner', 'staff')
def create_menu_item():
    """Create a new menu item"""
    try:
        data = request.get_json()
        restaurant_id = get_current_user_restaurant()
        
        # Check if product_code already exists for this restaurant
        if restaurant_id:
            existing = MenuItem.query.filter_by(product_code=data['productCode'], restaurant_id=restaurant_id).first()
        else:
            existing = MenuItem.query.filter_by(product_code=data['productCode']).first()
            
        if existing:
            return jsonify({'error': 'Product code already exists'}), 400
        
        new_item = MenuItem(
            id=data.get('id', str(int(time.time() * 1000))),
            name=data['name'],
            product_code=data['productCode'],
            price=data['price'],
            category=data['category'],
            department=data['department'],
            description=data.get('description', ''),
            restaurant_id=restaurant_id,
            image_url=data.get('imageUrl'),
            is_available=data.get('isAvailable', True)
        )
        
        db.session.add(new_item)
        db.session.commit()
        
        return jsonify(new_item.to_dict()), 201
    except Exception as e:
        logger.error(f"Error creating menu item: {e}")
        return jsonify({'error': 'Failed to create menu item'}), 500

@app.route('/api/menu-items/<string:item_id>', methods=['PUT'])
@roles_required('admin', 'restaurant_owner', 'staff')
def update_menu_item(item_id):
    """Update a menu item"""
    try:
        restaurant_id = get_current_user_restaurant()
        
        if restaurant_id:
            item = MenuItem.query.filter_by(id=item_id, restaurant_id=restaurant_id).first()
        else:
            item = MenuItem.query.get(item_id)
            
        if not item:
            return jsonify({'error': 'Menu item not found'}), 404
        
        data = request.get_json()
        
        # Check if product_code is being changed and if new code already exists
        if 'productCode' in data and data['productCode'] != item.product_code:
            if restaurant_id:
                existing = MenuItem.query.filter_by(product_code=data['productCode'], restaurant_id=restaurant_id).first()
            else:
                existing = MenuItem.query.filter_by(product_code=data['productCode']).first()
                
            if existing:
                return jsonify({'error': 'Product code already exists'}), 400
            item.product_code = data['productCode']
        
        item.name = data.get('name', item.name)
        item.price = data.get('price', item.price)
        item.category = data.get('category', item.category)
        item.department = data.get('department', item.department)
        item.description = data.get('description', item.description)
        if 'isAvailable' in data:
            item.is_available = bool(data.get('isAvailable'))
        
        # Update image_url if provided
        if 'imageUrl' in data:
            item.image_url = data.get('imageUrl')
        
        db.session.commit()
        
        return jsonify(item.to_dict())
    except Exception as e:
        logger.error(f"Error updating menu item: {e}")
        return jsonify({'error': 'Failed to update menu item'}), 500

@app.route('/api/menu-items/<string:item_id>/availability', methods=['PATCH'])
@roles_required('admin', 'restaurant_owner', 'staff')
def update_menu_item_availability(item_id):
    """Update availability for a menu item"""
    try:
        restaurant_id = get_current_user_restaurant()
        if restaurant_id:
            item = MenuItem.query.filter_by(id=item_id, restaurant_id=restaurant_id).first()
        else:
            item = MenuItem.query.get(item_id)

        if not item:
            return jsonify({'error': 'Menu item not found'}), 404

        data = request.get_json() or {}
        if 'isAvailable' not in data:
            return jsonify({'error': 'isAvailable is required'}), 400

        item.is_available = bool(data.get('isAvailable'))
        db.session.commit()

        return jsonify(item.to_dict()), 200
    except Exception as e:
        logger.error(f"Error updating menu item availability: {e}")
        db.session.rollback()
        return jsonify({'error': 'Failed to update menu item availability'}), 500

@app.route('/api/menu-items/<string:item_id>', methods=['DELETE'])
@roles_required('admin', 'restaurant_owner', 'staff')
def delete_menu_item(item_id):
    """Delete a menu item"""
    try:
        restaurant_id = get_current_user_restaurant()
        
        if restaurant_id:
            item = MenuItem.query.filter_by(id=item_id, restaurant_id=restaurant_id).first()
        else:
            item = MenuItem.query.get(item_id)
            
        if not item:
            return jsonify({'error': 'Menu item not found'}), 404
        
        db.session.delete(item)
        db.session.commit()
        
        return jsonify({'message': 'Menu item deleted successfully'})
    except Exception as e:
        logger.error(f"Error deleting menu item: {e}")
        return jsonify({'error': 'Failed to delete menu item'}), 500

# ============= TODAY'S SPECIALS API =============

@app.route('/api/menu-items/<string:item_id>/toggle-special', methods=['PATCH'])
@roles_required('admin', 'restaurant_owner', 'staff')
def toggle_menu_item_special(item_id):
    """Toggle the is_special flag for a menu item"""
    try:
        restaurant_id = get_current_user_restaurant()
        
        if restaurant_id:
            item = MenuItem.query.filter_by(id=item_id, restaurant_id=restaurant_id).first()
        else:
            item = MenuItem.query.get(item_id)
            
        if not item:
            return jsonify({'error': 'Menu item not found'}), 404
        
        # Toggle the is_special flag
        item.is_special = not item.is_special
        db.session.commit()
        
        return jsonify(item.to_dict()), 200
    except Exception as e:
        logger.error(f"Error toggling menu item special: {e}")
        return jsonify({'error': 'Failed to toggle special status'}), 500

@app.route('/api/menu-items/specials', methods=['GET'])
@roles_required('admin', 'restaurant_owner', 'staff')
def get_special_menu_items():
    """Get all menu items marked as specials for the current restaurant"""
    try:
        restaurant_id = get_current_user_restaurant()
        
        if restaurant_id:
            items = MenuItem.query.filter_by(restaurant_id=restaurant_id, is_special=True).all()
        else:
            items = MenuItem.query.filter_by(is_special=True).all()
            
        return jsonify([item.to_dict() for item in items]), 200
    except Exception as e:
        logger.error(f"Error getting special menu items: {e}")
        return jsonify({'error': 'Failed to retrieve special items'}), 500

# ============= HAPPY HOURS API =============

@app.route('/api/happy-hours', methods=['GET'])
@roles_required('admin', 'restaurant_owner', 'staff')
def get_happy_hours():
    """Get all happy hour sessions for the current restaurant"""
    try:
        restaurant_id = get_current_user_restaurant()
        
        if restaurant_id:
            happy_hours = HappyHour.query.filter_by(restaurant_id=restaurant_id).order_by(HappyHour.created_at.desc()).all()
        else:
            happy_hours = HappyHour.query.order_by(HappyHour.created_at.desc()).all()
            
        return jsonify([hh.to_dict() for hh in happy_hours]), 200
    except Exception as e:
        logger.error(f"Error getting happy hours: {e}")
        return jsonify({'error': 'Failed to retrieve happy hours'}), 500

@app.route('/api/happy-hours', methods=['POST'])
@roles_required('admin', 'restaurant_owner', 'staff')
def create_happy_hour():
    """Create a new happy hour session"""
    try:
        data = request.get_json()
        restaurant_id = get_current_user_restaurant()
        
        # Generate ID
        happy_hour_id = str(int(time.time() * 1000))
        
        # Create happy hour
        new_happy_hour = HappyHour(
            id=happy_hour_id,
            name=data['name'],
            start_time=data['startTime'],
            end_time=data['endTime'],
            days_of_week=data['daysOfWeek'],
            fixed_price=data['fixedPrice'],
            is_active=data.get('isActive', True),
            restaurant_id=restaurant_id
        )
        
        db.session.add(new_happy_hour)
        
        # Add happy hour items
        item_ids = data.get('itemIds', [])
        for item_id in item_ids:
            happy_hour_item = HappyHourItem(
                happy_hour_id=happy_hour_id,
                menu_item_id=item_id,
                restaurant_id=restaurant_id
            )
            db.session.add(happy_hour_item)
        
        db.session.commit()
        
        return jsonify(new_happy_hour.to_dict()), 201
    except Exception as e:
        logger.error(f"Error creating happy hour: {e}")
        return jsonify({'error': 'Failed to create happy hour'}), 500

@app.route('/api/happy-hours/<string:happy_hour_id>', methods=['PUT'])
@roles_required('admin', 'restaurant_owner', 'staff')
def update_happy_hour(happy_hour_id):
    """Update a happy hour session"""
    try:
        restaurant_id = get_current_user_restaurant()
        data = request.get_json()
        
        if restaurant_id:
            happy_hour = HappyHour.query.filter_by(id=happy_hour_id, restaurant_id=restaurant_id).first()
        else:
            happy_hour = HappyHour.query.get(happy_hour_id)
            
        if not happy_hour:
            return jsonify({'error': 'Happy hour not found'}), 404
        
        # Update fields
        happy_hour.name = data.get('name', happy_hour.name)
        happy_hour.start_time = data.get('startTime', happy_hour.start_time)
        happy_hour.end_time = data.get('endTime', happy_hour.end_time)
        happy_hour.days_of_week = data.get('daysOfWeek', happy_hour.days_of_week)
        happy_hour.fixed_price = data.get('fixedPrice', happy_hour.fixed_price)
        happy_hour.is_active = data.get('isActive', happy_hour.is_active)
        
        # Update items if provided
        if 'itemIds' in data:
            # Delete existing items
            HappyHourItem.query.filter_by(happy_hour_id=happy_hour_id).delete()
            
            # Add new items
            item_ids = data['itemIds']
            for item_id in item_ids:
                happy_hour_item = HappyHourItem(
                    happy_hour_id=happy_hour_id,
                    menu_item_id=item_id,
                    restaurant_id=restaurant_id
                )
                db.session.add(happy_hour_item)
        
        db.session.commit()
        
        return jsonify(happy_hour.to_dict()), 200
    except Exception as e:
        logger.error(f"Error updating happy hour: {e}")
        return jsonify({'error': 'Failed to update happy hour'}), 500

@app.route('/api/happy-hours/<string:happy_hour_id>/toggle-status', methods=['PATCH'])
@roles_required('admin', 'restaurant_owner', 'staff')
def toggle_happy_hour_status(happy_hour_id):
    """Toggle the is_active status of a happy hour session"""
    try:
        restaurant_id = get_current_user_restaurant()
        
        if restaurant_id:
            happy_hour = HappyHour.query.filter_by(id=happy_hour_id, restaurant_id=restaurant_id).first()
        else:
            happy_hour = HappyHour.query.get(happy_hour_id)
            
        if not happy_hour:
            return jsonify({'error': 'Happy hour not found'}), 404
        
        happy_hour.is_active = not happy_hour.is_active
        db.session.commit()
        
        return jsonify(happy_hour.to_dict()), 200
    except Exception as e:
        logger.error(f"Error toggling happy hour status: {e}")
        return jsonify({'error': 'Failed to toggle status'}), 500

@app.route('/api/happy-hours/<string:happy_hour_id>', methods=['DELETE'])
@roles_required('admin', 'restaurant_owner', 'staff')
def delete_happy_hour(happy_hour_id):
    """Delete a happy hour session"""
    try:
        restaurant_id = get_current_user_restaurant()
        
        if restaurant_id:
            happy_hour = HappyHour.query.filter_by(id=happy_hour_id, restaurant_id=restaurant_id).first()
        else:
            happy_hour = HappyHour.query.get(happy_hour_id)
            
        if not happy_hour:
            return jsonify({'error': 'Happy hour not found'}), 404
        
        db.session.delete(happy_hour)
        db.session.commit()
        
        return jsonify({'message': 'Happy hour deleted successfully'}), 200
    except Exception as e:
        logger.error(f"Error deleting happy hour: {e}")
        return jsonify({'error': 'Failed to delete happy hour'}), 500

@app.route('/api/happy-hours/active', methods=['GET'])
@waiter_or_staff_or_owner_required
def get_active_happy_hours():
    """Get currently active happy hours based on current time and day"""
    try:
        restaurant_id = get_current_user_restaurant()
        now = datetime.now()
        current_time = now.strftime('%H:%M')
        
        # Convert Python weekday to match our format (Sunday=0)
        # Python: Mon=0,Tue=1,Wed=2,Thu=3,Fri=4,Sat=5,Sun=6
        # Our format: Sun=0,Mon=1,Tue=2,Wed=3,Thu=4,Fri=5,Sat=6
        weekday_map = {0: '1', 1: '2', 2: '3', 3: '4', 4: '5', 5: '6', 6: '0'}
        current_day = weekday_map[now.weekday()]
        
        logger.info(f"="*60)
        logger.info(f"HAPPY HOURS CHECK - Server Time: {now.strftime('%Y-%m-%d %H:%M:%S')}")
        logger.info(f"Current time (24h): {current_time}, Current day: {current_day} (Python weekday: {now.weekday()})")
        logger.info(f"="*60)
        
        if restaurant_id:
            all_happy_hours = HappyHour.query.filter_by(restaurant_id=restaurant_id, is_active=True).all()
        else:
            all_happy_hours = HappyHour.query.filter_by(is_active=True).all()
        
        logger.info(f"Found {len(all_happy_hours)} active happy hour sessions in database")
        
        active_happy_hours = []
        for hh in all_happy_hours:
            # Check if current day is in the happy hour's days
            days_list = hh.days_of_week.split(',')
            day_match = current_day in days_list
            
            # Check if current time is within the happy hour window
            time_match = hh.start_time <= current_time <= hh.end_time
            
            logger.info(f"\nHappy Hour: '{hh.name}'")
            logger.info(f"  - Days: {hh.days_of_week} (looking for {current_day}) -> Match: {day_match}")
            logger.info(f"  - Time: {hh.start_time} <= {current_time} <= {hh.end_time} -> Match: {time_match}")
            logger.info(f"  - Fixed Price: ₹{hh.fixed_price}")
            
            if day_match and time_match:
                hh_dict = hh.to_dict()
                active_happy_hours.append(hh_dict)
                logger.info(f"  -> ✓ ACTIVE with {len(hh_dict.get('itemIds', []))} items: {hh_dict.get('itemIds', [])}")
            else:
                logger.info(f"  -> ✗ NOT ACTIVE")
        
        logger.info(f"\nReturning {len(active_happy_hours)} active happy hours")
        logger.info(f"="*60)
        return jsonify(active_happy_hours), 200
    except Exception as e:
        logger.error(f"Error getting active happy hours: {e}")
        import traceback
        logger.error(traceback.format_exc())
        return jsonify({'error': 'Failed to retrieve active happy hours'}), 500

# Debug endpoint to check server time
@app.route('/api/server-time', methods=['GET'])
@waiter_or_staff_or_owner_required
def get_server_time():
    """Debug endpoint to check server time"""
    now = datetime.now()
    weekday_map = {0: '1', 1: '2', 2: '3', 3: '4', 4: '5', 5: '6', 6: '0'}
    return jsonify({
        'serverTime': now.strftime('%Y-%m-%d %H:%M:%S'),
        'time24h': now.strftime('%H:%M'),
        'time12h': now.strftime('%I:%M %p'),
        'pythonWeekday': now.weekday(),
        'ourDayFormat': weekday_map[now.weekday()],
        'dayName': now.strftime('%A')
    }), 200

# Category API
@app.route('/api/categories', methods=['GET'])
@waiter_or_staff_or_owner_required
def get_categories():
    """Get all categories for the current restaurant"""
    try:
        restaurant_id = get_current_user_restaurant()
        if restaurant_id:
            categories = Category.query.filter_by(restaurant_id=restaurant_id).all()
        else:
            categories = Category.query.all()
        return jsonify([cat.to_dict() for cat in categories])
    except Exception as e:
        logger.error(f"Error getting categories: {e}")
        return jsonify({'error': 'Failed to retrieve categories'}), 500

@app.route('/api/categories', methods=['POST'])
@roles_required('admin', 'restaurant_owner', 'staff')
def create_category():
    """Create a new category"""
    try:
        data = request.get_json()
        restaurant_id = get_current_user_restaurant()
        
        new_category = Category(
            id=data.get('id', str(int(time.time() * 1000))),
            name=data['name'],
            restaurant_id=restaurant_id
        )
        
        db.session.add(new_category)
        db.session.commit()
        
        return jsonify(new_category.to_dict()), 201
    except Exception as e:
        logger.error(f"Error creating category: {e}")
        return jsonify({'error': 'Failed to create category'}), 500

@app.route('/api/categories/<string:category_id>', methods=['DELETE'])
@roles_required('admin', 'restaurant_owner', 'staff')
def delete_category(category_id):
    """Delete a category"""
    try:
        category = Category.query.get(category_id)
        if not category:
            return jsonify({'error': 'Category not found'}), 404
        
        db.session.delete(category)
        db.session.commit()
        
        return jsonify({'message': 'Category deleted successfully'})
    except Exception as e:
        logger.error(f"Error deleting category: {e}")
        return jsonify({'error': 'Failed to delete category'}), 500

# Department API
@app.route('/api/departments', methods=['GET'])
@roles_required('admin', 'restaurant_owner', 'staff')
def get_departments():
    """Get all departments for the current restaurant"""
    try:
        restaurant_id = get_current_user_restaurant()
        if restaurant_id:
            departments = Department.query.filter_by(restaurant_id=restaurant_id).all()
        else:
            departments = Department.query.all()
        return jsonify([dept.to_dict() for dept in departments])
    except Exception as e:
        logger.error(f"Error getting departments: {e}")
        return jsonify({'error': 'Failed to retrieve departments'}), 500

@app.route('/api/departments', methods=['POST'])
@roles_required('admin', 'restaurant_owner', 'staff')
def create_department():
    """Create a new department"""
    try:
        data = request.get_json()
        restaurant_id = get_current_user_restaurant()
        
        new_department = Department(
            id=data.get('id', str(int(time.time() * 1000))),
            name=data['name'],
            restaurant_id=restaurant_id
        )
        
        db.session.add(new_department)
        db.session.commit()
        
        return jsonify(new_department.to_dict()), 201
    except Exception as e:
        logger.error(f"Error creating department: {e}")
        return jsonify({'error': 'Failed to create department'}), 500

@app.route('/api/departments/<string:department_id>', methods=['DELETE'])
@roles_required('admin', 'restaurant_owner', 'staff')
def delete_department(department_id):
    """Delete a department"""
    try:
        department = Department.query.get(department_id)
        if not department:
            return jsonify({'error': 'Department not found'}), 404
        
        db.session.delete(department)
        db.session.commit()
        
        return jsonify({'message': 'Department deleted successfully'})
    except Exception as e:
        logger.error(f"Error deleting department: {e}")
        return jsonify({'error': 'Failed to delete department'}), 500

# ============= OFFER ZONE API =============

@app.route('/api/offers', methods=['GET'])
@waiter_or_staff_or_owner_required
def get_offers():
    """Get all offers for current restaurant"""
    try:
        restaurant_id = get_current_user_restaurant()
        if restaurant_id:
            offers = Offer.query.filter_by(restaurant_id=restaurant_id).all()
        else:
            offers = Offer.query.all()
        return jsonify([offer.to_dict() for offer in offers]), 200
    except Exception as e:
        logger.error(f"Error getting offers: {e}")
        return jsonify({'error': 'Failed to get offers'}), 500

@app.route('/api/offers', methods=['POST'])
@roles_required('admin', 'restaurant_owner', 'staff')
def create_offer():
    """Create a new offer"""
    try:
        data = request.get_json()
        restaurant_id = get_current_user_restaurant()
        
        # Generate offer ID
        offer_id = str(int(time.time() * 1000))
        
        # Create offer
        new_offer = Offer(
            id=offer_id,
            name=data['name'],
            offer_type=data['offerType'],
            offer_price=data['offerPrice'],
            is_active=data.get('isActive', True),
            description=data.get('description'),
            restaurant_id=restaurant_id,
            buy_quantity=data.get('buyQuantity'),
            get_quantity=data.get('getQuantity')
        )
        
        db.session.add(new_offer)
        
        # Add offer items
        items = data.get('items', [])
        for item in items:
            # Check if it's a custom item, choice item, or menu item
            is_custom = item.get('isCustomItem', False)
            requires_selection = item.get('requiresSelection', False)
            
            # Build the base parameters that always exist
            item_params = {
                'offer_id': offer_id,
                'item_type': item['itemType'],
                'quantity': item.get('quantity', 1),
                'restaurant_id': restaurant_id
            }
            
            if requires_selection:
                # Choice-based item (customer selects from category)
                item_params['menu_item_id'] = None
            elif is_custom:
                # Custom item (not in menu)
                custom_name = item.get('customItemName')
                custom_price = item.get('customItemPrice', 0)
                logger.info(f"Creating custom offer item: name={custom_name}, price={custom_price}")
                
                item_params['menu_item_id'] = None
                item_params['custom_item_name'] = custom_name
                item_params['custom_item_price'] = custom_price
            else:
                # Menu item
                item_params['menu_item_id'] = item.get('menuItemId')
            
            # Create the offer item
            offer_item = OfferItem(**item_params)
            
            # Add new fields for choice-based offers
            if requires_selection:
                try:
                    offer_item.category_id = item.get('categoryId')
                    offer_item.requires_selection = True
                except AttributeError:
                    pass  # Columns don't exist yet in database
            
            db.session.add(offer_item)
        
        db.session.commit()
        
        return jsonify(new_offer.to_dict()), 201
    except Exception as e:
        logger.error(f"Error creating offer: {e}")
        db.session.rollback()
        return jsonify({'error': 'Failed to create offer'}), 500

@app.route('/api/offers/<string:offer_id>', methods=['GET'])
@waiter_or_staff_or_owner_required
def get_offer(offer_id):
    """Get a specific offer"""
    try:
        restaurant_id = get_current_user_restaurant()
        if restaurant_id:
            offer = Offer.query.filter_by(id=offer_id, restaurant_id=restaurant_id).first()
        else:
            offer = Offer.query.get(offer_id)
        
        if not offer:
            return jsonify({'error': 'Offer not found'}), 404
        
        return jsonify(offer.to_dict()), 200
    except Exception as e:
        logger.error(f"Error getting offer: {e}")
        return jsonify({'error': 'Failed to get offer'}), 500

@app.route('/api/offers/<string:offer_id>', methods=['PUT'])
@roles_required('admin', 'restaurant_owner', 'staff')
def update_offer(offer_id):
    """Update an offer"""
    try:
        restaurant_id = get_current_user_restaurant()
        if restaurant_id:
            offer = Offer.query.filter_by(id=offer_id, restaurant_id=restaurant_id).first()
        else:
            offer = Offer.query.get(offer_id)
        
        if not offer:
            return jsonify({'error': 'Offer not found'}), 404
        
        data = request.get_json()
        
        # Update offer fields
        offer.name = data.get('name', offer.name)
        offer.offer_type = data.get('offerType', offer.offer_type)
        offer.offer_price = data.get('offerPrice', offer.offer_price)
        offer.is_active = data.get('isActive', offer.is_active)
        offer.description = data.get('description', offer.description)
        offer.buy_quantity = data.get('buyQuantity', offer.buy_quantity)
        offer.get_quantity = data.get('getQuantity', offer.get_quantity)
        
        # Update offer items if provided
        if 'items' in data:
            # Delete existing items
            OfferItem.query.filter_by(offer_id=offer_id).delete()
            
            # Add new items
            items = data.get('items', [])
            for item in items:
                # Check if it's a custom item, choice item, or menu item
                is_custom = item.get('isCustomItem', False)
                requires_selection = item.get('requiresSelection', False)
                
                # Build the base parameters that always exist
                item_params = {
                    'offer_id': offer_id,
                    'item_type': item['itemType'],
                    'quantity': item.get('quantity', 1),
                    'restaurant_id': restaurant_id
                }
                
                if requires_selection:
                    # Choice-based item (customer selects from category)
                    item_params['menu_item_id'] = None
                elif is_custom:
                    # Custom item (not in menu)
                    custom_name = item.get('customItemName')
                    custom_price = item.get('customItemPrice', 0)
                    logger.info(f"Updating custom offer item: name={custom_name}, price={custom_price}")
                    
                    item_params['menu_item_id'] = None
                    item_params['custom_item_name'] = custom_name
                    item_params['custom_item_price'] = custom_price
                else:
                    # Menu item
                    item_params['menu_item_id'] = item.get('menuItemId')
                
                # Create the offer item
                offer_item = OfferItem(**item_params)
                
                # Add new fields for choice-based offers
                if requires_selection:
                    try:
                        offer_item.category_id = item.get('categoryId')
                        offer_item.requires_selection = True
                    except AttributeError:
                        pass  # Columns don't exist yet in database
                
                db.session.add(offer_item)
        
        db.session.commit()
        
        return jsonify(offer.to_dict()), 200
    except Exception as e:
        logger.error(f"Error updating offer: {e}")
        db.session.rollback()
        return jsonify({'error': 'Failed to update offer'}), 500

@app.route('/api/offers/<string:offer_id>', methods=['DELETE'])
@roles_required('admin', 'restaurant_owner', 'staff')
def delete_offer(offer_id):
    """Delete an offer"""
    try:
        restaurant_id = get_current_user_restaurant()
        if restaurant_id:
            offer = Offer.query.filter_by(id=offer_id, restaurant_id=restaurant_id).first()
        else:
            offer = Offer.query.get(offer_id)
        
        if not offer:
            return jsonify({'error': 'Offer not found'}), 404
        
        # Delete offer (offer items will be deleted automatically due to CASCADE)
        db.session.delete(offer)
        db.session.commit()
        
        return jsonify({'message': 'Offer deleted successfully'}), 200
    except Exception as e:
        logger.error(f"Error deleting offer: {e}")
        db.session.rollback()
        return jsonify({'error': 'Failed to delete offer'}), 500

@app.route('/api/offers/<string:offer_id>/toggle', methods=['PUT'])
@roles_required('admin', 'restaurant_owner', 'staff')
def toggle_offer_status(offer_id):
    """Toggle offer active status"""
    try:
        restaurant_id = get_current_user_restaurant()
        if restaurant_id:
            offer = Offer.query.filter_by(id=offer_id, restaurant_id=restaurant_id).first()
        else:
            offer = Offer.query.get(offer_id)
        
        if not offer:
            return jsonify({'error': 'Offer not found'}), 404
        
        offer.is_active = not offer.is_active
        db.session.commit()
        
        return jsonify(offer.to_dict()), 200
    except Exception as e:
        logger.error(f"Error toggling offer status: {e}")
        db.session.rollback()
        return jsonify({'error': 'Failed to toggle offer status'}), 500

# Offer Categories API (for custom choice items)
@app.route('/api/offer-categories', methods=['GET'])
@waiter_or_staff_or_owner_required
def get_offer_categories():
    """Get all offer categories for current restaurant"""
    try:
        restaurant_id = get_current_user_restaurant()
        if restaurant_id:
            categories = OfferCategory.query.filter_by(restaurant_id=restaurant_id).all()
        else:
            categories = OfferCategory.query.all()
        
        return jsonify([cat.to_dict() for cat in categories]), 200
    except Exception as e:
        logger.error(f"Error getting offer categories: {e}")
        return jsonify({'error': 'Failed to retrieve offer categories'}), 500

@app.route('/api/offer-categories', methods=['POST'])
@roles_required('admin', 'restaurant_owner', 'staff')
def create_offer_category():
    """Create a new offer category with menu items"""
    try:
        data = request.get_json()
        restaurant_id = get_current_user_restaurant()
        
        # Validate required fields
        if not data.get('name'):
            return jsonify({'error': 'Category name is required'}), 400
        
        if not data.get('menuItemIds') or len(data.get('menuItemIds', [])) == 0:
            return jsonify({'error': 'At least one menu item is required'}), 400
        
        # Create category
        category = OfferCategory(
            id=str(uuid.uuid4()),
            name=data['name'],
            description=data.get('description', ''),
            restaurant_id=restaurant_id
        )
        
        db.session.add(category)
        db.session.flush()  # Get the category ID
        
        # Add menu items to category
        for menu_item_id in data['menuItemIds']:
            category_item = OfferCategoryItem(
                offer_category_id=category.id,
                menu_item_id=menu_item_id,
                restaurant_id=restaurant_id
            )
            db.session.add(category_item)
        
        db.session.commit()
        
        return jsonify(category.to_dict()), 201
    except Exception as e:
        logger.error(f"Error creating offer category: {e}")
        db.session.rollback()
        return jsonify({'error': 'Failed to create offer category'}), 500

@app.route('/api/offer-categories/<string:category_id>', methods=['GET'])
@waiter_or_staff_or_owner_required
def get_offer_category(category_id):
    """Get a specific offer category"""
    try:
        restaurant_id = get_current_user_restaurant()
        if restaurant_id:
            category = OfferCategory.query.filter_by(id=category_id, restaurant_id=restaurant_id).first()
        else:
            category = OfferCategory.query.get(category_id)
        
        if not category:
            return jsonify({'error': 'Offer category not found'}), 404
        
        return jsonify(category.to_dict()), 200
    except Exception as e:
        logger.error(f"Error getting offer category: {e}")
        return jsonify({'error': 'Failed to retrieve offer category'}), 500

@app.route('/api/offer-categories/<string:category_id>', methods=['PUT'])
@roles_required('admin', 'restaurant_owner', 'staff')
def update_offer_category(category_id):
    """Update an offer category"""
    try:
        restaurant_id = get_current_user_restaurant()
        if restaurant_id:
            category = OfferCategory.query.filter_by(id=category_id, restaurant_id=restaurant_id).first()
        else:
            category = OfferCategory.query.get(category_id)
        
        if not category:
            return jsonify({'error': 'Offer category not found'}), 404
        
        data = request.get_json()
        
        # Update basic fields
        if 'name' in data:
            category.name = data['name']
        if 'description' in data:
            category.description = data['description']
        
        # Update menu items if provided
        if 'menuItemIds' in data:
            # Remove existing items
            OfferCategoryItem.query.filter_by(offer_category_id=category_id).delete()
            
            # Add new items
            for menu_item_id in data['menuItemIds']:
                category_item = OfferCategoryItem(
                    offer_category_id=category.id,
                    menu_item_id=menu_item_id,
                    restaurant_id=restaurant_id
                )
                db.session.add(category_item)
        
        db.session.commit()
        
        return jsonify(category.to_dict()), 200
    except Exception as e:
        logger.error(f"Error updating offer category: {e}")
        db.session.rollback()
        return jsonify({'error': 'Failed to update offer category'}), 500

@app.route('/api/offer-categories/<string:category_id>', methods=['DELETE'])
@roles_required('admin', 'restaurant_owner', 'staff')
def delete_offer_category(category_id):
    """Delete an offer category"""
    try:
        restaurant_id = get_current_user_restaurant()
        if restaurant_id:
            category = OfferCategory.query.filter_by(id=category_id, restaurant_id=restaurant_id).first()
        else:
            category = OfferCategory.query.get(category_id)
        
        if not category:
            return jsonify({'error': 'Offer category not found'}), 404
        
        # Delete category (cascade will delete items)
        db.session.delete(category)
        db.session.commit()
        
        return jsonify({'message': 'Offer category deleted successfully'}), 200
    except Exception as e:
        logger.error(f"Error deleting offer category: {e}")
        db.session.rollback()
        return jsonify({'error': 'Failed to delete offer category'}), 500

# Restaurant Settings API
@app.route('/api/restaurant-settings', methods=['GET'])
@roles_required('admin', 'restaurant_owner', 'staff')
def get_restaurant_settings():
    """Get restaurant settings for the current restaurant"""
    try:
        restaurant_id = get_current_user_restaurant()
        user_role = get_current_user_role()
        
        if restaurant_id:
            settings = RestaurantSettings.query.filter_by(restaurant_id=restaurant_id).first()
        else:
            settings = RestaurantSettings.query.first()
            
        if not settings:
            # Create default settings
            settings = RestaurantSettings(
                restaurant_name='My Restaurant',
                currency='INR',
                tax_rate=0.0,
                public_ordering_url=None,
                restaurant_id=restaurant_id
            )
            db.session.add(settings)
            db.session.commit()
        
        response_data = settings.to_dict()

        restaurant = None
        if restaurant_id:
            restaurant = Restaurant.query.get(restaurant_id)
        elif settings.restaurant_id:
            restaurant = Restaurant.query.get(settings.restaurant_id)

        # Restaurant information is sourced from admin-created restaurant record.
        if restaurant:
            response_data['restaurantName'] = restaurant.name
            response_data['ownerName'] = restaurant.owner_name
            response_data['address'] = restaurant.address
            response_data['phone'] = restaurant.phone
            response_data['email'] = restaurant.email
            response_data['currency'] = restaurant.currency
            response_data['taxRate'] = restaurant.tax_rate
            response_data['restaurantId'] = restaurant.id
        else:
            response_data['ownerName'] = None

        # Expose restaurant code only to admin/owner contexts.
        if user_role in {'admin', 'restaurant_owner'}:
            restaurant_code = restaurant.waiter_login_code if restaurant else None
            response_data['restaurantCode'] = restaurant_code
            response_data['waiterLoginCode'] = restaurant_code
        else:
            response_data['restaurantCode'] = None
            response_data['waiterLoginCode'] = None

        return jsonify(response_data)
    except Exception as e:
        logger.error(f"Error getting restaurant settings: {e}")
        return jsonify({'error': 'Failed to retrieve restaurant settings'}), 500

@app.route('/api/restaurant-settings', methods=['PUT'])
@roles_required('admin', 'restaurant_owner', 'staff')
def update_restaurant_settings():
    """Update restaurant settings for the current restaurant"""
    try:
        restaurant_id = get_current_user_restaurant()
        user_role = get_current_user_role()
        
        if restaurant_id:
            settings = RestaurantSettings.query.filter_by(restaurant_id=restaurant_id).first()
        else:
            settings = RestaurantSettings.query.first()
            
        if not settings:
            settings = RestaurantSettings(
                restaurant_name='My Restaurant',
                currency='INR',
                tax_rate=0.0,
                public_ordering_url=None,
                restaurant_id=restaurant_id
            )
            db.session.add(settings)
        
        data = request.get_json() or {}
        immutable_restaurant_fields = {
            'restaurantName',
            'ownerName',
            'address',
            'phone',
            'email',
            'currency',
            'taxRate',
            'restaurantCode',
            'waiterLoginCode',
        }
        if any(field in data for field in immutable_restaurant_fields):
            return jsonify({'error': 'Restaurant information is managed by admin and cannot be updated here'}), 400

        # Only restaurant-specific extra settings can be edited from this endpoint.
        if 'gstin' in data:
            settings.gstin = data.get('gstin')
        if 'publicOrderingUrl' in data:
            settings.public_ordering_url = data.get('publicOrderingUrl')

        db.session.commit()

        response_data = settings.to_dict()
        restaurant = None
        if restaurant_id:
            restaurant = Restaurant.query.get(restaurant_id)
        elif settings.restaurant_id:
            restaurant = Restaurant.query.get(settings.restaurant_id)

        if restaurant:
            response_data['restaurantName'] = restaurant.name
            response_data['ownerName'] = restaurant.owner_name
            response_data['address'] = restaurant.address
            response_data['phone'] = restaurant.phone
            response_data['email'] = restaurant.email
            response_data['currency'] = restaurant.currency
            response_data['taxRate'] = restaurant.tax_rate
            response_data['restaurantId'] = restaurant.id
        else:
            response_data['ownerName'] = None

        if user_role in {'admin', 'restaurant_owner'}:
            restaurant_code = restaurant.waiter_login_code if restaurant else None
            response_data['restaurantCode'] = restaurant_code
            response_data['waiterLoginCode'] = restaurant_code
        else:
            response_data['restaurantCode'] = None
            response_data['waiterLoginCode'] = None

        return jsonify(response_data)
    except IntegrityError as e:
        logger.error(f"Error updating restaurant settings (integrity): {e}")
        db.session.rollback()
        return jsonify({'error': 'Failed to update restaurant settings'}), 400
    except Exception as e:
        logger.error(f"Error updating restaurant settings: {e}")
        db.session.rollback()
        return jsonify({'error': 'Failed to update restaurant settings'}), 500

# KOT Counter API
@app.route('/api/kot/next-number', methods=['GET'])
@waiter_or_staff_or_owner_required
def get_next_kot_number():
    """Get next KOT number and auto-reset if needed for the current restaurant"""
    try:
        restaurant_id = get_current_user_restaurant()
        today = datetime.now().date()
        
        if restaurant_id:
            counter = KOTCounter.query.filter_by(restaurant_id=restaurant_id).first()
        else:
            counter = KOTCounter.query.first()
        
        if not counter:
            # Create new counter
            counter = KOTCounter(
                current_number=1,
                last_reset_date=today,
                restaurant_id=restaurant_id
            )
            db.session.add(counter)
            db.session.commit()
            return jsonify({'kotNumber': 1})
        
        # Check if we need to reset (new day)
        if counter.last_reset_date < today:
            counter.current_number = 1
            counter.last_reset_date = today
        else:
            counter.current_number += 1
        
        db.session.commit()
        
        return jsonify({'kotNumber': counter.current_number})
    except Exception as e:
        logger.error(f"Error getting next KOT number: {e}")
        return jsonify({'error': 'Failed to get KOT number'}), 500

# Excel Import/Export API
@app.route('/api/menu/export-template', methods=['GET'])
@roles_required('admin', 'restaurant_owner', 'staff')
def export_menu_template():
    try:
        wb = Workbook()
        ws_categories = wb.active
        ws_categories.title = "Categories"
        ws_categories['A1'] = "Category Name"
        ws_categories['A1'].font = Font(bold=True)
        ws_categories['A1'].fill = PatternFill(start_color="4472C4", end_color="4472C4", fill_type="solid")
        ws_categories['A1'].font = Font(bold=True, color="FFFFFF")
        ws_categories.column_dimensions['A'].width = 30
        ws_categories['A2'] = "Example: Appetizers"
        ws_departments = wb.create_sheet("Departments")
        ws_departments['A1'] = "Department Name"
        ws_departments['A1'].font = Font(bold=True)
        ws_departments['A1'].fill = PatternFill(start_color="70AD47", end_color="70AD47", fill_type="solid")
        ws_departments['A1'].font = Font(bold=True, color="FFFFFF")
        ws_departments.column_dimensions['A'].width = 30
        ws_departments['A2'] = "Example: Kitchen"
        ws_items = wb.create_sheet("Menu Items")
        headers = ["Product Code", "Item Name", "Price", "Category", "Department", "Description"]
        for col, header in enumerate(headers, start=1):
            cell = ws_items.cell(row=1, column=col, value=header)
            cell.font = Font(bold=True, color="FFFFFF")
            cell.fill = PatternFill(start_color="ED7D31", end_color="ED7D31", fill_type="solid")
            cell.alignment = Alignment(horizontal="center")
        ws_items.column_dimensions['A'].width = 20
        ws_items.column_dimensions['B'].width = 30
        ws_items.column_dimensions['C'].width = 15
        ws_items.column_dimensions['D'].width = 20
        ws_items.column_dimensions['E'].width = 20
        ws_items.column_dimensions['F'].width = 50
        ws_items['A2'] = "CB001"
        ws_items['B2'] = "Example: Chicken Burger"
        ws_items['C2'] = 299
        ws_items['D2'] = "Mains"
        ws_items['E2'] = "Kitchen"
        ws_items['F2'] = "Grilled chicken with lettuce and mayo"
        for row in range(2, 502):
            for col in range(1, 6):
                cell = ws_items.cell(row=row, column=col)
                cell.font = Font(name="Calibri", size=11)
        for row in range(1, 502):
            ws_items.row_dimensions[row].height = 18
        for row in range(2, 502):
            ws_items.cell(row=row, column=3).number_format = "#,##0.00"
        dv_price = DataValidation(type="decimal", operator="greaterThan", formula1="0", allow_blank=True)
        dv_price.error = "Price must be a number greater than 0"
        dv_price.errorTitle = "Invalid price"
        dv_price.prompt = "Enter a price greater than 0"
        dv_price.promptTitle = "Price"
        dv_price.add("C2:C501")
        ws_items.add_data_validation(dv_price)
        dv_code = DataValidation(type="textLength", operator="greaterThan", formula1="0", allow_blank=False)
        dv_code.error = "Product code is required"
        dv_code.errorTitle = "Missing product code"
        dv_code.prompt = "Enter a unique product code"
        dv_code.promptTitle = "Product Code"
        dv_code.add("A2:A501")
        ws_items.add_data_validation(dv_code)
        dv_desc = DataValidation(type="textLength", operator="lessThanOrEqual", formula1="200", allow_blank=True)
        dv_desc.error = "Description must be 200 characters or less"
        dv_desc.errorTitle = "Description too long"
        dv_desc.prompt = "Enter a description up to 200 characters"
        dv_desc.promptTitle = "Description"
        dv_desc.add("F2:F501")
        ws_items.add_data_validation(dv_desc)
        dv_category = DataValidation(type="list", formula1="=Categories!$A$2:$A$500", allow_blank=True)
        dv_category.error = "Select a category from the list"
        dv_category.errorTitle = "Invalid category"
        dv_category.prompt = "Choose an existing category"
        dv_category.promptTitle = "Category"
        dv_category.add("D2:D501")
        ws_items.add_data_validation(dv_category)
        dv_department = DataValidation(type="list", formula1="=Departments!$A$2:$A$500", allow_blank=True)
        dv_department.error = "Select a department from the list"
        dv_department.errorTitle = "Invalid department"
        dv_department.prompt = "Choose an existing department"
        dv_department.promptTitle = "Department"
        dv_department.add("E2:E501")
        ws_items.add_data_validation(dv_department)

        ws_items.protection.sheet = True
        ws_items.protection.password = "posTemplate123"
        for row in range(2, 502):
            for col in range(1, 7):
                ws_items.cell(row=row, column=col).protection = Protection(locked=False)
        for col in range(1, 7):
            ws_items.cell(row=1, column=col).protection = Protection(locked=True)

        output = BytesIO()
        wb.save(output)
        output.seek(0)
        
        return send_file(
            output,
            mimetype='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            as_attachment=True,
            download_name='menu_import_template.xlsx'
        )
    except Exception as e:
        logger.error(f"Error generating template: {e}")
        return jsonify({'error': 'Failed to generate template'}), 500

@app.route('/api/menu/export', methods=['GET'])
@roles_required('admin', 'restaurant_owner', 'staff')
def export_menu_data():
    """Export current menu data to Excel"""
    try:
        # Create a new workbook
        wb = Workbook()
        
        # Export Categories
        ws_categories = wb.active
        ws_categories.title = "Categories"
        ws_categories['A1'] = "Category Name"
        ws_categories['A1'].font = Font(bold=True, color="FFFFFF")
        ws_categories['A1'].fill = PatternFill(start_color="4472C4", end_color="4472C4", fill_type="solid")
        ws_categories.column_dimensions['A'].width = 30
        
        categories = Category.query.all()
        for idx, cat in enumerate(categories, start=2):
            ws_categories[f'A{idx}'] = cat.name
        
        # Export Departments
        ws_departments = wb.create_sheet("Departments")
        ws_departments['A1'] = "Department Name"
        ws_departments['A1'].font = Font(bold=True, color="FFFFFF")
        ws_departments['A1'].fill = PatternFill(start_color="70AD47", end_color="70AD47", fill_type="solid")
        ws_departments.column_dimensions['A'].width = 30
        
        departments = Department.query.all()
        for idx, dept in enumerate(departments, start=2):
            ws_departments[f'A{idx}'] = dept.name
        
        # Export Menu Items
        ws_items = wb.create_sheet("Menu Items")
        headers = ["Product Code", "Item Name", "Price", "Category", "Department", "Description"]
        for col, header in enumerate(headers, start=1):
            cell = ws_items.cell(row=1, column=col, value=header)
            cell.font = Font(bold=True, color="FFFFFF")
            cell.fill = PatternFill(start_color="ED7D31", end_color="ED7D31", fill_type="solid")
            cell.alignment = Alignment(horizontal="center")
        
        ws_items.column_dimensions['A'].width = 20
        ws_items.column_dimensions['B'].width = 30
        ws_items.column_dimensions['C'].width = 15
        ws_items.column_dimensions['D'].width = 20
        ws_items.column_dimensions['E'].width = 20
        ws_items.column_dimensions['F'].width = 50
        
        items = MenuItem.query.all()
        for idx, item in enumerate(items, start=2):
            ws_items[f'A{idx}'] = item.product_code
            ws_items[f'B{idx}'] = item.name
            ws_items[f'C{idx}'] = item.price
            ws_items[f'D{idx}'] = item.category
            ws_items[f'E{idx}'] = item.department
            ws_items[f'F{idx}'] = item.description
        
        # Save to BytesIO
        output = BytesIO()
        wb.save(output)
        output.seek(0)
        
        return send_file(
            output,
            mimetype='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            as_attachment=True,
            download_name='menu_data_export.xlsx'
        )
    except Exception as e:
        logger.error(f"Error exporting menu data: {e}")
        return jsonify({'error': 'Failed to export menu data'}), 500


@app.route('/api/excel/embed-images', methods=['POST'])
@roles_required('admin', 'restaurant_owner', 'staff')
def embed_images_in_excel():
    try:
        if 'file' not in request.files:
            return jsonify({'error': 'No file provided'}), 400

        file = request.files['file']
        if file.filename == '':
            return jsonify({'error': 'No file selected'}), 400

        if not file.filename.lower().endswith(('.xlsx', '.xlsm')):
            return jsonify({'error': 'Invalid file format. Please upload an .xlsx file'}), 400

        original_bytes = file.read()
        if not original_bytes:
            return jsonify({'error': 'Uploaded file is empty'}), 400

        wb = load_workbook(filename=BytesIO(original_bytes))
        errors = []
        images_embedded = 0
        max_images = 500
        max_processing_seconds = 60
        max_total_image_bytes = 100 * 1024 * 1024
        total_image_bytes = 0
        start_time = time.time()
        timeout_reached = False
        memory_limit_reached = False

        for ws in wb.worksheets:
            if timeout_reached or memory_limit_reached:
                break
            for row in ws.iter_rows(values_only=False):
                if timeout_reached or memory_limit_reached:
                    break
                for cell in row:
                    if time.time() - start_time > max_processing_seconds:
                        errors.append("Processing timeout reached. Some images were not embedded.")
                        timeout_reached = True
                        break
                    if images_embedded >= max_images:
                        errors.append("Image processing limit reached. Some images were not embedded.")
                        break
                    value = cell.value
                    if not isinstance(value, str):
                        continue
                    text = value.strip()
                    if not text:
                        continue
                    is_url = text.startswith("http://") or text.startswith("https://")
                    is_local = any(ext in text.lower() for ext in [".jpg", ".jpeg", ".png", ".gif"])
                    if not is_url and not is_local:
                        continue
                    image_bytes = None
                    if is_url:
                        try:
                            resp = requests.get(text, timeout=10)
                            if resp.status_code != 200:
                                errors.append(f"Unreachable image URL in {ws.title}!{cell.coordinate}: HTTP {resp.status_code}")
                                continue
                            image_bytes = resp.content
                        except Exception as e:
                            errors.append(f"Error fetching image URL in {ws.title}!{cell.coordinate}: {str(e)}")
                            continue
                    else:
                        path = os.path.expanduser(text)
                        if not os.path.isabs(path):
                            path = os.path.abspath(path)
                        if not os.path.exists(path):
                            errors.append(f"Missing local image file in {ws.title}!{cell.coordinate}: '{text}'")
                            continue
                        try:
                            with open(path, "rb") as f:
                                image_bytes = f.read()
                        except Exception as e:
                            errors.append(f"Error reading local image file in {ws.title}!{cell.coordinate}: {str(e)}")
                            continue
                    try:
                        valid_bytes = _validate_image_bytes_for_embedding(image_bytes)
                    except ValueError as e:
                        errors.append(f"Unsupported or invalid image in {ws.title}!{cell.coordinate}: {str(e)}")
                        continue
                    except Exception as e:
                        errors.append(f"Error validating image in {ws.title}!{cell.coordinate}: {str(e)}")
                        continue
                    total_image_bytes += len(valid_bytes)
                    if total_image_bytes > max_total_image_bytes:
                        errors.append("Image memory limit reached. Some images were not embedded.")
                        memory_limit_reached = True
                        break
                    try:
                        img_stream = BytesIO(valid_bytes)
                        xl_image = XLImage(img_stream)
                        ws.add_image(xl_image, cell.coordinate)
                        cell.value = None
                        images_embedded += 1
                    except Exception as e:
                        errors.append(f"Error embedding image in {ws.title}!{cell.coordinate}: {str(e)}")
                if images_embedded >= max_images:
                    break

        if errors:
            ws_errors = wb.create_sheet("ImageErrors")
            ws_errors["A1"] = "Errors during image embedding"
            for idx, msg in enumerate(errors, start=2):
                ws_errors[f"A{idx}"] = msg

        unresolved_references = []
        for ws in wb.worksheets:
            if ws.title in {"ImageErrors", "ImageEmbeddingSummary"}:
                continue
            for row in ws.iter_rows(values_only=False):
                for cell in row:
                    value = cell.value
                    if not isinstance(value, str):
                        continue
                    text = value.strip()
                    if not text:
                        continue
                    is_url = text.startswith("http://") or text.startswith("https://")
                    is_local = any(ext in text.lower() for ext in [".jpg", ".jpeg", ".png", ".gif"])
                    if is_url or is_local:
                        unresolved_references.append(f"{ws.title}!{cell.coordinate}: {text}")

        if unresolved_references:
            if not errors:
                ws_errors = wb.create_sheet("ImageErrors")
                ws_errors["A1"] = "Errors during image embedding"
            else:
                ws_errors = wb["ImageErrors"]
            start_row = ws_errors.max_row + 1
            for i, ref in enumerate(unresolved_references, start=start_row):
                ws_errors[f"A{i}"] = f"Unresolved image reference: {ref}"

        processing_duration = time.time() - start_time

        summary_sheet = wb.create_sheet("ImageEmbeddingSummary")
        summary_sheet["A1"] = "Images embedded"
        summary_sheet["B1"] = images_embedded
        summary_sheet["A2"] = "Processing time (seconds)"
        summary_sheet["B2"] = round(processing_duration, 2)
        summary_sheet["A3"] = "Original file size (bytes)"
        summary_sheet["B3"] = len(original_bytes)

        output = BytesIO()
        wb.save(output)
        output.seek(0)

        new_size = output.getbuffer().nbytes
        if images_embedded > 0 and new_size <= len(original_bytes):
            logger.warning("Excel file size did not increase after embedding images")

        return send_file(
            output,
            mimetype='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            as_attachment=True,
            download_name='embedded_images.xlsx'
        )
    except Exception as e:
        logger.error(f"Error embedding images in Excel: {e}")
        return jsonify({'error': f'Failed to embed images: {str(e)}'}), 500

@app.route('/api/menu/import', methods=['POST'])
@roles_required('admin', 'restaurant_owner', 'staff')
def import_menu_data():
    """Import menu data from Excel file"""
    try:
        if 'file' not in request.files:
            return jsonify({'error': 'No file provided'}), 400
        
        file = request.files['file']
        if file.filename == '':
            return jsonify({'error': 'No file selected'}), 400
        
        if not file.filename.endswith(('.xlsx', '.xls')):
            return jsonify({'error': 'Invalid file format. Please upload an Excel file'}), 400
        
        # Get current user's restaurant_id
        restaurant_id = get_current_user_restaurant()
        
        # Load workbook
        wb = load_workbook(file)
        
        stats = {
            'categories_added': 0,
            'departments_added': 0,
            'items_added': 0,
            'errors': []
        }
        
        # Import Categories
        if 'Categories' in wb.sheetnames:
            ws_categories = wb['Categories']
            for row in ws_categories.iter_rows(min_row=2, values_only=True):
                if row[0] and not str(row[0]).startswith('Example:'):
                    category_name = str(row[0]).strip()
                    # Check if category already exists for this restaurant
                    if restaurant_id:
                        existing = Category.query.filter_by(name=category_name, restaurant_id=restaurant_id).first()
                    else:
                        existing = Category.query.filter_by(name=category_name).first()
                    
                    if not existing:
                        new_category = Category(
                            id=str(int(time.time() * 1000)) + str(stats['categories_added']),
                            name=category_name,
                            restaurant_id=restaurant_id
                        )
                        db.session.add(new_category)
                        stats['categories_added'] += 1
        
        # Import Departments
        if 'Departments' in wb.sheetnames:
            ws_departments = wb['Departments']
            for row in ws_departments.iter_rows(min_row=2, values_only=True):
                if row[0] and not str(row[0]).startswith('Example:'):
                    dept_name = str(row[0]).strip()
                    # Check if department already exists for this restaurant
                    if restaurant_id:
                        existing = Department.query.filter_by(name=dept_name, restaurant_id=restaurant_id).first()
                    else:
                        existing = Department.query.filter_by(name=dept_name).first()
                    
                    if not existing:
                        new_dept = Department(
                            id=str(int(time.time() * 1000)) + str(stats['departments_added']),
                            name=dept_name,
                            restaurant_id=restaurant_id
                        )
                        db.session.add(new_dept)
                        stats['departments_added'] += 1
        
        # Commit categories and departments first
        db.session.commit()
        
        if 'Menu Items' in wb.sheetnames:
            ws_items = wb['Menu Items']
            for row_idx, row in enumerate(ws_items.iter_rows(min_row=2, values_only=True), start=2):
                try:
                    if row[1] and not str(row[1]).startswith('Example:'):
                        product_code = str(row[0]).strip() if row[0] else ''
                        name = str(row[1]).strip()
                        price = float(row[2]) if row[2] else 0
                        category = str(row[3]).strip() if row[3] else ''
                        department = str(row[4]).strip() if row[4] else ''
                        description = str(row[5]).strip() if row[5] else ''

                        if not product_code:
                            stats['errors'].append(f"Row {row_idx}: Product code is required")
                            continue

                        if restaurant_id:
                            existing_item = MenuItem.query.filter_by(product_code=product_code, restaurant_id=restaurant_id).first()
                        else:
                            existing_item = MenuItem.query.filter_by(product_code=product_code).first()

                        if existing_item:
                            stats['errors'].append(f"Row {row_idx}: Product code '{product_code}' already exists")
                            continue

                        if category:
                            if restaurant_id:
                                cat_exists = Category.query.filter_by(name=category, restaurant_id=restaurant_id).first()
                            else:
                                cat_exists = Category.query.filter_by(name=category).first()

                            if not cat_exists:
                                stats['errors'].append(f"Row {row_idx}: Category '{category}' does not exist")
                                continue

                        if department:
                            if restaurant_id:
                                dept_exists = Department.query.filter_by(name=department, restaurant_id=restaurant_id).first()
                            else:
                                dept_exists = Department.query.filter_by(name=department).first()

                            if not dept_exists:
                                stats['errors'].append(f"Row {row_idx}: Department '{department}' does not exist")
                                continue



                        new_item = MenuItem(
                            id=str(int(time.time() * 1000)) + str(stats['items_added']),
                            name=name,
                            product_code=product_code,
                            price=price,
                            category=category,
                            department=department,
                            description=description,
                            restaurant_id=restaurant_id
                        )
                        db.session.add(new_item)
                        stats['items_added'] += 1
                except Exception as e:
                    stats['errors'].append(f"Row {row_idx}: {str(e)}")
        
        db.session.commit()
        
        return jsonify({
            'success': True,
            'message': 'Import completed successfully',
            'stats': stats
        })
    except Exception as e:
        db.session.rollback()
        logger.error(f"Error importing menu data: {e}")
        return jsonify({'error': f'Failed to import menu data: {str(e)}'}), 500
# API health endpoint for local desktop checks and deployment probes
@app.route('/api/health', methods=['GET'])
def api_health_check():
    return jsonify({
        'status': 'healthy',
        'service': 'POS Backend API',
    })

# Health check endpoint for Render
@app.route('/')
def health_check():
    """Health check endpoint"""
    return jsonify({
        'status': 'healthy',
        'service': 'POS Backend API',
        'message': 'Backend is running. Use /api/* endpoints for API access.'
    })

# 404 handler for undefined routes
@app.errorhandler(404)
def not_found(error):
    """Handle 404 errors"""
    return jsonify({'error': 'Endpoint not found. Please check API documentation.'}), 404

if __name__ == '__main__':
    # Bind to 0.0.0.0:5000 for Render deployment
    app.run(host='0.0.0.0', port=5000, debug=True)
