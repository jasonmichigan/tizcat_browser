# Builds TizCat's Local AI helper and tells TizCat where it is.
#
#   powershell -ExecutionPolicy Bypass -File localai\build.ps1
#
# 1. Compiles TizCatLocalAI.cs with the C# compiler that is part of Windows
#    (.NET Framework 4.8), so nothing has to be installed first.
# 2. Puts it in %LOCALAPPDATA%\TizCat\Local AI\helper, next to its native
#    messaging manifest, which lets only Yuzal start it.
# 3. Registers it for the current Windows user (no administrator rights):
#    HKCU\Software\Chromium\NativeMessagingHosts\com.tizcat.localai, the key
#    TizCat reads (chrome\browser\extensions\api\messaging\launch_context_win.cc).
#
# run.ps1 and install.ps1 call this; it does nothing when the helper is
# already up to date. -Check only reports whether a rebuild is due.
param([switch]$Check, [switch]$Force)
$ErrorActionPreference = "Stop"

$src = Join-Path $PSScriptRoot "TizCatLocalAI.cs"
$helperDir = Join-Path $env:LOCALAPPDATA "TizCat\Local AI\helper"
$exe = Join-Path $helperDir "tizcat-local-ai.exe"
$manifest = Join-Path $helperDir "com.tizcat.localai.json"
$hostName = "com.tizcat.localai"
$yuzalId = "djfdkjchianaecdfdcafangjiggdlhon"
$csc = Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\csc.exe"
$fw = Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319"

$stamp = Join-Path $helperDir "source.sha256"
$srcHash = (Get-FileHash $src -Algorithm SHA256).Hash
$upToDate = (Test-Path $exe) -and (Test-Path $stamp) -and ((Get-Content $stamp -Raw).Trim() -eq $srcHash)
if ($Check) { if ($upToDate) { "up to date" } else { "rebuild due" }; return }

New-Item -ItemType Directory -Force -Path $helperDir | Out-Null
if (-not $upToDate -or $Force) {
  if (-not (Test-Path $csc)) { throw "The C# compiler of .NET Framework 4.8 is missing ($csc)." }
  $tmp = Join-Path $env:TEMP ("tizcat-local-ai-" + [guid]::NewGuid().ToString("N") + ".exe")
  $refs = @("System.Web.Extensions.dll", "System.Management.dll", "System.IO.Compression.dll",
            "System.IO.Compression.FileSystem.dll") | ForEach-Object { "/r:" + (Join-Path $fw $_) }
  $out = & $csc /nologo /target:exe /platform:anycpu /optimize+ /utf8output "/out:$tmp" @refs $src 2>&1
  if ($LASTEXITCODE -ne 0) { $out | Out-String | Write-Host; throw "The helper did not compile." }
  # A download in progress runs this very file; wait for it rather than fail.
  $copied = $false
  for ($i = 0; $i -lt 20 -and -not $copied; $i++) {
    try { Copy-Item $tmp $exe -Force; $copied = $true } catch { Start-Sleep -Milliseconds 500 }
  }
  Remove-Item $tmp -ErrorAction SilentlyContinue
  if (-not $copied) { throw "The helper is in use (a download is running); try again when it ends." }
  Set-Content -Path $stamp -Value $srcHash -NoNewline
  "Built $exe"
}

$json = [ordered]@{
  name = $hostName
  description = "TizCat Local AI helper: checks this PC, installs local AI models, runs the engine."
  path = "tizcat-local-ai.exe"
  type = "stdio"
  allowed_origins = @("chrome-extension://$yuzalId/")
} | ConvertTo-Json
[IO.File]::WriteAllText($manifest, $json, (New-Object Text.UTF8Encoding($false)))

$key = "HKCU:\Software\Chromium\NativeMessagingHosts\$hostName"
New-Item -Path $key -Force | Out-Null
Set-Item -Path $key -Value $manifest
"Registered $hostName for Yuzal"
