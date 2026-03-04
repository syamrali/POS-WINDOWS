import os
import jwt
from datetime import datetime, timedelta
from functools import wraps
from flask import request, jsonify

# Get JWT secret from environment or use default (change in production)
JWT_SECRET = os.environ.get('JWT_SECRET', 'your-secret-key-change-in-production')
JWT_ALGORITHM = 'HS256'
JWT_EXPIRATION_DAYS = 30

def _is_local_mode_enabled():
    raw = str(os.environ.get('POS_LOCAL_MODE', '')).strip().lower()
    return raw in {'1', 'true', 'yes', 'on'}

def generate_token(user, app_scope='web'):
    """Generate JWT token for a user"""
    payload = {
        'user_id': user.id,
        'email': user.email,
        'role': user.role,
        'restaurant_id': user.restaurant_id,
        'app_scope': app_scope,
        'exp': datetime.utcnow() + timedelta(days=JWT_EXPIRATION_DAYS),
        'iat': datetime.utcnow()
    }
    token = jwt.encode(payload, JWT_SECRET, algorithm=JWT_ALGORITHM)
    return token

def decode_token(token):
    """Decode and validate JWT token"""
    try:
        payload = jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALGORITHM])
        return payload
    except jwt.ExpiredSignatureError:
        return None
    except jwt.InvalidTokenError:
        return None

def get_token_from_header():
    """Extract token from Authorization header"""
    auth_header = request.headers.get('Authorization')
    if auth_header and auth_header.startswith('Bearer '):
        return auth_header.split(' ')[1]
    return None

def _authenticate_request(required_roles=None, required_scope=None):
    """Validate auth token and optional role/scope requirements."""
    if _is_local_mode_enabled():
        local_user_id = os.environ.get('POS_LOCAL_USER_ID', 'user_1')
        local_role = os.environ.get('POS_LOCAL_USER_ROLE', 'restaurant_owner')
        local_restaurant_id = os.environ.get('POS_LOCAL_RESTAURANT_ID', 'rest_1')
        local_scope = os.environ.get('POS_LOCAL_APP_SCOPE', 'web')

        if required_roles is not None and local_role not in required_roles:
            return None, (jsonify({'error': 'Insufficient permissions'}), 403)

        if required_scope is not None and local_scope != required_scope:
            return None, (jsonify({'error': f'App scope "{required_scope}" is required'}), 403)

        request.user_id = local_user_id
        request.user_role = local_role
        request.restaurant_id = local_restaurant_id
        request.user_app_scope = local_scope
        return {
            'user_id': local_user_id,
            'role': local_role,
            'restaurant_id': local_restaurant_id,
            'app_scope': local_scope,
        }, None

    token = get_token_from_header()
    if not token:
        return None, (jsonify({'error': 'Token is missing'}), 401)

    payload = decode_token(token)
    if not payload:
        return None, (jsonify({'error': 'Token is invalid or expired'}), 401)

    role = payload.get('role')
    restaurant_id = payload.get('restaurant_id')

    # Backward compatibility: older tokens may not include role/restaurant claims.
    if role is None or ('restaurant_id' not in payload):
        user_id = payload.get('user_id')
        if user_id:
            try:
                from models import User
                user = User.query.get(user_id)
                if user:
                    if role is None:
                        role = user.role
                    if 'restaurant_id' not in payload:
                        restaurant_id = user.restaurant_id
            except Exception:
                pass

    if required_roles is not None and role not in required_roles:
        return None, (jsonify({'error': 'Insufficient permissions'}), 403)

    scope = payload.get('app_scope') or 'web'
    if required_scope is not None and scope != required_scope:
        return None, (jsonify({'error': f'App scope "{required_scope}" is required'}), 403)

    request.user_id = payload.get('user_id')
    request.user_role = role
    request.restaurant_id = restaurant_id
    request.user_app_scope = scope
    return payload, None

def token_required(f):
    """Decorator to protect routes with JWT authentication"""
    @wraps(f)
    def decorated(*args, **kwargs):
        _, error_response = _authenticate_request()
        if error_response:
            return error_response
        return f(*args, **kwargs)
    
    return decorated

def admin_required(f):
    """Decorator to protect admin-only routes"""
    @wraps(f)
    def decorated(*args, **kwargs):
        _, error_response = _authenticate_request(required_roles={'admin'})
        if error_response:
            return error_response
        return f(*args, **kwargs)
    
    return decorated

def roles_required(*roles):
    """Decorator for role-based route protection."""
    allowed_roles = set(roles)

    def decorator(f):
        @wraps(f)
        def decorated(*args, **kwargs):
            _, error_response = _authenticate_request(required_roles=allowed_roles)
            if error_response:
                return error_response
            return f(*args, **kwargs)

        return decorated

    return decorator

def waiter_or_staff_or_owner_required(f):
    """Decorator for waiter app dine-in operations and existing staff/owner flows."""
    return roles_required('admin', 'restaurant_owner', 'staff', 'waiter')(f)

def app_scope_required(scope):
    """Decorator to ensure token is issued for a specific app scope."""
    def decorator(f):
        @wraps(f)
        def decorated(*args, **kwargs):
            _, error_response = _authenticate_request(required_scope=scope)
            if error_response:
                return error_response
            return f(*args, **kwargs)
        return decorated
    return decorator

def get_current_user_restaurant():
    """Get restaurant_id from current authenticated user"""
    return getattr(request, 'restaurant_id', None)

def get_current_user_role():
    """Get role from current authenticated user"""
    return getattr(request, 'user_role', None)

def get_current_user_app_scope():
    """Get app scope from current authenticated token"""
    return getattr(request, 'user_app_scope', None)
