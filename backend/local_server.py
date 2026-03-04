import os
from pathlib import Path


def _is_truthy(value: str) -> bool:
    return str(value or "").strip().lower() in {"1", "true", "yes", "on"}


def _configure_local_environment() -> None:
    os.environ.setdefault("POS_LOCAL_MODE", "1")
    os.environ.setdefault("POS_LOCAL_USER_ID", "user_1")
    os.environ.setdefault("POS_LOCAL_USER_ROLE", "restaurant_owner")
    os.environ.setdefault("POS_LOCAL_RESTAURANT_ID", "rest_1")
    os.environ.setdefault("POS_LOCAL_APP_SCOPE", "web")

    data_dir_env = os.environ.get("POS_DATA_DIR")
    if data_dir_env:
        data_dir = Path(data_dir_env).expanduser().resolve()
    else:
        data_dir = Path(__file__).resolve().parent

    data_dir.mkdir(parents=True, exist_ok=True)
    db_path = data_dir / "pos_database.db"
    uploads_path = data_dir / "uploads"
    uploads_path.mkdir(parents=True, exist_ok=True)

    os.environ.setdefault("DATABASE_URL", f"sqlite:///{db_path.as_posix()}")
    os.environ.setdefault("UPLOADS_DIR", str(uploads_path))


_configure_local_environment()

from app import app  # noqa: E402
from init_db import init_database  # noqa: E402


def main() -> None:
    with app.app_context():
        init_database()

    port = int(os.environ.get("POS_BACKEND_PORT", "5000"))
    debug = _is_truthy(os.environ.get("POS_BACKEND_DEBUG", "0"))
    app.run(host="127.0.0.1", port=port, debug=debug, use_reloader=False)


if __name__ == "__main__":
    main()
