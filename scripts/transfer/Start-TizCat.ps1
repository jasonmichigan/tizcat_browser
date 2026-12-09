# Starts TizCat on this computer, with Yuzal's helper. The desktop shortcut
# runs this file:
#   powershell -WindowStyle Hidden -ExecutionPolicy Bypass -File "C:\Program Files\TizCat\Start-TizCat.ps1"
#
# 1. Yuzal's helper (a small Python program, the AI part of Yuzal) is copied
#    from this folder to your own folder the first time, and again after an
#    update, because it writes its logs and memory next to itself and
#    C:\Program Files is read-only for everyday use.
# 2. The helper is started in the background if it is not running yet (it
#    answers at http://127.0.0.1:5050). Without Python, TizCat still starts,
#    and Yuzal still works with a model on this PC (the Local AI helper,
#    which needs no Python); only voice, files and chat history wait.
# 3. TizCat starts with its own profile, apart from Chrome's.
param(
  [string]$UserData = (Join-Path $env:LOCALAPPDATA "TizCat\User Data"),
  [string]$Helper = (Join-Path $env:LOCALAPPDATA "TizCat\Yuzal helper"),
  [string[]]$Extra = @()
)
$ErrorActionPreference = "Continue"
$app = $PSScriptRoot
$exe = Join-Path $app "chrome.exe"
if (-not (Test-Path $exe)) { throw "TizCat is not in $app" }

# 1. The helper's code, refreshed from this folder; its logs and memory stay.
$template = Join-Path $app "yuzal-helper"
if (Test-Path $template) {
  New-Item -ItemType Directory -Force -Path $Helper | Out-Null
  robocopy $template $Helper /E /NFL /NDL /NJH /NJS /NP | Out-Null
}

# 2. The helper, unless it is already running.
$healthy = $false
try { $healthy = [bool](Invoke-RestMethod -Uri "http://127.0.0.1:5050/api/health" -TimeoutSec 2).ok } catch { }
# Python's own launcher (py.exe) first; a "python" inside WindowsApps is only
# Windows' shortcut to the Microsoft Store, not Python.
$python = $null
$pyArgs = @("web_dashboard.py")
$py = Get-Command py -ErrorAction SilentlyContinue
if ($py) {
  $python = $py.Source
  $pyArgs = @("-3", "web_dashboard.py")
} else {
  $p = Get-Command python -ErrorAction SilentlyContinue
  if ($p -and $p.Source -notlike "*WindowsApps*") { $python = $p.Source }
}
if (-not $healthy -and $python -and (Test-Path (Join-Path $Helper "web_dashboard.py"))) {
  $env:JEEP_NO_BROWSER = "1"   # the helper must not open its old browser window
  Start-Process -FilePath $python -ArgumentList $pyArgs -WorkingDirectory $Helper -WindowStyle Hidden
}

# Yuzal's Local AI helper (checks the PC, installs and runs local models):
# built and registered for this Windows user when it is new or changed.
$localAi = Join-Path $app "localai\build.ps1"
if (Test-Path $localAi) {
  try { & $localAi | Out-Null } catch { }
}

# 3. TizCat.
$argv = @("--user-data-dir=`"$UserData`"") + $Extra
Start-Process -FilePath $exe -ArgumentList $argv
