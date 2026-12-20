# Desktop DSH watchdog: keeps the DeepSeek Harness desktop host alive and offers a loopback-only restart control.
# Normal behaviour: it starts the app only when the host process is missing, and it never kills a running host
# unless a restart was explicitly scheduled through POST /restart.
#
# 2026-11-11 audit additions:
#   - plugin-level liveness: GET http://127.0.0.1:<host port>/orchestrator/api/state and judge the Source health
#     entries (weixin-poll freshness), not just the host process/port;
#   - readable status + alert files, so a failed restart or a dead plugin loop is visible without reading the log;
#   - bounded logs (size rotation);
#   - a self-check after every (re)start: host HTTP + superagent route + weixin-poll entry;
#   - the hourly restart budget actually works (the old list->array reassignment made `.Add()` fail silently).
#
# Log:     C:\Users\xiao\.dsh\daemon\desktop-watchdog.log (rotated to .1 .. .5 at 5 MB)
# Status:  C:\Users\xiao\.dsh\daemon\desktop-watchdog-status.json (atomic, machine-readable)
# Alerts:  C:\Users\xiao\.dsh\daemon\desktop-watchdog-alert.log (append-only, rotated at 1 MB)
# Pause:   create C:\Users\xiao\.dsh\daemon\desktop-watchdog.pause to stop supervising.
#
# Testing without touching the host:
#   powershell.exe -NoProfile -ExecutionPolicy Bypass -File desktop-watchdog.ps1 -Once -CheckOnly
#   (with DSH_WATCHDOG_SELFTEST=1, DSH_WATCHDOG_LOG / DSH_WATCHDOG_STATUS / DSH_WATCHDOG_ALERT pointing at temp files;
#   -CheckOnly never starts or kills anything, -Once exits after one host check.)
param(
  [switch]$Once,
  [switch]$CheckOnly
)
$ErrorActionPreference = 'SilentlyContinue'
$DaemonDir   = 'C:\Users\xiao\.dsh\daemon'
$PidFile     = Join-Path $DaemonDir 'desktop-watchdog.pid'
$LogFile     = if ($env:DSH_WATCHDOG_LOG) { $env:DSH_WATCHDOG_LOG } else { Join-Path $DaemonDir 'desktop-watchdog.log' }
$StatusFile  = if ($env:DSH_WATCHDOG_STATUS) { $env:DSH_WATCHDOG_STATUS } else { Join-Path $DaemonDir 'desktop-watchdog-status.json' }
$AlertFile   = if ($env:DSH_WATCHDOG_ALERT) { $env:DSH_WATCHDOG_ALERT } else { Join-Path $DaemonDir 'desktop-watchdog-alert.log' }
$PauseFile   = Join-Path $DaemonDir 'desktop-watchdog.pause'
$AppOutLog    = Join-Path $DaemonDir 'app.out.log'
$AppErrLog    = Join-Path $DaemonDir 'app.err.log'
$AppExe      = 'C:\Users\xiao\AppData\Local\Programs\DeepSeek Harness\DeepSeek Harness.exe'
$IntervalSec = 60
$MaxRestartsPerHour = 3
$ControlPort = if ($env:DSH_WATCHDOG_CONTROL_PORT) { [int]$env:DSH_WATCHDOG_CONTROL_PORT } else { 7899 }
$SelfTest    = ($env:DSH_WATCHDOG_SELFTEST -eq '1')
$WatchdogVersion = '2026-12-20.session-log-maint'
$ProfileDir = 'C:\Users\xiao\.dsh\profiles\desktop'
$RollbackMinutes = 15
# A weixin-poll health entry older than this while the host is up means the in-process long-poll loop stopped
# reporting (it refreshes on every poll cycle, ~35-45 s). Overridable for tests.
$WeixinStaleSec = if ($env:DSH_WATCHDOG_WEIXIN_STALE_SEC) { [int]$env:DSH_WATCHDOG_WEIXIN_STALE_SEC } else { 300 }
# Session-log auto-truncation (user directive 2026-12-20): the watchdog ticks hourly and runs the Node
# maintenance script hidden. That script triggers when a disk session.v4.jsonl.zstd exceeds 30 MiB and
# uses surface-preserving message-body stubbing (no raw 20 MiB tail), with 7-day .bak and 30-day archive cleanup.
$SessionMaintScript = if ($env:DSH_WATCHDOG_SESSION_MAINT_SCRIPT) { $env:DSH_WATCHDOG_SESSION_MAINT_SCRIPT } else { 'C:\Users\xiao\.dsh\state\superagent\scripts\session-log-autotruncate.mjs' }
$SessionMaintStateDir = if ($env:DSH_WATCHDOG_SESSION_MAINT_STATE) { $env:DSH_WATCHDOG_SESSION_MAINT_STATE } else { 'C:\Users\xiao\.dsh\state\superagent\session-log-maintenance' }
$SessionMaintStatusFile = Join-Path $SessionMaintStateDir 'status.json'
$SessionMaintVbs = if ($env:DSH_WATCHDOG_SESSION_MAINT_VBS) { $env:DSH_WATCHDOG_SESSION_MAINT_VBS } else { Join-Path (Split-Path -Parent $SessionMaintScript) 'session-log-autotruncate-hidden.vbs' }
$SessionMaintIntervalSec = if ($env:DSH_WATCHDOG_SESSION_MAINT_INTERVAL_SEC) { [int]$env:DSH_WATCHDOG_SESSION_MAINT_INTERVAL_SEC } else { 3600 }
$SessionMaintEnabled = ($env:DSH_WATCHDOG_SESSION_MAINT -ne '0') -and ((-not $SelfTest) -or [bool]$env:DSH_WATCHDOG_SESSION_MAINT_SCRIPT)
$MaxLogBytes = if ($env:DSH_WATCHDOG_MAX_LOG_BYTES) { [int]$env:DSH_WATCHDOG_MAX_LOG_BYTES } else { 5MB }
$MaxLogFiles = 5
$MaxAlertBytes = 1MB
# Consecutive failed probes before an alert is raised (2 keeps a single slow poll from paging anyone).
$AlertAfter = if ($env:DSH_WATCHDOG_ALERT_AFTER) { [int]$env:DSH_WATCHDOG_ALERT_AFTER } else { 2 }
$script:PendingRollback = $false
$script:RollbackDeadline = $null
$script:PromoteAt = $null
$script:PromoteMinutes = 5
$script:LastGoodDir = Join-Path $DaemonDir 'last-good'
$script:StartingUntil = $null
$script:ConsecutiveStartFailures = 0
$script:PluginFailures = 0
$script:HostHttpFailures = 0
$script:LastCheckKey = ''
$script:NextHeartbeat = (Get-Date).AddMinutes(30)
$script:LastCheckAt = $null
$script:Alerts = @{}
$script:LastGoodPort = $null
$script:Pending = $null          # @{ ScheduledAt=DateTime; T0=DateTime; Reason=string }
$script:Restarting = $false
$script:LastRestartAt = $null
$script:LastRestartText = $null
$script:Starts = @()
$script:SessionMaintRunning = $false
$script:SessionMaintStartedAt = $null
$script:NextSessionMaintAt = (Get-Date)

