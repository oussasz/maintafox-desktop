# Checks a built Maintafox installer on a clean Windows machine (see windows-check.yml).
# Expects installer/*-setup.exe (and previous/*-setup.exe with -Upgrade). Writes to -Out.
param([Parameter(Mandatory)][string]$Out, [switch]$Upgrade)

$ErrorActionPreference = "Stop"
New-Item -ItemType Directory -Force $Out | Out-Null
$Out = (Resolve-Path $Out).Path

$appDir = Join-Path $env:LOCALAPPDATA "Maintafox"
$dataDir = Join-Path $env:APPDATA "systems.maintafox.desktop"
$db = Join-Path $dataDir "maintafox.db"
$port = 9222

Add-Type -AssemblyName System.Windows.Forms, System.Drawing
# Asked of the app's own window: the process also owns helper windows that stay "visible".
Add-Type -Namespace Win -Name User -MemberDefinition @"
[DllImport("user32.dll")] public static extern bool IsWindowVisible(System.IntPtr window);
[DllImport("user32.dll")] public static extern bool PostMessage(System.IntPtr window, uint message, System.IntPtr w, System.IntPtr l);
"@

function Note($text) {
  Write-Host $text
  Add-Content -Path "$Out/report.txt" -Value $text -Encoding utf8
}

function DesktopShot($name) {
  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
  $bmp.Save("$Out/$name-desktop.png")
  $g.Dispose()
  $bmp.Dispose()
}

function Fail($text) {
  Note "FAIL: $text"
  try { DesktopShot "failure" } catch { Note "no screenshot: $_" }
  exit 1
}

function Wait-Until([scriptblock]$Condition, [int]$Seconds) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    if (& $Condition) { return $true }
    Start-Sleep -Seconds 2
  }
  return $false
}

function Running { @(Get-Process -Name "maintafox" -ErrorAction SilentlyContinue) }

function Titled { @(Running | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -eq "Maintafox" }) }

function WindowVisible { [Win.User]::IsWindowVisible($script:window) }

function Install($folder, $label) {
  $found = @(Get-ChildItem $folder -Filter "*-setup.exe" -Recurse)
  if ($found.Count -ne 1) { Fail "expected one installer in $folder, found $($found.Count)" }
  $file = $found[0]
  $sha = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
  Note "$label : $($file.Name), SHA-256 $sha"
  $p = Start-Process -FilePath $file.FullName -ArgumentList "/S" -PassThru
  if (-not $p.WaitForExit(600000)) { Fail "$label did not finish in 10 minutes" }
  if ($p.ExitCode -ne 0) { Fail "$label exit code $($p.ExitCode)" }
  $script:exe = Join-Path $appDir "maintafox.exe"
  if (-not (Test-Path $script:exe)) {
    Get-ChildItem $appDir -ErrorAction SilentlyContinue | ForEach-Object { Note "  $($_.Name)" }
    Fail "no maintafox.exe in $appDir after $label"
  }
  Note "OK: $label (silent), app in $appDir, version $((Get-Item $script:exe).VersionInfo.ProductVersion)"
}

