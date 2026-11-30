# Saves your Gemini API key on this computer, for Yuzal, as the Windows
# setting GEMINI_API_KEY (for your Windows account only). You paste the key in
# this window; it shows as stars, is checked with Google, and is not written to
# any file or shown anywhere. Double-click "Set Gemini key.cmd" (it runs this).
$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
trap {
  Write-Host "Something went wrong: $($_.Exception.Message)" -ForegroundColor Red
  Read-Host "Press Enter to close"
  exit 1
}

Write-Host ""
Write-Host "Gemini key for Yuzal" -ForegroundColor Cyan
Write-Host "1. Open https://aistudio.google.com/apikey and sign in with your Google account."
Write-Host "2. Click Create API key (or copy an existing one)."
Write-Host "3. Paste it below (right-click or Ctrl+V) and press Enter. It shows as stars."
Write-Host "   Press Enter without a key to change nothing."
Write-Host ""
$secure = Read-Host -AsSecureString "Gemini key"
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try {
  $key = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
} finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
}
$key = $key.Trim().Trim('"').Trim("'").Trim()
if (-not $key) {
  Write-Host "Nothing was changed."
  Read-Host "Press Enter to close"
  exit 0
}

# Ask Google whether it accepts the key (it lists models, which costs nothing).
$status = 0
try {
  Invoke-WebRequest -Uri "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1" -UseBasicParsing -TimeoutSec 20 `
    -Headers @{ "x-goog-api-key" = $key } | Out-Null
  $status = 200
} catch {
  if ($_.Exception.Response) { $status = [int]$_.Exception.Response.StatusCode }
}
if ($status -ne 200 -and $status -ne 0) {
  $key = $null
  Write-Host "Google did not accept this key (HTTP $status). Nothing was saved." -ForegroundColor Red
  Write-Host "Check that you copied the whole key, or make a new one, then run this again."
  Read-Host "Press Enter to close"
  exit 1
}

[Environment]::SetEnvironmentVariable("GEMINI_API_KEY", $key, "User")
$key = $null
if ($status -eq 200) {
  Write-Host "Saved. Google accepts the key." -ForegroundColor Green
} else {
  Write-Host "Saved. Google could not be reached to test it; it is tested again when Yuzal uses it." -ForegroundColor Yellow
}
Write-Host "Yuzal's helper reads the key when it starts: restart the computer, or restart the helper"
Write-Host "(Check-TizCat.ps1 -RestartHelper). Then choose a Gemini engine in Yuzal."
Write-Host "To remove the key later, delete GEMINI_API_KEY in Edit environment variables for your account."
Read-Host "Press Enter to close"