# One machine-readable snapshot, rewritten atomically after every host check / restart / alert change.
$script:Status = [ordered]@{
  version = $WatchdogVersion
  watchdogPid = $PID
  at = $null
  hostUp = $false
  hostPid = $null
  hostPort = $null
  httpStatus = $null
  plugin = [ordered]@{ mounted = $false; http = $null; weixinPoll = $null; verdict = 'unknown'; detail = 'not checked yet' }
  lastCheckAt = $null
  lastRestart = $null
  restartFailure = $null
  consecutiveStartFailures = 0
  alert = $null
  alerts = @()
  sessionMaintenance = [ordered]@{
    enabled = $SessionMaintEnabled
    intervalSec = $SessionMaintIntervalSec
    script = $SessionMaintScript
    lastStartAt = $null
    lastFinishAt = $null
    lastExitCode = $null
    lastSummary = $null
    nextAt = $null
  }
}

function Invoke-RotateFile([string]$path, [int]$maxBytes, [int]$maxFiles) {
  if (-not (Test-Path -LiteralPath $path)) { return }
  $len = 0
  try { $len = (Get-Item -LiteralPath $path).Length } catch { return }
  if ($len -lt $maxBytes) { return }
  for ($i = $maxFiles - 1; $i -ge 1; $i--) {
    $src = "$path.$i"
    if (Test-Path -LiteralPath $src) { Move-Item -LiteralPath $src -Destination "$path.$($i + 1)" -Force }
  }
  Move-Item -LiteralPath $path -Destination "$path.1" -Force
}
function Invoke-LogRotation { Invoke-RotateFile $LogFile $MaxLogBytes $MaxLogFiles }
function Log($m) { Invoke-LogRotation; Add-Content -LiteralPath $LogFile -Value ("[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $m) -Encoding utf8 }
function Log-AlertLine($m) { Invoke-RotateFile $AlertFile $MaxAlertBytes 3; Add-Content -LiteralPath $AlertFile -Value ("[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $m) -Encoding utf8 }

function Write-Status {
  $script:Status.at = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
  if ($script:Status.lastRestart -eq $null -and $script:LastRestartText) {
    $script:Status.lastRestart = [ordered]@{
      text = $script:LastRestartText
      ok = (-not ($script:LastRestartText -match 'FAILED'))
      source = 'log-tail'
    }
  }
  $script:Status.alerts = @($script:Alerts.Values | Sort-Object at)
  if ($script:Alerts.Count -gt 0) {
    $first = @($script:Alerts.Values | Sort-Object at | Select-Object -First 1)[0]
    $script:Status.alert = @{ kind = $first.kind; message = $first.message; at = $first.at }
  } else {
    $script:Status.alert = $null
  }
  try {
    $tmp = "$StatusFile.tmp"
    $json = $script:Status | ConvertTo-Json -Depth 8
    [System.IO.File]::WriteAllText($tmp, $json, (New-Object System.Text.UTF8Encoding($false)))
    Move-Item -LiteralPath $tmp -Destination $StatusFile -Force
  } catch { }
}
function Set-Alert([string]$kind, [string]$message) {
  $now = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
  if (-not $script:Alerts.ContainsKey($kind)) {
    Log-AlertLine ("ALERT {0}: {1}" -f $kind, $message)
    Log ("ALERT {0}: {1}" -f $kind, $message)
  }
  $script:Alerts[$kind] = @{ kind = $kind; message = $message; at = $now }
  Write-Status
}
function Clear-Alert([string]$kind, [string]$note = 'recovered') {
  if (-not $script:Alerts.ContainsKey($kind)) { return }
  $script:Alerts.Remove($kind)
  $line = ("CLEARED {0}: {1}" -f $kind, $note)
  Log-AlertLine $line
  Log $line
  Write-Status
}

function Get-LinkedPluginRepos {
  $repos = @()
  $pkg = Join-Path $ProfileDir 'package.json'
  if (-not (Test-Path $pkg)) { return $repos }
  try {
    $j = Get-Content $pkg -Raw | ConvertFrom-Json
    foreach ($prop in $j.dependencies.PSObject.Properties) {
      $v = [string]$prop.Value
      if ($v -like 'link:*') {
        $path = $v.Substring(5) -replace '/', '\'
        if (Test-Path (Join-Path $path '.git')) { $repos += $path }
      }
    }
  } catch { }
  return $repos
}
function Write-PluginManifest([string]$dir) {
  $repos = Get-LinkedPluginRepos
  $items = @()
  foreach ($r in $repos) {
    $head = (git -C $r rev-parse HEAD 2>$null)
    $dirty = [bool](git -C $r status --porcelain 2>$null)
    $items += [pscustomobject]@{ path = $r; head = ([string]$head).Trim(); dirty = $dirty }
  }
  $manifest = [pscustomobject]@{ at = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'); repos = $items }
  $manifest | ConvertTo-Json -Depth 5 | Set-Content (Join-Path $dir 'plugin-manifest.json') -Encoding utf8
  Log ("plugin manifest written: " + $items.Count + " linked repos")
}
function Restore-PluginCode([string]$dir) {
  $mf = Join-Path $dir 'plugin-manifest.json'
  if (-not (Test-Path $mf)) { Log 'rollback(code): no plugin manifest'; return }
  $m = Get-Content $mf -Raw | ConvertFrom-Json
  foreach ($r in $m.repos) {
    if (-not (Test-Path (Join-Path $r.path '.git'))) { Log ('rollback(code): repo missing ' + $r.path); continue }
    $cur = ([string](git -C $r.path rev-parse HEAD 2>$null)).Trim()
    if ($cur -eq $r.head) { continue }
    $dirty = [bool](git -C $r.path status --porcelain 2>$null)
    if ($dirty) { Log ('rollback(code): skip ' + $r.path + ' (uncommitted changes present)'); continue }
    git -C $r.path checkout $r.head 2>$null | Out-Null
    $now = ([string](git -C $r.path rev-parse HEAD 2>$null)).Trim()
    Log ('rollback(code): ' + $r.path + ' ' + $cur + ' -> ' + $now)
  }
}
function Restore-LatestBackup {
  $ok = $false
  $lastGood = Join-Path $DaemonDir 'last-good'
  $knownGood = Join-Path $DaemonDir 'known-good'
  foreach ($name in 'package.json','cordis.patch.yml') {
    $src = Join-Path $lastGood $name
    if (-not (Test-Path $src)) { $src = Join-Path $knownGood $name }
    if (-not (Test-Path $src)) {
      $bak = Get-ChildItem -LiteralPath $ProfileDir -Filter ($name + '.bak-*') -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
      if ($bak) { $src = $bak.FullName }
    }
    if ($src -and (Test-Path $src)) {
      Copy-Item $src (Join-Path $ProfileDir $name) -Force
      Log ('rollback restored ' + $name + ' from ' + (Split-Path $src -Leaf))
      $ok = $true
    } else {
      Log ('rollback: no source for ' + $name)
    }
  }
  return $ok
}

# single instance guard (skipped by the self-test instance and by one-shot checks so the new code can be exercised
# beside the live watchdog without clobbering its pid file)
if (-not $SelfTest -and -not $Once) {
  if (Test-Path $PidFile) {
    $old = Get-Content -LiteralPath $PidFile -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($old -as [int]) {
      $p = Get-CimInstance Win32_Process -Filter "ProcessId=$old" -ErrorAction SilentlyContinue
      if ($p -and $p.CommandLine -like '*desktop-watchdog*') { exit }
    }
  }
  $PID | Out-File -LiteralPath $PidFile -Encoding ascii -Force
}
Invoke-LogRotation
# Keep the last completed restart visible across a watchdog restart: prefer the status file, fall back to the log tail.
try {
  if (Test-Path $StatusFile) {
    $prev = Get-Content -LiteralPath $StatusFile -Raw -ErrorAction SilentlyContinue | ConvertFrom-Json
    if ($prev -and $prev.lastRestart) {
      $script:Status.lastRestart = $prev.lastRestart
      if ($prev.lastRestart.text) { $script:LastRestartText = [string]$prev.lastRestart.text }
    }
    if ($prev -and $prev.restartFailure) { $script:Status.restartFailure = $prev.restartFailure }
    if ($prev -and $prev.hostPort) { $script:LastGoodPort = [int]$prev.hostPort }
  }
} catch { }
if (-not $script:LastRestartText) {
  try {
    $tail = Get-Content -LiteralPath $LogFile -Tail 200 -ErrorAction SilentlyContinue
    $line = @($tail | Where-Object { $_ -match 'requested by .+ at .+, host down .+, up ' } | Select-Object -Last 1)
    if ($line.Count -gt 0) { $script:LastRestartText = ([string]$line[0]).Trim() }
  } catch { }
}
if ($script:LastRestartText) {
  $script:LastRestartText = ($script:LastRestartText -replace '^\[[^\]]+\]\s*', '').Trim()
}
Log "watchdog started (pid $PID, control port $ControlPort, version $WatchdogVersion$(if ($SelfTest) { ', selftest' } else { '' })$(if ($Once) { ', once' } else { '' }))"

# Precise host match: the Electron main process whose command line embeds the desktop profile's dsh-desktop-host entry.
# This excludes renderer/GPU/utility children and worker subprocesses.
function Get-HostProc {
  Get-CimInstance Win32_Process -Filter "Name='DeepSeek Harness.exe'" -ErrorAction SilentlyContinue |
    Where-Object {
      $_.CommandLine -like '*dsh-desktop-host*' -and
      ($_.CommandLine -like '*\.dsh\profiles\desktop*' -or $_.CommandLine -like '*--profile desktop*')
    } | Select-Object -First 1
}
function Get-MainProc {
  $h = Get-HostProc
  if ($h -and $h.ParentProcessId) {
    $parent = Get-CimInstance Win32_Process -Filter "ProcessId=$($h.ParentProcessId)" -ErrorAction SilentlyContinue
    if ($parent -and $parent.Name -eq 'DeepSeek Harness.exe') {
      return $parent
    }
  }
  Get-CimInstance Win32_Process -Filter "Name='DeepSeek Harness.exe'" -ErrorAction SilentlyContinue |
    Where-Object {
      $_.CommandLine -notlike '*--type=*' -and
      $_.CommandLine -notlike '*dsh-desktop-host*' -and
      $_.CommandLine -notlike '*--expose-internals*'
    } | Select-Object -First 1
}
function Get-HostPorts($HostProc) {
  if (-not $HostProc) { return @() }
  $ports = @()
  try { $ports = @(Get-NetTCPConnection -State Listen -OwningProcess $HostProc.ProcessId -ErrorAction SilentlyContinue |
    Select-Object -ExpandProperty LocalPort -Unique) } catch { }
  return $ports
}
function Wait-HostProc([int]$TimeoutSec) {
  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  while ((Get-Date) -lt $deadline) {
    $h = Get-HostProc
    if ($h) { return $h }
    Start-Sleep -Seconds 2
  }
  return $null
}

# Loopback HTTP probe that also returns the status and body of 4xx/5xx responses, so a 401 (auth cookie missing)
# still proves the HTTP stack is alive while a 404 on /orchestrator/api/state names a missing plugin route.
function Invoke-HttpProbe([string]$Url, [int]$TimeoutSec = 5, [hashtable]$Headers = @{}) {
  $r = @{ ok = $false; status = 0; body = ''; error = '' }
  try {
    $req = [System.Net.HttpWebRequest]([System.Net.WebRequest]::Create($Url))
    $req.Timeout = $TimeoutSec * 1000
    $req.ReadWriteTimeout = $TimeoutSec * 1000
    $req.Proxy = $null
    $req.AllowAutoRedirect = $false
    if ($Headers) { foreach ($k in $Headers.Keys) { $req.Headers[[string]$k] = [string]$Headers[$k] } }
    $resp = $req.GetResponse()
    $r.status = [int]$resp.StatusCode
    try { $reader = New-Object System.IO.StreamReader($resp.GetResponseStream()); $r.body = $reader.ReadToEnd(); $reader.Close() } catch { }
    $resp.Close()
    $r.ok = $true
  } catch [System.Net.WebException] {
    $resp = $_.Exception.Response
    if ($resp) {
      $r.status = [int]$resp.StatusCode
      try { $reader = New-Object System.IO.StreamReader($resp.GetResponseStream()); $r.body = $reader.ReadToEnd(); $reader.Close() } catch { }
      $resp.Close()
      $r.ok = $true
    } else { $r.error = $_.Exception.Message }
  } catch { $r.error = $_.Exception.Message }
  return $r
}

# Plugin-level liveness: the superagent management route is served by the in-host plugin, and its `weixin-poll`
# health entry is rewritten on every poll cycle. A stale entry therefore proves the in-process long-poll loop stopped,
# which neither the host process nor a TCP connect can show.
function Get-PluginProbe([int]$Port, [double]$HostUptimeSec = 99999) {
  $probe = @{ mounted = $false; http = 0; reachable = $false; state = $null; at = $null; ageSec = $null; verdict = 'unknown'; detail = '' }
  $r = Invoke-HttpProbe ("http://127.0.0.1:{0}/orchestrator/api/state" -f $Port) 5 @{ 'x-orchestrator-request' = '1' }
  $probe.http = $r.status
  $probe.reachable = [bool]($r.ok -or $r.status -gt 0)
  if (-not $probe.reachable) { $probe.verdict = 'fail'; $probe.detail = 'state endpoint unreachable: ' + $r.error; return $probe }
  if ($r.status -eq 404) { $probe.verdict = 'fail'; $probe.detail = 'superagent route not mounted (HTTP 404)'; return $probe }
  if ($r.status -ne 200) { $probe.verdict = 'fail'; $probe.detail = "state endpoint HTTP $($r.status)"; return $probe }
  $probe.mounted = $true
  $state = $null
  try { $state = $r.body | ConvertFrom-Json } catch { $probe.verdict = 'fail'; $probe.detail = 'state JSON unreadable'; return $probe }
  $poll = $null
  if ($state -and $state.health) { $poll = $state.health.'weixin-poll' }
  if (-not $poll) { $probe.verdict = 'ok'; $probe.detail = 'superagent mounted; no weixin-poll entry (Source not registered)'; return $probe }
  $probe.state = [string]$poll.state
  $probe.at = $poll.at
  try {
    if ($probe.at) {
      if ($probe.at -is [datetime]) { $probe.ageSec = ([datetime]::UtcNow - ([datetime]$probe.at).ToUniversalTime()).TotalSeconds }
      else { $probe.ageSec = ([datetime]::UtcNow - ([datetimeoffset]::Parse([string]$probe.at)).UtcDateTime).TotalSeconds }
    }
  } catch { }
  $ageText = '-'
  if ($probe.ageSec -ne $null) { $ageText = [string][int]$probe.ageSec }
  if ($probe.state -eq 'paused') {
    $probe.verdict = 'ok'; $probe.detail = 'weixin Source paused (not polling)'
  } elseif ($probe.state -eq 'error') {
    $probe.verdict = 'fail'; $probe.detail = "weixin-poll error: $($poll.detail)"
  } elseif ($probe.state -eq 'ready' -or $probe.state -eq 'starting') {
    if ($probe.ageSec -eq $null) {
      $probe.verdict = 'warn'; $probe.detail = "weixin-poll $($probe.state) without a timestamp"
    } elseif ($probe.ageSec -gt $WeixinStaleSec) {
      if ($HostUptimeSec -lt ($WeixinStaleSec + 60)) {
        $probe.verdict = 'warn'; $probe.detail = "host still starting (age ${ageText}s, threshold ${WeixinStaleSec}s)"
      } else {
        $probe.verdict = 'fail'; $probe.detail = "weixin-poll stale: last report ${ageText}s ago (threshold ${WeixinStaleSec}s), state $($probe.state)"
      }
    } else {
      $probe.verdict = 'ok'; $probe.detail = "weixin-poll $($probe.state), last report ${ageText}s ago"
    }
  } else {
    $probe.verdict = 'ok'; $probe.detail = "weixin-poll state $($probe.state)"
  }
  return $probe
}

# Chooses the host's DSH web port among its listeners: the port where /orchestrator/api/state answers 200 wins
# (other loopback plugin ports answer 404 there), with the last good port tried first. Falls back to the first port
# that answers like the DSH web root (200/302/401) so a dead plugin still produces a readable failure instead of a
# misleading 404 from another plugin's port. 2026-11-11: the first check after the first drill picked port 8917 and
# reported a false "superagent route not mounted".
function Find-HostEndpoint($HostProc, [double]$HostUptimeSec = 99999) {
  $ports = @(Get-HostPorts $HostProc)
  if ($ports.Count -eq 0) { return $null }
  $order = @()
  if ($script:LastGoodPort -and ($ports -contains $script:LastGoodPort)) { $order += [int]$script:LastGoodPort }
  foreach ($p in $ports) { if ($p -ne $script:LastGoodPort) { $order += [int]$p } }
  $fallback = $null
  foreach ($p in $order) {
    $r = Invoke-HttpProbe ("http://127.0.0.1:{0}/" -f $p) 3
    if (-not ($r.ok -or $r.status -gt 0)) { continue }
    $probe = Get-PluginProbe $p $HostUptimeSec
    if ($probe.mounted) { $script:LastGoodPort = $p; return @{ port = [int]$p; http = $r.status; plugin = $probe } }
    if ($fallback -eq $null -and ($r.status -eq 200 -or $r.status -eq 302 -or $r.status -eq 401)) {
      $fallback = @{ port = [int]$p; http = $r.status; plugin = $probe }
    }
  }
  if ($fallback -eq $null -and $order.Count -gt 0) {
    $p = $order[0]
    $r = Invoke-HttpProbe ("http://127.0.0.1:{0}/" -f $p) 3
    $fallback = @{ port = [int]$p; http = $r.status; plugin = (Get-PluginProbe $p $HostUptimeSec) }
  }
  return $fallback
}

# Waits for the host's HTTP endpoint and then for the superagent route, and reports both. Used after every (re)start
# so "up" means "the web stack and the plugin actually answer", not merely "a process with the right name exists".
function Invoke-SelfCheck([int]$TimeoutSec = 90) {
  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  $result = @{ ok = $false; hostPid = $null; port = $null; http = $null; pluginMounted = $false; weixinPoll = $null; detail = '' }
  while ((Get-Date) -lt $deadline) {
    $h = Get-HostProc
    if ($h) {
      $result.hostPid = [int]$h.ProcessId
      $endpoint = Find-HostEndpoint $h 99999
      if ($endpoint) {
        $result.port = $endpoint.port
        $result.http = $endpoint.http
        $probe = $endpoint.plugin
        $result.pluginMounted = [bool]$probe.mounted
        $result.weixinPoll = @{ state = $probe.state; at = $probe.at; ageSec = $probe.ageSec }
        if ($probe.mounted) {
          $ageText = '-'
          if ($probe.ageSec -ne $null) { $ageText = [string][int]$probe.ageSec }
          $result.ok = $true
          $result.detail = ("http {0}; /orchestrator/api/state {1}; weixin-poll {2} (age {3}s)" -f $endpoint.http, $probe.http, $probe.state, $ageText)
          return $result
        }
        $result.detail = ("http {0}; /orchestrator/api/state HTTP {1}" -f $endpoint.http, $probe.http)
      }
    }
    Start-Sleep -Seconds 2
  }
  if (-not $result.detail) { $result.detail = 'host HTTP port or superagent route did not come up' }
  return $result
}

function Send-Json($ctx, [int]$status, $obj) {
  try {
    $json = $obj | ConvertTo-Json -Compress -Depth 6
    $bytes = [Text.Encoding]::UTF8.GetBytes($json)
    $ctx.Response.StatusCode = $status
    $ctx.Response.ContentType = 'application/json; charset=utf-8'
    $ctx.Response.ContentLength64 = $bytes.Length
    $ctx.Response.OutputStream.Write($bytes, 0, $bytes.Length)
  } catch { }
  try { $ctx.Response.Close() } catch { }
}

function Get-StatusObject {
  $h = Get-HostProc
  $status = [ordered]@{
    hostPid = if ($h) { [int]$h.ProcessId } else { $null }
    hostUp = [bool]$h
    lastRestart = $script:LastRestartText
    restarting = [bool]$script:Restarting
    version = $WatchdogVersion
    pendingAt = if ($script:Pending) { $script:Pending.ScheduledAt.ToString('o') } else { $null }
    httpStatus = $script:Status.httpStatus
    hostPort = $script:Status.hostPort
    plugin = $script:Status.plugin
    alerts = @($script:Alerts.Values | Sort-Object at)
    lastCheckAt = $script:LastCheckAt
    statusFile = $StatusFile
    sessionMaintenance = $script:Status.sessionMaintenance
  }
  return $status
}

function Start-SessionMaint {
  if (-not $SessionMaintEnabled) { return }
  if (-not (Test-Path -LiteralPath $SessionMaintScript)) {
    Log ('session-maintenance: script missing, skip: ' + $SessionMaintScript)
    return
  }
  if (-not (Test-Path -LiteralPath $SessionMaintVbs)) {
    Log ('session-maintenance: hidden launcher missing, skip: ' + $SessionMaintVbs)
    return
  }
  try {
    New-Item -ItemType Directory -Force -Path $SessionMaintStateDir | Out-Null
    $doneFile = Join-Path $SessionMaintStateDir 'launcher-exit.txt'
    $script:SessionMaintStartedAt = Get-Date
    $script:SessionMaintRunning = $true
    $nowText = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
    $script:Status.sessionMaintenance.lastStartAt = $nowText
    # WScript.Shell.Run(style 0) is the hidden-window launcher; it also avoids the
    # Windows PowerShell 5.1 Start-Process environment-dictionary bug (NO_PROXY/no_proxy).
    $sh = New-Object -ComObject WScript.Shell
    $cmd = 'wscript.exe //B //Nologo "' + $SessionMaintVbs + '" "' + $doneFile + '"'
    [void]$sh.Run($cmd, 0, $false)
    Log ("session-maintenance: started ({0})" -f $SessionMaintScript)
    Write-Status
  } catch {
    $script:SessionMaintRunning = $false
    Log ('session-maintenance: start failed: ' + $_.Exception.Message)
  }
}
function Complete-SessionMaint {
  if (-not $script:SessionMaintRunning) { return }
  $doneFile = Join-Path $SessionMaintStateDir 'launcher-exit.txt'
  if (-not (Test-Path -LiteralPath $doneFile)) { return }
  $fi = Get-Item -LiteralPath $doneFile -ErrorAction SilentlyContinue
  if (-not $fi) { return }
  if ($script:SessionMaintStartedAt -and $fi.LastWriteTime -lt $script:SessionMaintStartedAt.AddSeconds(-1)) { return }
  $exit = $null
  try {
    $line = @(Get-Content -LiteralPath $doneFile -ErrorAction SilentlyContinue | Select-Object -First 1)[0]
    if ($line -match '^exit=(-?\d+)') { $exit = [int]$Matches[1] }
  } catch { }
  $script:SessionMaintRunning = $false
  $script:SessionMaintStartedAt = $null
  $summary = 'status file unreadable'
  try {
    if (Test-Path -LiteralPath $SessionMaintStatusFile) {
      $st = Get-Content -LiteralPath $SessionMaintStatusFile -Raw -ErrorAction SilentlyContinue | ConvertFrom-Json
      if ($st) {
        $parts = @('status=' + [string]$st.status)
        if ($st.cleanup) { $parts += ('cleaned=' + @($st.cleanup.deleted).Count) }
        foreach ($c in @($st.candidates)) {
          if ($c.status -eq 'truncated') {
            $parts += ("truncated {0} {1}->{2} archive={3} backup={4}" -f $c.target, $c.originalBytes, $c.finalBytes, $c.archivePath, $c.backupPath)
          } else {
            $parts += ("skipped {0}: {1}" -f $c.target, $c.reason)
          }
        }
        if ($st.durationMs -ne $null) { $parts += ('durationMs=' + [int]$st.durationMs) }
        $summary = ($parts -join '; ')
      }
    }
  } catch { }
  $now = Get-Date
  $script:Status.sessionMaintenance.lastFinishAt = $now.ToString('yyyy-MM-dd HH:mm:ss')
  $script:Status.sessionMaintenance.lastExitCode = $exit
  $script:Status.sessionMaintenance.lastSummary = $summary
  $script:Status.sessionMaintenance.nextAt = $script:NextSessionMaintAt.ToString('yyyy-MM-dd HH:mm:ss')
  Log ("session-maintenance: finished exit={0}; {1}" -f $exit, $summary)
  Write-Status
}

function Handle-ControlRequest($ctx) {
  try {
    $remote = $ctx.Request.RemoteEndPoint.Address.ToString()
    if ($remote -ne '127.0.0.1' -and $remote -ne '::1') { Send-Json $ctx 403 @{ error = 'loopback only' }; return }
    $method = [string]$ctx.Request.HttpMethod
    $path = [string]$ctx.Request.Url.AbsolutePath
    if ($method -eq 'GET' -and $path -eq '/status') {
      Send-Json $ctx 200 (Get-StatusObject)
      return
    }
    if ($method -eq 'GET' -and $path -eq '/health') {
      $obj = Get-StatusObject
      $ok = [bool]$obj.hostUp -and ($script:Alerts.Count -eq 0) -and ($script:Status.plugin.verdict -ne 'fail')
      $health = [ordered]@{ ok = $ok }
      foreach ($k in $obj.Keys) { $health[$k] = $obj[$k] }
      Send-Json $ctx ($(if ($ok) { 200 } else { 503 })) $health
      return
    }
    if ($method -eq 'POST' -and $path -eq '/restart') {
      if ($script:Restarting -or $script:Pending) {
        Send-Json $ctx 429 @{ error = 'a restart is already scheduled or running' }; return
      }
      if ($script:LastRestartAt -and ((Get-Date) - $script:LastRestartAt).TotalSeconds -lt 60) {
        Send-Json $ctx 429 @{ error = 'cooldown: one restart per 60 seconds' }; return
      }
      $delay = 3
      $rawDelay = [string]$ctx.Request.QueryString['delay']
      if ($rawDelay) {
        $parsed = 0
        if (-not [int]::TryParse($rawDelay, [ref]$parsed) -or $parsed -lt 0 -or $parsed -gt 120) {
          Send-Json $ctx 400 @{ error = 'delay must be an integer 0..120 seconds' }; return
        }
        $delay = $parsed
      }
      $reason = [string]$ctx.Request.QueryString['reason']
      if (-not $reason) { $reason = 'api' }
      $reason = ($reason -replace '[\r\n]+', ' ').Trim()
      if ($reason.Length -gt 200) { $reason = $reason.Substring(0, 200) }
      $t0 = Get-Date
      $script:Pending = @{ ScheduledAt = $t0.AddSeconds($delay); T0 = $t0; Reason = $reason }
      Log ("restart scheduled by {0} at {1}, delay {2}s" -f $reason, $t0.ToString('yyyy-MM-dd HH:mm:ss'), $delay)
      Send-Json $ctx 202 @{ scheduledAt = $script:Pending.ScheduledAt.ToString('o') }
      return
    }
    if ($method -eq 'POST' -and $path -eq '/restart/cancel') {
      $was = [bool]$script:Pending
      $script:Pending = $null
      if ($was) { Log 'scheduled restart cancelled through the control API' }
      Send-Json $ctx 200 @{ cancelled = $was }
      return
    }
    Send-Json $ctx 404 @{ error = 'not found' }
  } catch {
    Send-Json $ctx 500 @{ error = $_.Exception.Message }
  }
}

function Invoke-ScheduledRestart {
  $pending = $script:Pending
  if (-not $pending) { return }
  $script:Restarting = $true
  $script:Pending = $null
  $script:PendingRollback = $true
  $script:RollbackDeadline = (Get-Date).AddMinutes($RollbackMinutes)
  Log ('rollback watchdog armed: ' + $RollbackMinutes + ' min from now')
  $reason = $pending.Reason
  $t0 = $pending.T0
  $failure = $null
  try {
    Log ("restart requested by {0} at {1}" -f $reason, $t0.ToString('yyyy-MM-dd HH:mm:ss'))
    $snapDir = Join-Path $DaemonDir ('config-snapshots' + [IO.Path]::DirectorySeparatorChar + (Get-Date -Format 'yyyyMMdd-HHmmss'))
    New-Item -ItemType Directory -Force -Path $snapDir | Out-Null
    foreach ($cfgName in 'package.json','cordis.patch.yml') {
      $cfgSrc = Join-Path $ProfileDir $cfgName
      if (Test-Path $cfgSrc) { Copy-Item $cfgSrc (Join-Path $snapDir $cfgName) -Force }
    }
    Log ('pre-restart snapshot: ' + $snapDir)
    $main = Get-MainProc
    if ($main) {
      $proc = Get-Process -Id $main.ProcessId -ErrorAction SilentlyContinue
      if ($proc) { try { [void]$proc.CloseMainWindow() } catch { } }
      $deadline = (Get-Date).AddSeconds(15)
      while ((Get-Date) -lt $deadline -and (Get-MainProc)) { Start-Sleep -Milliseconds 500 }
      if (Get-MainProc -or (Get-HostProc)) {
        Log "desktop app did not close gracefully -> terminating all DeepSeek Harness processes"
        try {
          $guardExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
          $guardArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', (Join-Path $DaemonDir 'restart-guard.ps1'))
          Start-Process -FilePath $guardExe -ArgumentList $guardArgs -WindowStyle Hidden -ErrorAction Stop
          Log 'recovery guard spawned'
        } catch { Log ('recovery guard failed: ' + $_.Exception.Message) }
        Get-CimInstance Win32_Process -Filter "Name='DeepSeek Harness.exe'" -ErrorAction SilentlyContinue |
          ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
        Start-Sleep -Seconds 5
        if (Get-HostProc -or (Get-MainProc)) {
          Log "restart aborted: DeepSeek Harness still alive after force termination"
          $failure = 'restart aborted: DeepSeek Harness still alive after force termination'
          Set-Alert 'restart-failed' $failure
          $script:Status.restartFailure = @{ at = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'); reason = $reason; detail = $failure }
          return
        }
      }
    } elseif ($h = Get-HostProc) {
      Stop-Process -Id $h.ProcessId -Force -ErrorAction SilentlyContinue
      Start-Sleep -Seconds 2
    }
    $t1 = Get-Date
    Log ("host down at {0}; starting {1}" -f $t1.ToString('yyyy-MM-dd HH:mm:ss'), $AppExe)
    Invoke-RotateFile $AppOutLog $MaxLogBytes 2
    Invoke-RotateFile $AppErrLog $MaxLogBytes 2
    $script:StartingUntil = (Get-Date).AddSeconds(120)
    Start-Process -FilePath $AppExe -RedirectStandardOutput $AppOutLog -RedirectStandardError $AppErrLog
    $upProc = Wait-HostProc 90
    if ($upProc) {
      $t2 = Get-Date
      $selfCheck = Invoke-SelfCheck 90
      $script:PromoteAt = (Get-Date).AddMinutes($script:PromoteMinutes)
      $script:PendingRollback = $false
      $line = ("requested by {0} at {1}, host down {2}, up {3}" -f $reason, $t0.ToString('yyyy-MM-dd HH:mm:ss'),
        $t1.ToString('yyyy-MM-dd HH:mm:ss'), $t2.ToString('yyyy-MM-dd HH:mm:ss'))
      Log $line
      Log ("self-check after restart: " + $selfCheck.detail + $(if ($selfCheck.ok) { " -> OK" } else { " -> FAILED" }))
      $script:LastRestartText = $line
      $script:Status.lastRestart = @{
        text = $line
        reason = $reason
        ok = $true
        at = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
        hostDownAt = $t1.ToString('yyyy-MM-dd HH:mm:ss')
        hostUpAt = $t2.ToString('yyyy-MM-dd HH:mm:ss')
        selfCheck = $selfCheck.ok
        selfCheckDetail = $selfCheck.detail
      }
      $script:Status.restartFailure = $null
      $script:ConsecutiveStartFailures = 0
      $script:Status.consecutiveStartFailures = 0
      $script:StartingUntil = $null
      Clear-Alert 'restart-failed' 'restart completed'
      Clear-Alert 'start-failed' 'host up'
      Clear-Alert 'start-budget' 'host up'
      if (-not $selfCheck.ok) { Set-Alert 'selfcheck' ("restart completed but self-check failed: " + $selfCheck.detail) }
      else { Clear-Alert 'selfcheck' 'post-restart self-check passed' }
    } else {
      $line = ("requested by {0} at {1}, host down {2}, up FAILED (90s timeout)" -f $reason,
        $t0.ToString('yyyy-MM-dd HH:mm:ss'), $t1.ToString('yyyy-MM-dd HH:mm:ss'))
      Log $line
      $script:LastRestartText = $line
      $failure = "host did not come back within 90s after restart (reason: $reason)"
      $script:Status.restartFailure = @{ at = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'); reason = $reason; detail = $failure }
      Set-Alert 'restart-failed' $failure
      $script:Status.lastRestart = @{ text = $line; reason = $reason; ok = $false; at = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'); selfCheck = $false }
    }
  } finally {
    $script:LastRestartAt = Get-Date
    $script:Restarting = $false
    Write-Status
  }
}

function Invoke-HostCheck {
  if ($script:Restarting) { return }
  if (Test-Path $PauseFile) { return }
  $now = Get-Date
  if ($script:StartingUntil -and $now -lt $script:StartingUntil) { return }
  $h = Get-HostProc
  if (-not $h) {
    $script:Status.hostUp = $false
    $script:Status.hostPid = $null
    $script:Status.hostPort = $null
    $script:Status.httpStatus = $null
    $script:Status.plugin = [ordered]@{ mounted = $false; http = $null; weixinPoll = $null; verdict = 'unknown'; detail = 'host down' }
    if ($CheckOnly) {
      Log 'host missing (check-only: no start attempted)'
      $script:LastCheckAt = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
      $script:Status.lastCheckAt = $script:LastCheckAt
      Write-Status
      return
    }
    $script:Starts = @($script:Starts | Where-Object { ($now - $_).TotalMinutes -lt 60 })
    $script:Starts += $now
    if ($script:Starts.Count -gt $MaxRestartsPerHour) {
      Log "host missing but restart budget exhausted ($($script:Starts.Count)/hour); waiting"
      Set-Alert 'start-budget' ("host missing and $($script:Starts.Count) start attempts in the last hour; not starting another")
      $script:LastCheckAt = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
      $script:Status.lastCheckAt = $script:LastCheckAt
      Write-Status
      return
    }
    Clear-Alert 'start-budget' 'budget has room again'
    Log "host missing -> starting $AppExe"
    $script:ConsecutiveStartFailures += 1
    $script:Status.consecutiveStartFailures = $script:ConsecutiveStartFailures
    $script:StartingUntil = $now.AddSeconds(90)
    Invoke-RotateFile $AppOutLog $MaxLogBytes 2
    Invoke-RotateFile $AppErrLog $MaxLogBytes 2
    Start-Process -FilePath $AppExe -RedirectStandardOutput $AppOutLog -RedirectStandardError $AppErrLog
    $h2 = Wait-HostProc 60
    if ($h2) {
      Log "start result: host up (pid $($h2.ProcessId))"
      $script:StartingUntil = $null
      $script:ConsecutiveStartFailures = 0
      $script:Status.consecutiveStartFailures = 0
      $check = Invoke-SelfCheck 90
      Log ("self-check after start: " + $check.detail + $(if ($check.ok) { " -> OK" } else { " -> FAILED" }))
      if ($check.ok) { Clear-Alert 'start-failed' 'host up' } else { Set-Alert 'selfcheck' ("start completed but self-check failed: " + $check.detail) }
    } else {
      Log "start result: still missing"
      if ($script:ConsecutiveStartFailures -ge 3) {
        Set-Alert 'start-failed' ("host still missing after $($script:ConsecutiveStartFailures) start attempts")
      }
    }
    $script:LastCheckAt = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
    $script:Status.lastCheckAt = $script:LastCheckAt
    Write-Status
    return
  }

  $script:StartingUntil = $null
  $script:Status.hostUp = $true
  $script:Status.hostPid = [int]$h.ProcessId
  $proc = Get-Process -Id $h.ProcessId -ErrorAction SilentlyContinue
  $uptime = 99999
  if ($proc) { try { $uptime = ((Get-Date) - $proc.StartTime).TotalSeconds } catch { } }
  $endpoint = Find-HostEndpoint $h $uptime
  $port = $null
  $http = 0
  if ($endpoint) {
    $port = $endpoint.port
    $http = $endpoint.http
    $plugin = $endpoint.plugin
  } else {
    $plugin = @{ mounted = $false; http = $null; reachable = $false; state = $null; at = $null; ageSec = $null; verdict = 'unknown'; detail = 'host has no listening HTTP port' }
  }
  $script:Status.hostPort = $port
  $script:Status.httpStatus = $http
  $pollObj = $null
  if ($plugin.state -ne $null) { $pollObj = @{ state = $plugin.state; at = $plugin.at; ageSec = $plugin.ageSec } }
  $script:Status.plugin = [ordered]@{
    mounted = [bool]$plugin.mounted
    http = $plugin.http
    weixinPoll = $pollObj
    verdict = $plugin.verdict
    detail = $plugin.detail
  }

  $ageText = '-'
  if ($plugin.ageSec -ne $null) { $ageText = [string][int]$plugin.ageSec }
  $portText = '-'
  if ($port) { $portText = [string]$port }
  $pollText = '-'
  if ($plugin.state) { $pollText = [string]$plugin.state }
  $key = ("up;port={0};http={1};plugin={2}/{3};age={4}" -f $portText, $http, $plugin.verdict, $pollText, $ageText)
  if ($key -ne $script:LastCheckKey) {
    Log ("host check: pid {0}, port {1}, http {2}, plugin {3} ({4}), weixin-poll {5} age {6}s" -f
      $h.ProcessId, $portText, $http, $plugin.verdict, $plugin.detail, $pollText, $ageText)
    $script:LastCheckKey = $key
  } elseif ((Get-Date) -ge $script:NextHeartbeat) {
    Log ("heartbeat: host up pid {0}, port {1}, http {2}, plugin {3}, weixin-poll {4} age {5}s" -f
      $h.ProcessId, $portText, $http, $plugin.verdict, $pollText, $ageText)
    $script:NextHeartbeat = (Get-Date).AddMinutes(30)
  }

  if ($plugin.verdict -eq 'fail') {
    $script:PluginFailures += 1
    if ($script:PluginFailures -ge $AlertAfter) { Set-Alert 'plugin' $plugin.detail }
  } else {
    $script:PluginFailures = 0
    Clear-Alert 'plugin' 'plugin probe ok'
  }
  if (-not $port) {
    $script:HostHttpFailures += 1
    if ($script:HostHttpFailures -ge $AlertAfter) { Set-Alert 'host-http' ("host pid $($h.ProcessId) has no HTTP port answering") }
  } else {
    $script:HostHttpFailures = 0
    Clear-Alert 'host-http' 'host HTTP port answers'
  }
  $script:LastCheckAt = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
  $script:Status.lastCheckAt = $script:LastCheckAt
  Write-Status
}

# Control listener: polled from the main loop so request handling never blocks scheduling or the 60s host checks.
$listener = $null
$async = $null
if (-not $Once) {
  try {
    $listener = New-Object System.Net.HttpListener
    $listener.Prefixes.Add("http://127.0.0.1:$ControlPort/")
    $listener.Start()
    $async = $listener.BeginGetContext($null, $null)
    Log "control interface listening on http://127.0.0.1:$ControlPort/"
  } catch {
    Log ("control interface unavailable on port {0}: {1}" -f $ControlPort, $_.Exception.Message)
    if ($listener) { try { $listener.Close() } catch { } }
    $listener = $null
  }
}

if ($Once) {
  Invoke-HostCheck
  Write-Status
  Log 'once mode: host check complete; exiting'
  exit 0
}

$nextHostCheck = Get-Date
while ($true) {
  try {
    if ($listener -and $async) {
      if ($async.AsyncWaitHandle.WaitOne(200)) {
        try {
          $ctx = $listener.EndGetContext($async)
          Handle-ControlRequest $ctx
        } catch { }
        if ($listener) {
          try { $async = $listener.BeginGetContext($null, $null) } catch { $listener = $null; $async = $null }
        }
      }
    } else {
      Start-Sleep -Milliseconds 200
    }
    if ($script:Pending -and (Get-Date) -ge $script:Pending.ScheduledAt) { Invoke-ScheduledRestart }
    if ((Get-Date) -ge $nextHostCheck) {
      Invoke-HostCheck
      $nextHostCheck = (Get-Date).AddSeconds($IntervalSec)
    }
    if ($SessionMaintEnabled) {
      if ($script:SessionMaintRunning) { Complete-SessionMaint }
      if ((Get-Date) -ge $script:NextSessionMaintAt) {
        $script:NextSessionMaintAt = (Get-Date).AddSeconds($SessionMaintIntervalSec)
        $script:Status.sessionMaintenance.nextAt = $script:NextSessionMaintAt.ToString('yyyy-MM-dd HH:mm:ss')
        if (Test-Path -LiteralPath $PauseFile) {
          Log 'session-maintenance: paused (pause file present)'
        } elseif ($script:SessionMaintRunning) {
          Log 'session-maintenance: previous run still active; skip tick'
        } else {
          Start-SessionMaint
        }
      }
    }
    if ($script:PromoteAt -and (Get-Date) -ge $script:PromoteAt) {
      $hp = Get-HostProc
      if ($hp) {
        New-Item -ItemType Directory -Force -Path $script:LastGoodDir | Out-Null
        foreach ($pn in 'package.json','cordis.patch.yml') {
          $psrc = Join-Path $ProfileDir $pn
          if (Test-Path $psrc) { Copy-Item $psrc (Join-Path $script:LastGoodDir $pn) -Force }
        }
        Write-PluginManifest $script:LastGoodDir
        Log ('promoted current config to last-good after stable uptime: ' + $script:LastGoodDir)
      } else {
        Log 'promotion skipped: host not up'
      }
      $script:PromoteAt = $null
      Write-Status
    }
    if ($script:PendingRollback) {
      $rh = Get-HostProc
      if ($rh) { $script:PendingRollback = $false; Log 'host recovered; rollback cancelled' }
      elseif ((Get-Date) -ge $script:RollbackDeadline) {
        Log ('rollback: host still missing after ' + $RollbackMinutes + ' min; restoring latest backups')
        $script:PendingRollback = $false
        if (Restore-LatestBackup) { Log 'rollback applied; starting app with restored config' } else { Log 'rollback skipped: no backups found' }
        Restore-PluginCode $script:LastGoodDir
        Set-Alert 'rollback' 'host stayed down for 15 min; restored last-good config and restarted the app'
        Invoke-RotateFile $AppOutLog $MaxLogBytes 2
        Invoke-RotateFile $AppErrLog $MaxLogBytes 2
        Start-Process -FilePath $AppExe -RedirectStandardOutput $AppOutLog -RedirectStandardError $AppErrLog | Out-Null
        $script:StartingUntil = (Get-Date).AddSeconds(120)
        $rh2 = Wait-HostProc 60
        if ($rh2) {
          $rollbackCheck = Invoke-SelfCheck 90
          Log ("rollback start result: host up (pid $($rh2.ProcessId)); self-check " + $rollbackCheck.detail + $(if ($rollbackCheck.ok) { ' -> OK' } else { ' -> FAILED' }))
          Clear-Alert 'rollback' 'host up after rollback'
          if (-not $rollbackCheck.ok) { Set-Alert 'selfcheck' ("rollback start self-check failed: " + $rollbackCheck.detail) }
        } else {
          Log 'rollback start result: still missing'
          Set-Alert 'start-failed' 'host still missing after rollback start'
        }
        Write-Status
      }
    }
  } catch {
    Log ("loop error: " + $_.Exception.Message)
    Start-Sleep -Milliseconds 500
  }
}