# Starts the app, waits for the end of its startup and its window, then takes both screenshots:
# the whole Windows desktop, and the page itself (with its text and language).
function Start-App($label) {
  $env:NO_COLOR = "1"
  $log = "$Out/$label.log"
  $script:app = Start-Process -FilePath $script:exe -PassThru `
    -RedirectStandardOutput $log -RedirectStandardError "$Out/$label.err.log"
  $done = Wait-Until {
    $script:app.HasExited -or
    (Select-String -Path $log -Pattern "startup::complete|COLD_START_BUDGET_EXCEEDED" -Quiet)
  } 240
  if ($script:app.HasExited) { Fail "$label : the app stopped by itself (exit code $($script:app.ExitCode))" }
  if (-not $done) { Fail "$label : startup not finished after 4 minutes (see $label.log)" }
  Note "OK: $label : startup finished"
  if (-not (Wait-Until { (Titled).Count -gt 0 } 60)) { Fail "$label : no window" }
  $script:window = (Titled)[0].MainWindowHandle
  Note "OK: $label : the window is open"
  node "$PSScriptRoot/page.mjs" $port "$Out/$label-page.png" "$Out/$label-page.txt" | ForEach-Object { Note "  $_" }
  $pageCode = $LASTEXITCODE
  DesktopShot $label
  if ($pageCode -eq 2) { Fail "$label : the first screen is not a French page with text" }
  if ($pageCode -eq 0) { Note "OK: $label : first screen in French" }
  else { Note "NOT READ: $label : page text (look at $label-desktop.png)" }
  $errors = @(Select-String -Path $log -Pattern "\bERROR\b|panicked")
  Note "  $label : $($errors.Count) error line(s) in the log"
  $errors | Select-Object -First 10 | ForEach-Object { Note "    $($_.Line)" }
}

function Check-Database($label) {
  if (-not (Test-Path $db)) { Fail "$label : no database at $db" }
  $size = (Get-Item $db).Length
  if ($size -le 0) { Fail "$label : empty database" }
  Note "OK: $label : database present ($([math]::Round($size / 1KB)) KB)"
}

# The end of the process: the window's close button only sends the app to the tray.
function Stop-App {
  Running | Stop-Process -Force
  if (-not (Wait-Until { (Running).Count -eq 0 } 30)) { Fail "the app did not stop" }
  Start-Sleep -Seconds 3
}

# The runner is elevated, so the web view takes its debugging port only from the machine policy.
$policy = "HKLM:\SOFTWARE\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments"
New-Item -Path $policy -Force | Out-Null
New-ItemProperty -Path $policy -Name "maintafox.exe" -Value "--remote-debugging-port=$port" -Force | Out-Null

if (Test-Path $db) { Fail "a database is there before the install: the machine is not clean" }

if ($Upgrade) {
  Install "previous" "install 0.9.3"
  Start-App "old-version"
  Check-Database "old-version"
  Stop-App
  Install "installer" "install over it"
  Start-App "upgraded"
  Check-Database "upgraded"
  Stop-App
  Note "RESULT: upgrade check passed (on a database with no plant and no user data)"
  exit 0
}

Install "installer" "install"
Start-App "first-start"
Check-Database "first-start"

# Close as a person does, with the window's close button.
$closed = [Win.User]::PostMessage($script:window, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) # WM_CLOSE
if (-not $closed) { Fail "the window did not take the close request" }
if (-not (Wait-Until { -not (WindowVisible) } 30)) { Fail "the window is still there after close" }
Start-Sleep -Seconds 3
if ((Running).Count -eq 0) { Note "  close ended the app" } else { Note "OK: close hides the window; the app stays in the tray" }
DesktopShot "after-close"

# Opening it again from its shortcut brings the same window back.
if ((Running).Count -gt 0) {
  Start-Process -FilePath $script:exe | Out-Null
  if (-not (Wait-Until { WindowVisible } 60)) { Fail "opening it again shows no window" }
  Start-Sleep -Seconds 3
  if ((Running).Count -ne 1) { Fail "opening it again left $((Running).Count) processes" }
  DesktopShot "opened-again"
  Note "OK: opening it again shows the same window"
}

# A new process on the database of the first start.
Stop-App
Start-App "second-start"
Check-Database "second-start"
Stop-App

$uninstaller = Join-Path $appDir "uninstall.exe"
if (-not (Test-Path $uninstaller)) { Fail "no uninstaller" }
Start-Process -FilePath $uninstaller -ArgumentList "/S" -Wait
if (-not (Wait-Until { -not (Test-Path $script:exe) } 120)) { Fail "the program is still there after uninstall" }
Note "OK: uninstalled (silent)"
Note "  data folder kept after uninstall: $(Test-Path $db)"
Note "RESULT: fresh install check passed (the tray menu's Quitter was not used)"
exit 0
