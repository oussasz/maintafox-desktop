# Checks a built Maintafox installer on a clean Windows machine (see windows-check.yml).
# Expects installer/*-setup.exe (and previous/*-setup.exe with -Upgrade). Writes to -Out.
# -Seed: a throwaway build of the previous version that fills its database with the invented demo
# plant and users before the published previous version is installed (never shipped).
# -TrialSha: the trial installer in trial/*-setup.exe is installed over the previous version first
# and the build under check goes over it, the path a person holding the trial takes.
# The database is never opened. What is still in it is read from the counts the program's own
# notification watchers write to its log; which migrations ran is read from the migrator's lines.
param([Parameter(Mandatory)][string]$Out, [switch]$Upgrade, [string]$Seed = "", [string]$TrialSha = "", [string]$TrialAdds = "")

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
[DllImport("user32.dll", CharSet = CharSet.Unicode)]
public static extern System.IntPtr FindWindowEx(System.IntPtr parent, System.IntPtr after, string className, string title);
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr window, out uint process);
[DllImport("user32.dll")] public static extern bool GetWindowRect(System.IntPtr window, out RECT rect);
[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
[DllImport("user32.dll")] public static extern void mouse_event(uint flags, int x, int y, uint data, System.UIntPtr extra);
public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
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

# What the program's watchers find true in the database during one start, per watcher.
function Watched($label) {
  $seen = @{}
  $pattern = 'watchers round.*watcher="(\w+)" raised=(\d+) already_true=(\d+)'
  foreach ($line in @(Select-String -Path "$Out/$label.log" -Pattern $pattern)) {
    $g = $line.Matches[0].Groups
    $n = [int]$g[2].Value + [int]$g[3].Value
    if ($n -gt [int]$seen[$g[1].Value]) { $seen[$g[1].Value] = $n }
  }
  $text = ($seen.GetEnumerator() | Sort-Object Name | ForEach-Object { "$($_.Name)=$($_.Value)" }) -join ", "
  Note "  $label : the watchers find: $text"
  return $seen
}

# How many migrations were applied during one start; none of them twice.
function Applied($label) {
  $names = @(Select-String -Path "$Out/$label.log" -Pattern "Applying migration '([^']+)'" |
      ForEach-Object { $_.Matches[0].Groups[1].Value })
  Note "  $label : $($names.Count) migration(s) applied"
  if (@($names | Sort-Object -Unique).Count -ne $names.Count) { Fail "$label : a migration ran twice" }
  return $names.Count
}

# What the old version listed must still be true. A watcher says nothing about a record it has
# already listed and still finds; one that is gone, or no longer matches, is logged as resolved=N.
function Still-There($before, $label) {
  $data = @($before.Keys | Sort-Object)
  if ($data.Count -eq 0) { Fail "$label : nothing was listed before, the data check would prove nothing" }
  $log = "$Out/$label.log"
  if (-not (Select-String -Path $log -Pattern "notification scheduler started" -Quiet)) { Fail "$label : the watchers did not start" }
  if (Select-String -Path $log -Pattern "notifications::scheduler stage failed" -Quiet) { Fail "$label : a watcher failed, see $label.log" }
  foreach ($watcher in $data) {
    $gone = @(Select-String -Path $log -Pattern ('watchers round.*watcher="' + $watcher + '" .*resolved=[1-9]'))
    if ($gone.Count -gt 0) { Fail "$label : $watcher listed $($before[$watcher]) before and some are no longer found: $($gone[0].Line)" }
    Note "OK: $label : $watcher, none of the $($before[$watcher]) listed before has gone"
  }
}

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

# A window of the given class that belongs to the app, or zero.
function AppWindow($className) {
  $ids = @(Running | ForEach-Object { $_.Id })
  $window = [IntPtr]::Zero
  do {
    $window = [Win.User]::FindWindowEx([IntPtr]::Zero, $window, $className, [NullString]::Value)
    if ($window -ne [IntPtr]::Zero) {
      [uint32]$owner = 0
      [void][Win.User]::GetWindowThreadProcessId($window, [ref]$owner)
      if ($ids -contains [int]$owner) { return $window }
    }
  } while ($window -ne [IntPtr]::Zero)
  return [IntPtr]::Zero
}

# Opens the tray icon's menu (the message the icon sends on a right click) and clicks its last item,
# "Quitter", with the mouse.
function Quit-FromTray($label) {
  $tray = AppWindow "tray_icon_app"
  if ($tray -eq [IntPtr]::Zero) { Fail "no tray icon window" }
  [void][Win.User]::SetCursorPos(500, 400)
  [void][Win.User]::PostMessage($tray, 6002, [IntPtr]::Zero, [IntPtr]0x0205)
  if (-not (Wait-Until { (AppWindow "#32768") -ne [IntPtr]::Zero } 20)) { Fail "the tray menu did not open" }
  Start-Sleep -Seconds 1
  DesktopShot "tray-menu"
  $rect = New-Object Win.User+RECT
  [void][Win.User]::GetWindowRect((AppWindow "#32768"), [ref]$rect)
  [void][Win.User]::SetCursorPos([int](($rect.Left + $rect.Right) / 2), $rect.Bottom - 14)
  Start-Sleep -Milliseconds 500
  [Win.User]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero) # left button down
  [Win.User]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero) # left button up
  if (-not (Wait-Until { (Running).Count -eq 0 } 30)) { Fail "the app still runs after Quitter" }
  if (-not (Select-String -Path "$Out/$label.log" -Pattern "Quit requested from tray" -Quiet)) {
    Fail "the app ended without Quitter being received"
  }
  Note "OK: Quitter in the tray menu ends the app"
  Start-Sleep -Seconds 3
}

