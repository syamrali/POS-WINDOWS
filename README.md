# Local Windows POS (Single Restaurant)

This project is now scoped to:

- Windows native desktop app (Electron)
- Local backend (Flask) only
- Local SQLite database only
- Single restaurant setup
- No cloud server or cloud database
- No admin panel, no login page, no waiter app, no QR ordering
- Billing + KOT printing using local printers

## Main folders

- `frontend/` React + Electron desktop app
- `backend/` Flask backend + local database bootstrap

## Run locally (development)

1. Install frontend dependencies:

```powershell
cd frontend
npm install
```

2. Install backend dependencies:

```powershell
cd ..\backend
py -3.13 -m pip install -r requirements.txt
```

3. Start desktop app:

```powershell
cd ..\frontend
npm run electron:dev
```

## Build Windows installer EXE

From `frontend/`:

```powershell
npm run electron:build:win
```

This builds:

1. Backend EXE (`backend/dist/pos-backend.exe`)
2. Frontend production build
3. Windows NSIS installer (`frontend/dist-electron`)

## Local database details

- DB type: SQLite
- DB file: `pos_database.db`
- Created automatically on first app start
- Runtime data directory: Electron userData folder (`POS_DATA_DIR`)

See also:

- [LOCAL_WINDOWS_SETUP.md](./LOCAL_WINDOWS_SETUP.md)
