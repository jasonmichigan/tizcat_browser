# Windows UI Automation for TizCat's own (non-web) parts, used by
# tests\browser-ui-live.js: the address bar and the profile menu are drawn by
# the browser itself, so a page cannot see them.
#   ui-helper.ps1 -Action omnibox  -ProcessId <browser pid>
#   ui-helper.ps1 -Action type     -ProcessId <pid> -Text "TizCat://extensions"
#   ui-helper.ps1 -Action copy     -ProcessId <pid>        (address bar text as copied)
#   ui-helper.ps1 -Action avatar   -ProcessId <pid>        (opens the profile menu)
#   ui-helper.ps1 -Action names    -ProcessId <pid>        (every name on screen)
#   ui-helper.ps1 -Action invoke   -ProcessId <pid> -Text "<button name>"
#   ui-helper.ps1 -Action shot     -ProcessId <pid> -Text <png path>
param([string]$Action, [int]$ProcessId, [string]$Text = "")
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms, System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class TizCatWin {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, uint d, UIntPtr e);
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
}
"@
$A = [System.Windows.Automation.AutomationElement]
$P = [System.Windows.Automation.AutomationElement]
$Scope = [System.Windows.Automation.TreeScope]

function Windows-Of([int]$id) {
  $cond = New-Object System.Windows.Automation.PropertyCondition($P::ProcessIdProperty, $id)
  return @($A::RootElement.FindAll($Scope::Children, $cond))
}

function Main-Window([int]$id) {
  foreach ($w in (Windows-Of $id)) {
    if ($w.Current.ClassName -like "Chrome_WidgetWin*" -and $w.Current.Name) { return $w }
  }
  throw "no TizCat window for process $id"
}

function Front($w) {
  $h = [IntPtr]$w.Current.NativeWindowHandle
  [TizCatWin]::ShowWindow($h, 9) | Out-Null
  [TizCatWin]::SetForegroundWindow($h) | Out-Null
  Start-Sleep -Milliseconds 400
  # Keys go to whatever window is in front: never type unless it is this one.
  if ([TizCatWin]::GetForegroundWindow() -ne $h) { throw "the test window is not in front; no keys sent" }
}

function Omnibox($w) {
  $cond = New-Object System.Windows.Automation.AndCondition(
    (New-Object System.Windows.Automation.PropertyCondition($P::ControlTypeProperty, [System.Windows.Automation.ControlType]::Edit)),
    (New-Object System.Windows.Automation.PropertyCondition($P::NameProperty, "Address and search bar")))
  $box = $w.FindFirst($Scope::Descendants, $cond)
  if (-not $box) { throw "no address bar" }
  return $box
}

function Value-Of($el) {
  return $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value
}

# Presses a button the way UI Automation allows for its kind: a plain button
# is invoked, a menu button (the profile button) expanded, a toggle toggled.
function Press($el, $window) {
  $o = $null
  try {
    if ($el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$o)) { $o.Invoke(); return "invoked" }
    if ($el.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$o)) { $o.Expand(); return "expanded" }
  } catch {
    # Some buttons (the profile button) refuse these: a real click below.
  }
  if (-not $window) { throw "no way to press $($el.Current.Name)" }
  # A real mouse click in the middle of the button, only with this window in
  # front; the pointer goes back where it was.
  Front $window
  $r = $el.Current.BoundingRectangle
  $was = New-Object TizCatWin+POINT
  [TizCatWin]::GetCursorPos([ref]$was) | Out-Null
  [TizCatWin]::SetCursorPos([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2)) | Out-Null
  Start-Sleep -Milliseconds 150
  [TizCatWin]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
  [TizCatWin]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 300
  [TizCatWin]::SetCursorPos($was.X, $was.Y) | Out-Null
  return "clicked"
}

switch ($Action) {
  "omnibox" { Value-Of (Omnibox (Main-Window $ProcessId)) }
  "type" {
    $w = Main-Window $ProcessId
    Front $w
    [System.Windows.Forms.SendKeys]::SendWait("^l")
    Start-Sleep -Milliseconds 300
    [System.Windows.Forms.SendKeys]::SendWait(($Text -replace '([+^%~(){}\[\]])', '{$1}'))
    Start-Sleep -Milliseconds 500
    [System.Windows.Forms.SendKeys]::SendWait("{ENTER}")
    Start-Sleep -Milliseconds 2500
    Value-Of (Omnibox $w)
  }
  "copy" {
    $w = Main-Window $ProcessId
    Front $w
    [System.Windows.Forms.Clipboard]::Clear()
    [System.Windows.Forms.SendKeys]::SendWait("^l")
    Start-Sleep -Milliseconds 300
    [System.Windows.Forms.SendKeys]::SendWait("^c")
    Start-Sleep -Milliseconds 500
    [System.Windows.Forms.SendKeys]::SendWait("{ESC}")
    [System.Windows.Forms.Clipboard]::GetText()
  }
  "avatar" {
    # A click through UI Automation, not keys: no need to be in front.
    $w = Main-Window $ProcessId
    $cond = New-Object System.Windows.Automation.PropertyCondition($P::ClassNameProperty, "AvatarToolbarButton")
    $b = $w.FindFirst($Scope::Descendants, $cond)
    if (-not $b) { throw "no profile button" }
    $how = Press $b $w
    Start-Sleep -Milliseconds 1500
    "opened ($how)"
  }
  "names" {
    foreach ($w in (Windows-Of $ProcessId)) {
      foreach ($e in $w.FindAll($Scope::Descendants, [System.Windows.Automation.Condition]::TrueCondition)) {
        $n = $e.Current.Name
        if ($n) { "{0}|{1}" -f $e.Current.ControlType.ProgrammaticName.Replace("ControlType.", ""), $n }
      }
    }
  }
  "invoke" {
    foreach ($w in (Windows-Of $ProcessId)) {
      $cond = New-Object System.Windows.Automation.PropertyCondition($P::NameProperty, $Text)
      $e = $w.FindFirst($Scope::Descendants, $cond)
      if ($e) {
        Press $e
        return
      }
    }
    throw "nothing named $Text"
  }
  "shot" {
    $w = Main-Window $ProcessId
    $r = $w.Current.BoundingRectangle
    $bmp = New-Object System.Drawing.Bitmap([int]$r.Width, [int]$r.Height)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen([int]$r.X, [int]$r.Y, 0, 0, $bmp.Size)
    $bmp.Save($Text, [System.Drawing.Imaging.ImageFormat]::Png)
    "saved"
  }
  default { throw "unknown action $Action" }
}
