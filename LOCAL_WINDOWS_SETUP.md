# Local Windows POS Mode (Single Restaurant)

This repository is now configured for a local-only desktop mode:

- No cloud backend
- No cloud database
- No login/admin/waiter/QR flow in local mode
- Single restaurant (`rest_1`)
- Billing + KOT with local printers

## Runtime behavior

- Electron starts a local backend process automatically.
- Backend runs in `POS_LOCAL_MODE=1`.
- Database is SQLite and is created automatically on first launch.
- Data path defaults to Electron `userData` folder (`POS_DATA_DIR`).

## Development run

1. Install frontend dependencies:

```powershell
cd frontend
npm install
```

2. Install backend dependencies in your Python environment:

```powershell
cd ..\backend
py -3.13 -m pip install -r requirements.txt
```

3. Start desktop app:

```powershell
cd ..\frontend
npm run electron:dev
```

Optional: if backend packages are in a custom Python path/venv, set:

```powershell
$env:POS_BACKEND_PYTHON = "C:\path\to\python.exe"
```

## Build single installer EXE

From `frontend/`:

```powershell
npm run electron:build:win
```

Notes:

- Backend EXE build prefers Python `3.13` (then 3.12/3.11/3.10).
- If Python `3.14` is default on your machine, the script still auto-selects `3.13` when available.

This command does:

1. Builds backend EXE using `backend/build_backend_exe.ps1` (PyInstaller)
2. Builds frontend
3. Creates Windows NSIS installer

Output folder:

- `frontend/dist-electron/`

Installer file:

- `Quick Billing POS Setup <version>.exe`

## Notes

- Backend executable is bundled into app resources as `backend/pos-backend.exe`.
- On first run, backend auto-initializes database schema and seed data.