# The end of the process: the window's close button only sends the app to the tray.
function Stop-App {
  Running | Stop-Process -Force
  if (-not (Wait-Until { (Running).Count -eq 0 } 30)) { Fail "the app did not stop" }
  Start-Sleep -Seconds 3
}

# The invented plant and users, written by the previous version's own demo seeder.
function Seed-Data {
  $env:MAINTAFOX_SEED_DEMO = "1"
  $env:NO_COLOR = "1"
  $log = "$Out/seed.log"
  $p = Start-Process -FilePath (Resolve-Path $Seed).Path -PassThru `
    -RedirectStandardOutput $log -RedirectStandardError "$Out/seed.err.log"
  $done = Wait-Until {
    $p.HasExited -or (Select-String -Path $log -Pattern "startup::complete|COLD_START_BUDGET_EXCEEDED" -Quiet)
  } 300
  $env:MAINTAFOX_SEED_DEMO = $null
  if ($p.HasExited -or -not $done) { Fail "the seeding build did not finish its startup" }
  if (-not (Select-String -Path $log -Pattern "seeding developer demo plant" -Quiet)) { Fail "nothing was seeded" }
  $failed = @(Select-String -Path $log -Pattern "seed returned error")
  $failed | ForEach-Object { Note "    $($_.Line)" }
  if ($failed.Count -gt 0) { Fail "$($failed.Count) demo seeder(s) failed" }
  Stop-App
  Check-Database "seeded"
}

# The runner is elevated, so the web view takes its debugging port only from the machine policy.
$policy = "HKLM:\SOFTWARE\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments"
New-Item -Path $policy -Force | Out-Null
New-ItemProperty -Path $policy -Name "maintafox.exe" -Value "--remote-debugging-port=$port" -Force | Out-Null

if (Test-Path $db) { Fail "a database is there before the install: the machine is not clean" }

$env:RUST_LOG = "maintafox=info,sea_orm_migration=info"
# Long enough for two rounds of the notification watchers (one a minute).
$settle = 90

if ($Upgrade) {
  if ($Seed) { Seed-Data }
  Install "previous" "install 0.9.3"
  Start-App "old-version"
  Check-Database "old-version"
  if ($Seed) { Start-Sleep -Seconds $settle }
  Stop-App
  if ($Seed) {
    # Listed by the seeding build or, if it stopped before its first round, by the old version.
    $before = Watched "seed"
    foreach ($entry in (Watched "old-version").GetEnumerator()) {
      if ($entry.Value -gt [int]$before[$entry.Key]) { $before[$entry.Key] = $entry.Value }
    }
  }

  if ($TrialSha) {
    $found = @(Get-ChildItem "trial" -Filter "*-setup.exe" -Recurse)
    if ($found.Count -ne 1) { Fail "expected one trial installer, found $($found.Count)" }
    $sha = (Get-FileHash -LiteralPath $found[0].FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($sha -ne $TrialSha) { Fail "this is not the trial installer that was handed over: $sha" }
    Install "trial" "install the trial over 0.9.3"
    Start-App "trial"
    Check-Database "trial"
    Start-Sleep -Seconds $settle
    Stop-App
    if ((Applied "trial") -eq 0) { Fail "trial : no migration line read, so a zero below would prove nothing" }
    Still-There $before "trial"
    # The trial adds kinds of its own (new requests); those must survive the next step too.
    foreach ($entry in (Watched "trial").GetEnumerator()) {
      if ($entry.Value -gt [int]$before[$entry.Key]) { $before[$entry.Key] = $entry.Value }
    }
  }

  Install "installer" "install over it"
  Start-App "upgraded"
  Check-Database "upgraded"
  if (-not (Select-String -Path "$Out/upgraded.log" -Pattern "Migrations complete" -Quiet)) {
    Fail "the upgrade did not complete its migrations"
  }
  Note "OK: upgraded : migrations complete"
  if ($Seed) { Start-Sleep -Seconds $settle }
  Stop-App
  $first = Applied "upgraded"
  if (-not $TrialSha -and $first -eq 0) { Fail "upgraded : no migration line read" }
  # Over an earlier 0.9.5 build: only the migration named by -TrialAdds, or none when it is empty.
  if ($TrialSha -and $TrialAdds) {
    $added = "Applying migration '$TrialAdds'"
    if ($first -ne 1 -or -not (Select-String -Path "$Out/upgraded.log" -SimpleMatch -Pattern $added -Quiet)) {
      Fail "upgraded : expected only $TrialAdds over the earlier build, $first applied"
    }
    Note "OK: upgraded : exactly one migration over the earlier build ($TrialAdds)"
  }
  if ($TrialSha -and -not $TrialAdds) {
    $nothing = Select-String -Path "$Out/upgraded.log" -SimpleMatch -Pattern "No pending migrations" -Quiet
    if ($first -ne 0 -or -not $nothing) { Fail "upgraded : expected no migration over the earlier build, $first applied" }
    Note "OK: upgraded : no migration to apply over the earlier build"
  }
  if ($Seed) {
    $null = Watched "upgraded"
    Still-There $before "upgraded"
  }

  Start-App "upgraded-again"
  Check-Database "upgraded-again"
  Stop-App
  if ((Applied "upgraded-again") -ne 0) { Fail "a migration ran again on the second start" }
  Note "OK: no migration ran a second time"
  if ($Seed) {
    Note "RESULT: upgrade check passed on a database with the invented demo plant and users (the program's watchers report none of the listed records gone; no screen with data was opened)"
  } else {
    Note "RESULT: upgrade check passed (on a database with no plant and no user data)"
  }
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

# Quitter, then a new process on the database of the first start.
if ((Running).Count -gt 0) { Quit-FromTray "first-start" }
Start-App "second-start"
Check-Database "second-start"
Stop-App

$uninstaller = Join-Path $appDir "uninstall.exe"
if (-not (Test-Path $uninstaller)) { Fail "no uninstaller" }
Start-Process -FilePath $uninstaller -ArgumentList "/S" -Wait
if (-not (Wait-Until { -not (Test-Path $script:exe) } 120)) { Fail "the program is still there after uninstall" }
Note "OK: uninstalled (silent)"
Note "  data folder kept after uninstall: $(Test-Path $db)"
Note "RESULT: fresh install check passed"
exit 0
