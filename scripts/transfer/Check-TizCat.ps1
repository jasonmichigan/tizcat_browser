# Checks TizCat and Yuzal on this computer, piece by piece, and writes a short
# report. Run it after Install-TizCat.ps1, or double-click "Check TizCat.cmd".
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File Check-TizCat.ps1 [options]
#     -Target <folder>   where TizCat is installed (default C:\Program Files\TizCat)
#     -Helper <folder>   Yuzal's helper folder (default %LOCALAPPDATA%\TizCat\Yuzal helper)
#     -NoChat            do not ask the AI engines a test question (quicker)
#     -NoBrowser         do not start TizCat for the test
#     -RestartHelper     stop Yuzal's helper and start it again, so it sees a
#                        newly saved Gemini key or newly installed programs
#     -Report <file>     where to write the report (default: the reports folder
#                        beside this file, else %LOCALAPPDATA%\TizCat\check-reports)
#     -ShortcutDir <dir> where the TizCat shortcut is (default: the desktop)
#
# It never shows or saves a key or password: for the Gemini key it says only
# whether one is saved and whether Google accepts it. It may start Yuzal's
# helper (as the desktop shortcut does), and it starts TizCat once with a
# throwaway profile in %TEMP%, which it closes and deletes; it never opens or
# changes your own TizCat profile. Its test chat with Yuzal is deleted after.
# With the engine questions it takes 2 to 10 minutes.
param(
  [string]$Target = "C:\Program Files\TizCat",
  [string]$Helper = (Join-Path $env:LOCALAPPDATA "TizCat\Yuzal helper"),
  [switch]$NoChat,
  [switch]$NoBrowser,
  [switch]$RestartHelper,
  [string]$Report = "",
  [string]$ShortcutDir = "",
  [int]$Port = 9333
)
$ErrorActionPreference = "Continue"
$ProgressPreference = "SilentlyContinue"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$Target = $Target.TrimEnd("\")
$Helper = $Helper.TrimEnd("\")
$HelperUrl = "http://127.0.0.1:5050"
$ServicesId = "genbfkjaiacbeljlbeodfphddkkdohcp"
$YuzalId = "djfdkjchianaecdfdcafangjiggdlhon"
# The two capabilities Chromium's sandbox needs on TizCat's folder (as in
# Install-TizCat.ps1); without them TizCat cannot start.
$SandboxSids = @(
  "S-1-15-3-1024-3424233489-972189580-2057154623-747635277-1604371224-316187997-3786583170-1043257646",
  "S-1-15-3-1024-2302894289-466761758-1166120688-1039016420-2430351297-4240214049-4028510897-3317428798")

$script:lines = New-Object System.Collections.Generic.List[string]
$script:counts = @{ PASS = 0; FAIL = 0; WARN = 0; INFO = 0 }
function Say([string]$status, [string]$area, [string]$detail) {
  $script:counts[$status] += 1
  $line = "{0,-4}  {1}: {2}" -f $status, $area, $detail
  if ($env:USERPROFILE) { $line = $line.Replace($env:USERPROFILE, "%USERPROFILE%") }
  $script:lines.Add($line)
  [Console]::WriteLine($line)
}
function Short([string]$text, [int]$max = 100) {
  $t = ([string]$text -replace "\s+", " ").Trim()
  if ($t.Length -gt $max) { $t = $t.Substring(0, $max) + "..." }
  return $t
}
# A program's output and error lines as plain text (Out-String would dress
# error lines up as PowerShell errors in Windows PowerShell 5.1).
function Run-Text([string]$file, [string[]]$argv) {
  return (@(& $file @argv 2>&1 | ForEach-Object { "$_" }) -join "`n")
}
function Get-Health {
  try { return Invoke-RestMethod -Uri "$HelperUrl/api/health" -TimeoutSec 3 } catch { return $null }
}
function Post-Helper([string]$path, $body) {
  $json = if ($body) { $body | ConvertTo-Json -Depth 4 } else { "{}" }
  return Invoke-RestMethod -Method Post -Uri ($HelperUrl + $path) -ContentType "application/json" -Body $json -TimeoutSec 300
}

[Console]::WriteLine("Checking TizCat in $Target ...")
[Console]::WriteLine("")

# --- The environment a program started from the desktop gets ----------------
# Windows' saved PATH (so programs installed since this window opened are
# found), the saved Gemini key, and none of the settings that belong only to
# the program running this check (a terminal tool's own CLAUDE* settings).
$env:Path = (@([Environment]::GetEnvironmentVariable("Path", "Machine"),
               [Environment]::GetEnvironmentVariable("Path", "User")) | Where-Object { $_ }) -join ";"
foreach ($name in @(Get-ChildItem Env: | Where-Object { $_.Name -like "CLAUDE*" } | ForEach-Object { $_.Name })) {
  $saved = [Environment]::GetEnvironmentVariable($name, "User")
  if (-not $saved) { $saved = [Environment]::GetEnvironmentVariable($name, "Machine") }
  if ($saved) { Set-Item -Path "Env:$name" -Value $saved } else { Remove-Item -Path "Env:$name" -ErrorAction SilentlyContinue }
}
$keyScope = $null
foreach ($scope in "User", "Machine") {
  $v = [Environment]::GetEnvironmentVariable("GEMINI_API_KEY", $scope)
  if ($v -and $v.Trim()) { $env:GEMINI_API_KEY = $v.Trim(); $keyScope = $scope; break }
}
if (-not $keyScope) { Remove-Item Env:GEMINI_API_KEY -ErrorAction SilentlyContinue }

# --- The computer --------------------------------------------------------------
$os = Get-CimInstance Win32_OperatingSystem
$ramGB = [math]::Round($os.TotalVisibleMemorySize / 1MB, 1)
$sysDrive = $env:SystemDrive.TrimEnd(":")
$freeGB = [math]::Round((Get-PSDrive -Name $sysDrive).Free / 1GB, 1)
$gpus = @(Get-CimInstance Win32_VideoController | ForEach-Object { $_.Name }) -join ", "
$bits = if ([Environment]::Is64BitOperatingSystem) { "64-bit" } else { "32-bit" }
Say INFO "Computer" ("{0} {1} (build {2}), {3} GB memory, {4} GB free on {5}:, graphics: {6}" -f $os.Caption, $bits, $os.BuildNumber, $ramGB, $freeGB, $sysDrive, $gpus)
if ($bits -ne "64-bit") { Say FAIL "Computer" "TizCat needs 64-bit Windows" }
if ($ramGB -lt 8) {
  Say WARN "Memory" "under 8 GB: the local engines will be slow; Claude and Gemini are fine"
} elseif ($ramGB -lt 12) {
  Say WARN "Memory" "under 12 GB: Full local (llama3.1:8b) will be slow; Efficient local (gemma3:4b) is fine"
}
if ($freeGB -lt 10) { Say WARN "Disk" "under 10 GB free on ${sysDrive}: the two local models need about 8.2 GB" }

# --- TizCat ----------------------------------------------------------------------
$exe = Join-Path $Target "chrome.exe"
$installed = Test-Path $exe
if ($installed) {
  $ver = (Get-Item $exe).VersionInfo.ProductVersion
  Say PASS "TizCat" "installed in $Target (version $ver)"
  $missing = @(@("Start-TizCat.ps1", "yuzal\manifest.json", "modules\services\manifest.json",
                 "modules\wallet\manifest.json", "yuzal-helper\web_dashboard.py", "yuzal-helper\requirements.txt") |
               Where-Object { -not (Test-Path (Join-Path $Target $_)) })
  if ($missing.Count) {
    Say FAIL "TizCat files" ("missing: " + ($missing -join ", ") + "; run Install-TizCat.ps1 again")
  } else {
    Say PASS "TizCat files" "Yuzal, TizCat Services, JibWallet, Yuzal's helper and the start file are there"
  }
  $acl = (& icacls $Target 2>&1 | Out-String)
  $noGrant = @($SandboxSids | Where-Object { $acl.IndexOf($_, [StringComparison]::OrdinalIgnoreCase) -lt 0 })
  if ($noGrant.Count -eq 0) {
    Say PASS "Sandbox permission" "TizCat's sandbox may read its folder"
  } else {
    Say FAIL "Sandbox permission" "missing on $Target, so TizCat cannot start; run Install-TizCat.ps1 again"
  }
} else {
  Say FAIL "TizCat" "not installed in $Target (run Install-TizCat.ps1)"
}

$deskDir = if ($ShortcutDir) { $ShortcutDir } else { [Environment]::GetFolderPath("Desktop") }
$lnk = Join-Path $deskDir "TizCat.lnk"
$startFile = Join-Path $Target "Start-TizCat.ps1"
if (Test-Path $lnk) {
  $sc = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk)
  if ($sc.Arguments.IndexOf($startFile, [StringComparison]::OrdinalIgnoreCase) -ge 0) {
    Say PASS "Desktop shortcut" "TizCat.lnk starts $startFile"
  } else {
    Say WARN "Desktop shortcut" ("TizCat.lnk does not start {0} (it runs: {1} {2})" -f $startFile, $sc.TargetPath, (Short $sc.Arguments))
  }
} else {
  Say FAIL "Desktop shortcut" "no TizCat.lnk in $deskDir; run Install-TizCat.ps1 again, or make it by hand (tizcat_transfer.docx, section C)"
}

# --- Python, for Yuzal's helper (found the way Start-TizCat.ps1 finds it) -----------
$pyExe = $null
$pyPre = @()
$pyCmd = Get-Command py -ErrorAction SilentlyContinue
if ($pyCmd) {
  $pyExe = $pyCmd.Source
  $pyPre = @("-3")
} else {
  $p = Get-Command python -ErrorAction SilentlyContinue
  if ($p -and $p.Source -notlike "*WindowsApps*") { $pyExe = $p.Source }
}
if ($pyExe) {
  $pyVer = Short (Run-Text $pyExe ($pyPre + @("--version")))
  $pyReal = Short (Run-Text $pyExe ($pyPre + @("-c", "import sys; print(sys.executable)")))
  if ($pyVer -match "Python 3\.(\d+)" -and [int]$Matches[1] -ge 11) {
    Say PASS "Python" "$pyVer ($pyReal)"
  } else {
    Say FAIL "Python" ("{0} ({1}): Yuzal's helper needs Python 3.11 or newer (3.14 is tested)" -f $pyVer, $pyReal)
  }
  $code = "import importlib.util as u; m=[x for x in ('flask','reportlab','PIL','pdfplumber','docx','pptx','openpyxl','edge_tts','ollama','faster_whisper','av','psutil') if u.find_spec(x) is None]; print('MISSING ' + ' '.join(m) if m else 'ALL')"
  $res = Short (Run-Text $pyExe ($pyPre + @("-c", $code))) 300
  if ($res -eq "ALL") {
    Say PASS "Python packages" "everything Yuzal's helper needs is installed"
  } elseif ($res -like "MISSING*") {
    Say WARN "Python packages" ("not installed yet: {0}. The helper installs them on its first start, or now: py -3 -m pip install -r `"{1}`"" -f $res.Substring(8), (Join-Path $Target "yuzal-helper\requirements.txt"))
  } else {
    Say FAIL "Python packages" ("could not check: {0}" -f $res)
  }
} else {
  Say FAIL "Python" "not found (py or python on PATH); install Python 3.14: winget install --id Python.Python.3.14 --scope user"
}

# --- Claude, through Claude Code and the person's Claude.ai account -------------------
$cl = Get-Command claude -ErrorAction SilentlyContinue
if ($cl) {
  $cv = Short (Run-Text $cl.Source @("--version"))
  Say PASS "Claude Code" ("{0} ({1})" -f $cv, $cl.Source)
  if (-not $NoChat) {
    $job = Start-Job -ScriptBlock { param($c) & $c -p "Reply with only the word OK" 2>&1 | ForEach-Object { "$_" } } -ArgumentList $cl.Source
    if (Wait-Job $job -Timeout 150) { $ans = @(Receive-Job $job) -join "`n" } else { Stop-Job $job; $ans = "(no answer in 150 seconds)" }
    Remove-Job $job -Force
    if ($ans -match "(?m)^\s*OK\.?\s*$") {
      Say PASS "Claude login" "Claude Code answered a test question with your Claude.ai account"
    } else {
      Say FAIL "Claude login" ("no answer ({0}). In a new PowerShell, run claude, log in with your Claude.ai account, then type /exit" -f (Short $ans 160))
    }
    foreach ($w in @($ans -split "`r?`n" | Where-Object { $_ -match "^\s*Warning" })) { Say WARN "Claude login" (Short $w 220) }
  }
} else {
  Say FAIL "Claude Code" "the claude command is not on PATH; install it in PowerShell: irm https://claude.ai/install.ps1 | iex"
}

# --- Local engines: Ollama and its models ------------------------------------------------
$olCmd = Get-Command ollama -ErrorAction SilentlyContinue
$olFile = Join-Path $env:LOCALAPPDATA "Programs\Ollama\ollama.exe"
$tags = $null
try { $tags = Invoke-RestMethod -Uri "http://127.0.0.1:11434/api/tags" -TimeoutSec 5 } catch { }
$models = @()
if ($tags) {
  $models = @($tags.models | ForEach-Object { $_.name })
  $list = if ($models.Count) { $models -join ", " } else { "none yet" }
  Say PASS "Ollama" "running; models: $list"
} elseif ($olCmd -or (Test-Path $olFile)) {
  Say FAIL "Ollama" "installed but not running: start Ollama from the Start menu"
} else {
  Say FAIL "Ollama" "not installed (winget install --id Ollama.Ollama); the local engines need it"
}
if ($models -contains "gemma3:4b") {
  Say PASS "Model gemma3:4b" "ready (Efficient local, and reading pages and screenshots)"
} else {
  Say FAIL "Model gemma3:4b" "not downloaded: ollama pull gemma3:4b (3.3 GB)"
}
if ($models -contains "llama3.1:8b") {
  Say PASS "Model llama3.1:8b" "ready (Full local)"
} else {
  Say WARN "Model llama3.1:8b" "not downloaded (optional, 4.9 GB, best with 16 GB memory): ollama pull llama3.1:8b"
}

# --- Gemini: is a key saved, and does Google accept it (the key is never shown) ----------------
if ($keyScope) {
  $gStatus = 0
  try {
    Invoke-WebRequest -Uri "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1" -UseBasicParsing -TimeoutSec 20 `
      -Headers @{ "x-goog-api-key" = $env:GEMINI_API_KEY } | Out-Null
    $gStatus = 200
  } catch {
    if ($_.Exception.Response) { $gStatus = [int]$_.Exception.Response.StatusCode }
  }
  $where = if ($keyScope -eq "User") { "your account's" } else { "this computer's" }
  if ($gStatus -eq 200) {
    Say PASS "Gemini key" "saved in $where Windows settings, and Google accepts it"
  } elseif ($gStatus -eq 0) {
    Say WARN "Gemini key" "saved in $where Windows settings, but Google could not be reached to test it"
  } else {
    Say FAIL "Gemini key" "saved, but Google refused it (HTTP $gStatus): make a new key at aistudio.google.com/apikey and save it with Set Gemini key.cmd"
  }
} else {
  Say WARN "Gemini key" "not saved (optional): double-click Set Gemini key.cmd in the kit folder"
}
if (Test-Path (Join-Path $Helper "gemini_api_code.txt")) {
  Say INFO "Gemini key" "a key file (gemini_api_code.txt) in the helper folder is used when no Windows setting is saved"
}

# --- Yuzal's helper ------------------------------------------------------------------------
$health = Get-Health
if ($health -and $RestartHelper) {
  # Only the helper that runs from $Helper (its log is in $Helper\log; a path
  # may be written in its short 8.3 form, so the file itself is looked for).
  $logFile = [string]$health.log_file
  $ours = $false
  if ($logFile) {
    $ours = $logFile.StartsWith($Helper + "\", [StringComparison]::OrdinalIgnoreCase) -or
            (Test-Path -LiteralPath (Join-Path $Helper ((Split-Path (Split-Path $logFile -Parent) -Leaf) + "\" + (Split-Path $logFile -Leaf))))
  }
  if ($ours) {
    foreach ($c in @(Get-NetTCPConnection -LocalPort 5050 -State Listen -ErrorAction SilentlyContinue)) {
      $proc = Get-CimInstance Win32_Process -Filter "ProcessId = $($c.OwningProcess)"
      if ($proc -and $proc.CommandLine -like "*web_dashboard.py*") {
        $parent = Get-CimInstance Win32_Process -Filter "ProcessId = $($proc.ParentProcessId)"
        Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
        if ($parent -and $parent.CommandLine -like "*web_dashboard.py*") {
          Stop-Process -Id $parent.ProcessId -Force -ErrorAction SilentlyContinue
        }
      }
    }
    for ($i = 0; $i -lt 10 -and (Get-Health); $i++) { Start-Sleep -Seconds 1 }
    $health = Get-Health
    if ($health) {
      Say WARN "Yuzal's helper" "could not be stopped; it keeps its old settings until the computer restarts"
    } else {
      Say INFO "Yuzal's helper" "stopped, to start it again with the current settings"
    }
  } else {
    Say WARN "Yuzal's helper" ("a helper from another folder answers at port 5050 (its log: {0}); it was left running" -f (Short $logFile))
  }
}
$helperSaid = $false
if (-not $health) {
  $template = Join-Path $Target "yuzal-helper"
  if (-not $pyExe) {
    Say FAIL "Yuzal's helper" "cannot start without Python"
    $helperSaid = $true
  } elseif (-not (Test-Path (Join-Path $template "web_dashboard.py"))) {
    Say FAIL "Yuzal's helper" "its files are missing from $template; run Install-TizCat.ps1 again"
    $helperSaid = $true
  } else {
    # As Start-TizCat.ps1 does: refresh the helper's code, keep its memory and logs.
    New-Item -ItemType Directory -Force -Path $Helper | Out-Null
    & robocopy $template $Helper /E /NFL /NDL /NJH /NJS /NP | Out-Null
    $env:JEEP_NO_BROWSER = "1"
    $hp = Start-Process -FilePath $pyExe -ArgumentList ($pyPre + @("web_dashboard.py")) -WorkingDirectory $Helper -WindowStyle Hidden -PassThru
    [Console]::WriteLine("      Starting Yuzal's helper (a first start may install Python packages: up to 10 minutes) ...")
    $deadline = (Get-Date).AddMinutes(10)
    while (-not $health -and (Get-Date) -lt $deadline -and -not $hp.HasExited) {
      Start-Sleep -Seconds 3
      $health = Get-Health
    }
    if (-not $health -and $hp.HasExited) {
      Say FAIL "Yuzal's helper" ("stopped right after starting. To see why, run in PowerShell: cd `"{0}`"; `$env:JEEP_NO_BROWSER='1'; py -3 web_dashboard.py" -f $Helper)
      $helperSaid = $true
    }
  }
}
if ($health -and $health.ok) {
  Say PASS "Yuzal's helper" "answers at $HelperUrl"
} elseif (-not $helperSaid) {
  Say FAIL "Yuzal's helper" "does not answer at $HelperUrl"
}

$claudeOk = $false
$geminiOk = $false
$localOk = @()
if ($health) {
  $roster = @()
  try { $roster = @((Invoke-RestMethod -Uri "$HelperUrl/api/engines?refresh=1" -TimeoutSec 60).engines) } catch { }
  $claudeRow = $roster | Where-Object { $_.engine -eq "claude" } | Select-Object -First 1
  $claudeOk = [bool]($claudeRow -and $claudeRow.available)
  $geminiRows = @($roster | Where-Object { $_.engine -eq "gemini" -and $_.available })
  $geminiOk = [bool]$geminiRows.Count
  # The quick Gemini model, as the person is asked to try.
  $geminiPick = @($geminiRows | Where-Object { $_.model -like "*flash*" }) + $geminiRows | Select-Object -First 1
  $geminiModel = if ($geminiPick) { [string]$geminiPick.model } else { "" }
  $localOk = @($roster | Where-Object { $_.engine -eq "local-ai" -and $_.available } | ForEach-Object { $_.model })
  $localText = if ($localOk.Count) { $localOk -join ", " } else { "none" }
  Say INFO "Yuzal's engines" ("Claude: {0}; Gemini: {1}; local: {2}" -f $(if ($claudeOk) { "yes" } else { "no" }), $(if ($geminiOk) { "yes" } else { "no" }), $localText)
  if ($cl -and -not $claudeOk) {
    Say WARN "Yuzal's engines" "the helper does not see Claude Code (it started before Claude Code was installed): run this check again with -RestartHelper"
  }
  if ($keyScope -and -not $geminiOk) {
    Say WARN "Yuzal's engines" "the helper does not see the Gemini key (it started before the key was saved): run this check again with -RestartHelper"
  }
}

# --- Ask each engine one question through the helper, as Yuzal does -----------------------------
function Ask-Yuzal([string]$label, [hashtable]$body) {
  $body["message"] = "This is a setup check. Reply with only the word OK."
  $body["page_state"] = @{}
  # A busy service (HTTP 429 or 503) is asked once more, ten seconds later.
  for ($try = 1; $try -le 2; $try++) {
    $t0 = Get-Date
    try {
      $d = Post-Helper "/api/chat" $body
    } catch {
      Say FAIL "Yuzal, $label" ("the helper did not answer: {0}" -f (Short $_.Exception.Message))
      return
    }
    $secs = [int]((Get-Date) - $t0).TotalSeconds
    $msg = Short ([string]$d.message_to_user) 80
    $why = [string]$d.reasoning
    $busy = $why -match "http-(429|503)$"
    if (-not ($busy -and $try -eq 1)) { break }
    Start-Sleep -Seconds 10
  }
  # Failed answers say so in "reasoning": error, parse-error, ollama-error,
  # gemini-error, gemini-http-<code>, no-key or empty.
  if ($busy) {
    Say WARN "Yuzal, $label" ("the service was busy ({0}); try again later: {1}" -f $why, $msg)
  } elseif ($why -eq "parse-error" -and $msg) {
    Say WARN "Yuzal, $label" ("answered in {0} s, but not in Yuzal's usual form: {1}" -f $secs, $msg)
  } elseif (-not $msg -or $why -match "error|http-\d+|^no-key$|^empty$") {
    Say FAIL "Yuzal, $label" ("no answer ({0}): {1}" -f $why, $msg)
  } else {
    Say PASS "Yuzal, $label" ("answered in {0} s: {1}" -f $secs, $msg)
  }
}
if ($health -and -not $NoChat) {
  [Console]::WriteLine("      Asking each engine a test question (the first local answer loads the model) ...")
  try { Post-Helper "/api/threads/new" $null | Out-Null } catch { }
  # The choices as Yuzal's engine menu sends them (engine, mode, model).
  if ($claudeOk) { Ask-Yuzal "Claude Haiku" @{ engine = "claude"; mode = "fast"; model = "haiku" } }
  if ($localOk -contains "gemma3:4b") { Ask-Yuzal "gemma3:4b (local)" @{ engine = "local-ai"; mode = "fast"; model = "gemma3:4b" } }
  if ($localOk -contains "llama3.1:8b") { Ask-Yuzal "llama3.1:8b (local)" @{ engine = "local-ai"; mode = "fast"; model = "llama3.1:8b" } }
  if ($geminiOk) { Ask-Yuzal "Gemini ($geminiModel)" @{ engine = "gemini"; mode = "fast"; model = $geminiModel } }
  # The test chat is not kept in Yuzal's history.
  try {
    $cur = (Invoke-RestMethod -Uri "$HelperUrl/api/threads" -TimeoutSec 10).current
    if ($cur) { Post-Helper "/api/threads/delete" @{ id = $cur } | Out-Null }
    Post-Helper "/api/threads/new" $null | Out-Null
  } catch { }
}

# --- Start TizCat once, with a throwaway profile, and see that its parts load ------------------
if ($installed -and -not $NoBrowser) {
  while (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue) { $Port++ }
  $profileDir = Join-Path $env:TEMP ("tizcat-check-" + (Get-Date -Format "yyyyMMdd-HHmmss"))
  [Console]::WriteLine("      Starting TizCat with a throwaway profile (a window opens for a moment) ...")
  $browser = Start-Process -FilePath $exe -PassThru -ArgumentList @(
    "--user-data-dir=`"$profileDir`"", "--remote-debugging-port=$Port",
    "--no-first-run", "--no-default-browser-check", "about:blank")
  $svc = $false
  $yz = $false
  $deadline = (Get-Date).AddSeconds(60)
  while ((Get-Date) -lt $deadline -and -not ($svc -and $yz) -and -not $browser.HasExited) {
    Start-Sleep -Seconds 1
    try {
      $urls = @((Invoke-RestMethod -Uri "http://127.0.0.1:$Port/json/list" -TimeoutSec 3) | ForEach-Object { $_.url })
      $svc = [bool]@($urls | Where-Object { $_ -like "*$ServicesId*" }).Count
      $yz = [bool]@($urls | Where-Object { $_ -like "*$YuzalId*" }).Count
    } catch { }
  }
  $version = ""
  try { $version = (Invoke-RestMethod -Uri "http://127.0.0.1:$Port/json/version" -TimeoutSec 3).Browser } catch { }
  if ($version) {
    Say PASS "TizCat start" "TizCat runs ($version)"
    if ($svc) { Say PASS "TizCat Services" "loads in a new profile (sync, Rewards)" }
    else { Say FAIL "TizCat Services" "did not load in a new profile within 60 seconds" }
    if ($yz) { Say PASS "Yuzal" "loads in a new profile" }
    else { Say FAIL "Yuzal" "did not load in a new profile within 60 seconds" }
  } elseif ($browser.HasExited) {
    Say FAIL "TizCat start" "TizCat closed right after starting; run Install-TizCat.ps1 again (sandbox permission)"
  } else {
    Say FAIL "TizCat start" "TizCat did not answer within 60 seconds"
  }
  # Close only this test TizCat (matched by its throwaway profile), then delete the profile.
  Stop-Process -Id $browser.Id -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 2
  Get-CimInstance Win32_Process -Filter "Name = 'chrome.exe'" |
    Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($profileDir, [StringComparison]::OrdinalIgnoreCase) -ge 0 } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  for ($i = 0; $i -lt 15 -and (Test-Path $profileDir); $i++) {
    Remove-Item $profileDir -Recurse -Force -ErrorAction SilentlyContinue
    if (Test-Path $profileDir) { Start-Sleep -Seconds 1 }
  }
}

# --- The report ------------------------------------------------------------------------------
$summary = "Summary: {0} passed, {1} failed, {2} warnings." -f $script:counts.PASS, $script:counts.FAIL, $script:counts.WARN
$opts = @()
if ($NoChat) { $opts += "-NoChat" }
if ($NoBrowser) { $opts += "-NoBrowser" }
if ($RestartHelper) { $opts += "-RestartHelper" }
$text = @("TizCat check on $env:COMPUTERNAME, $(Get-Date -Format 'yyyy-MM-dd HH:mm')",
          "TizCat folder: $Target",
          "Options: $(if ($opts.Count) { $opts -join ' ' } else { 'none' })",
          "") + $script:lines + @("", $summary)
$name = "check-{0}-{1}.txt" -f $env:COMPUTERNAME, (Get-Date -Format "yyyyMMdd-HHmmss")
$candidates = @()
if ($Report) { $candidates += $Report }
$candidates += Join-Path (Join-Path $PSScriptRoot "reports") $name
$candidates += Join-Path (Join-Path $env:LOCALAPPDATA "TizCat\check-reports") $name
$written = $null
foreach ($file in $candidates) {
  try {
    New-Item -ItemType Directory -Force -Path (Split-Path $file -Parent) -ErrorAction Stop | Out-Null
    Set-Content -Path $file -Value $text -Encoding UTF8 -ErrorAction Stop
    $written = $file
    break
  } catch { }
}
[Console]::WriteLine("")
[Console]::WriteLine($summary)
if ($written) { [Console]::WriteLine("Report: $written") } else { [Console]::WriteLine("The report could not be saved.") }
if ($script:counts.FAIL) { exit 1 } else { exit 0 }
