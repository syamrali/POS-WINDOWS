Param(
    [string]$PythonLauncher = "py",
    [string[]]$PreferredPythonVersions = @("3.13", "3.12", "3.11", "3.10")
)

$ErrorActionPreference = "Stop"

function Invoke-Checked {
    Param(
        [scriptblock]$Command,
        [string]$StepName
    )

    & $Command
    if ($LASTEXITCODE -ne 0) {
        throw "$StepName failed with exit code $LASTEXITCODE"
    }
}

function Resolve-PythonVersion {
    Param(
        [string]$Launcher,
        [string[]]$Versions
    )

    foreach ($version in $Versions) {
        & $Launcher "-$version" -c "import sys; print(sys.version)" *> $null
        if ($LASTEXITCODE -eq 0) {
            return $version
        }
    }

    throw "No supported Python version found via '$Launcher'. Install Python 3.10-3.13."
}

$BackendDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$VenvDir = Join-Path $BackendDir ".venv-build"
$VenvPython = Join-Path $VenvDir "Scripts\python.exe"
$BuildDir = Join-Path $BackendDir "build\pyinstaller"
$DistDir = Join-Path $BackendDir "dist"
$SpecDir = Join-Path $BackendDir "build\spec"
$RequirementsPath = Join-Path $BackendDir "requirements.txt"

Write-Host "Building POS backend executable..."
Write-Host "Backend directory: $BackendDir"

$PythonVersion = Resolve-PythonVersion -Launcher $PythonLauncher -Versions $PreferredPythonVersions
Write-Host "Using Python $PythonVersion via '$PythonLauncher'"

if (Test-Path $VenvDir) {
    Write-Host "Removing existing build virtual environment..."
    Remove-Item -Recurse -Force $VenvDir
}

Write-Host "Creating build virtual environment..."
Invoke-Checked -StepName "Virtual environment creation" -Command {
    & $PythonLauncher "-$PythonVersion" -m venv $VenvDir
}

Write-Host "Installing backend dependencies and PyInstaller..."
Invoke-Checked -StepName "Pip upgrade" -Command {
    & $VenvPython -m pip install --upgrade pip
}
Invoke-Checked -StepName "Dependency installation" -Command {
    & $VenvPython -m pip install -r $RequirementsPath pyinstaller
}

New-Item -ItemType Directory -Force -Path $BuildDir | Out-Null
New-Item -ItemType Directory -Force -Path $DistDir | Out-Null
New-Item -ItemType Directory -Force -Path $SpecDir | Out-Null

Write-Host "Running PyInstaller..."
Invoke-Checked -StepName "PyInstaller packaging" -Command {
    & $VenvPython -m PyInstaller `
        --noconfirm `
        --clean `
        --onefile `
        --name "pos-backend" `
        --distpath $DistDir `
        --workpath $BuildDir `
        --specpath $SpecDir `
        (Join-Path $BackendDir "local_server.py")
}

$OutputExe = Join-Path $DistDir "pos-backend.exe"
if (!(Test-Path $OutputExe)) {
    throw "Build failed: $OutputExe was not generated."
}

Write-Host "Backend executable created: $OutputExe"
