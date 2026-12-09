<#
.SYNOPSIS
  Collects redacted Windows Event Log entries relevant to hangs, crashes, GPU TDR resets,
  low memory, and disk errors over a time window. Marks restricted/missing logs as UNAVAILABLE.
.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts/qa/inspect_smartboard_windows_events.ps1 -HoursBack 4 -OutFile events.json
#>
param(
  [int]$HoursBack = 4,
  [string]$OutFile = ""
)

$ErrorActionPreference = 'SilentlyContinue'
$startTime = (Get-Date).AddHours(-1 * [math]::Max(1, $HoursBack))

function Sanitize-EventText([string]$text) {
  if ([string]::IsNullOrEmpty($text)) { return '' }
  $res = $text -replace '([A-Za-z]:)?\\Users\\[^\\\/\s"'')]+', '$1\Users\<user>'
  $res = $res -replace '/Users/[^/\\\s"'')]+', '/Users/<user>'
  $res = $res -replace '\s+', ' '
  if ($res.Length -gt 500) { $res = $res.Substring(0, 500) + '...' }
  return $res.Trim()
}

function Query-LogSafe([string]$logName, [int[]]$eventIds, [string]$category, [int]$maxEvents = 40) {
  try {
    $null = Get-WinEvent -ListLog $logName -ErrorAction Stop
  } catch {
    return @{
      logName = $logName
      category = $category
      status = 'UNAVAILABLE'
      reason = 'Log does not exist or requires elevated permissions'
      events = @()
    }
  }

  try {
    $filter = @{ LogName = $logName; StartTime = $startTime; ID = $eventIds }
    $raw = @(Get-WinEvent -FilterHashtable $filter -MaxEvents $maxEvents -ErrorAction Stop)
    $clean = @()
    foreach ($ev in $raw) {
      $msg = Sanitize-EventText([string]$ev.Message)
      # Keep Application/WER events relevant to SlideFlow/Electron/Desktop or system hardware/driver faults
      if ($logName -eq 'Application') {
        if ($msg -notmatch '(SlideFlow|Electron|chromium|dwm|explorer|Display|GPU)' -and $ev.Id -ne 1002 -and $ev.Id -ne 1000) {
          continue
        }
      }
      $clean += @{
        timeUtc = $ev.TimeCreated.ToUniversalTime().ToString('o')
        id = [int]$ev.Id
        level = [string]$ev.LevelDisplayName
        provider = [string]$ev.ProviderName
        message = $msg
      }
    }
    return @{
      logName = $logName
      category = $category
      status = 'AVAILABLE'
      eventCount = $clean.Count
      events = $clean
    }
  } catch [Exception] {
    if ($_.Exception.Message -match 'No events were found') {
      return @{
        logName = $logName
        category = $category
        status = 'AVAILABLE'
        eventCount = 0
        events = @()
      }
    }
    return @{
      logName = $logName
      category = $category
      status = 'UNAVAILABLE'
      reason = Sanitize-EventText($_.Exception.Message)
      events = @()
    }
  }
}

$queries = @(
  (Query-LogSafe 'Application' @(1000, 1001, 1002) 'AppHang_AppError_WER'),
  (Query-LogSafe 'System' @(4101) 'DisplayDriver_TDR_Reset'),
  (Query-LogSafe 'System' @(2004) 'ResourceExhaustion'),
  (Query-LogSafe 'System' @(7, 11, 51, 129, 153) 'Disk_Controller_Reset'),
  (Query-LogSafe 'System' @(17, 18, 19, 47) 'WHEA_Hardware_Errors')
)

$report = @{
  inspectedAtUtc = (Get-Date).ToUniversalTime().ToString('o')
  hoursBack = $HoursBack
  note = 'Paths and user names are redacted. UNAVAILABLE logs mean no permission or missing log channel, not absence of faults.'
  queries = $queries
}

$json = $report | ConvertTo-Json -Depth 6
if ([string]::IsNullOrWhiteSpace($OutFile)) {
  Write-Output $json
} else {
  $parent = Split-Path -Parent $OutFile
  if ($parent) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
  $json | Set-Content -Path $OutFile -Encoding UTF8
}
