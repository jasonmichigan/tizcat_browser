# Installs TizCat on this computer, in C:\Program Files\TizCat, from the
# TizCat-*.zip beside this file, and puts a TizCat shortcut on your desktop.
# Double-click "Install TizCat.cmd" (it runs this file). Windows asks once for
# permission, because C:\Program Files needs an administrator.
# Running it again installs a newer zip over the old TizCat; your bookmarks,
# settings and Yuzal's memory are kept (they are not in C:\Program Files).
param(
  [string]$Target = "C:\Program Files\TizCat",
  [string]$Zip = "",
  [switch]$Elevated,      # the part that runs as administrator
  [switch]$NoAdmin,       # install without asking for administrator rights (a folder of your own)
  [string]$ShortcutDir = ""
)
$ErrorActionPreference = "Stop"

# The two capabilities Chromium's sandbox needs on TizCat's folder
# ("chromeInstallFiles" and "lpacChromeInstallFiles"); without them TizCat
# cannot start. Chrome's and Brave's installers grant the same.
$SandboxSids = @(
  "S-1-15-3-1024-3424233489-972189580-2057154623-747635277-1604371224-316187997-3786583170-1043257646",
  "S-1-15-3-1024-2302894289-466761758-1166120688-1039016420-2430351297-4240214049-4028510897-3317428798")

function Install-Files([string]$zipFile, [string]$to) {
  $running = Get-Process chrome -ErrorAction SilentlyContinue |
    Where-Object { $_.Path -and $_.Path.StartsWith($to, [StringComparison]::OrdinalIgnoreCase) }
  if ($running) { throw "TizCat is open. Close every TizCat window, then run the installer again." }
  if (Test-Path $to) { Remove-Item $to -Recurse -Force }
  New-Item -ItemType Directory -Force -Path $to | Out-Null
  "Unpacking TizCat into $to ..."
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [System.IO.Compression.ZipFile]::ExtractToDirectory($zipFile, $to)
  # Files that came from the internet carry a "blocked" mark; these are TizCat's own.
  Get-ChildItem $to -Recurse -File | Unblock-File
  foreach ($sid in $SandboxSids) {
    icacls $to /grant "*${sid}:(OI)(CI)(RX)" | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Could not let TizCat's sandbox read $to (icacls $LASTEXITCODE)." }
  }
  "TizCat is installed in $to"
}

if ($Elevated) {
  # The administrator part: only the files in C:\Program Files.
  try {
    Install-Files $Zip $Target
    exit 0
  } catch {
    Write-Host $_ -ForegroundColor Red
    Read-Host "Press Enter to close"
    exit 1
  }
}

# The newest TizCat zip beside this file.
$zipFile = Get-ChildItem -Path $PSScriptRoot -Filter "TizCat-*.zip" | Sort-Object Name -Descending | Select-Object -First 1
if (-not $zipFile) { throw "There is no TizCat-*.zip next to this file." }

# A copy on this computer first: it unpacks faster from the disk, and the
# administrator part may not see Google Drive's G: drive.
$work = Join-Path $env:TEMP "TizCat-install"
New-Item -ItemType Directory -Force -Path $work | Out-Null
"Copying $($zipFile.Name) from Google Drive to this computer (about 250 MB)..."
$localZip = Join-Path $work $zipFile.Name
Copy-Item $zipFile.FullName $localZip -Force
Copy-Item $PSCommandPath (Join-Path $work "Install-TizCat.ps1") -Force

if ($NoAdmin) {
  Install-Files $localZip $Target
} else {
  "Windows will ask for permission to install into $Target ..."
  $p = Start-Process powershell -Verb RunAs -Wait -PassThru -ArgumentList @(
    "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "`"$(Join-Path $work 'Install-TizCat.ps1')`"",
    "-Elevated", "-Target", "`"$Target`"", "-Zip", "`"$localZip`"")
  if ($p.ExitCode -ne 0) { throw "The installation did not finish (see the other window)." }
}
Remove-Item $localZip -Force -ErrorAction SilentlyContinue

# The desktop shortcut, for you (not for the administrator account).
$dir = if ($ShortcutDir) { $ShortcutDir } else { [Environment]::GetFolderPath("Desktop") }
$lnk = Join-Path $dir "TizCat.lnk"
$shell = New-Object -ComObject WScript.Shell
$s = $shell.CreateShortcut($lnk)
$s.TargetPath = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"
$s.Arguments = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$(Join-Path $Target 'Start-TizCat.ps1')`""
$s.WorkingDirectory = $Target
$s.IconLocation = "$(Join-Path $Target 'chrome.exe'),0"
$s.Description = "TizCat"
$s.Save()
"Desktop shortcut: $lnk"
"Done. Double-click TizCat on your desktop to start it."
