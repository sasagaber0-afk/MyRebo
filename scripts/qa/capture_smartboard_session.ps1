<#
.SYNOPSIS
  Low-overhead local SlideFlow Studio process-tree watcher for Smart Board lecture sessions.
  Requires no internet, no admin rights, and no third-party tools.
.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts/qa/capture_smartboard_session.ps1 -OutDir "%LOCALAPPDATA%\SlideFlow-Diagnostics\session-1"
#>
param(
  [string]$OutDir = "",
  [int]$IntervalSeconds = 3,
  [int]$MaxSamples = 4800,
  [switch]$StopWhenSlideFlowExits
)

$ErrorActionPreference = 'SilentlyContinue'

if ([string]::IsNullOrWhiteSpace($OutDir)) {
  $stamp = (Get-Date).ToUniversalTime().ToString('yyyyMMddTHHmmssZ')
  $base = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { [System.IO.Path]::GetTempPath() }
  $OutDir = Join-Path $base "SlideFlow-Diagnostics\session-$stamp"
}
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

$logPath = Join-Path $OutDir 'process_telemetry.jsonl'
$metaPath = Join-Path $OutDir 'session_host_info.json'

function Sanitize-UserText([string]$text) {
  if ([string]::IsNullOrEmpty($text)) { return $text }
  $res = $text -replace '([A-Za-z]:)?\\Users\\[^\\\/\s"'')]+', '$1\Users\<user>'
  $res = $res -replace '/Users/[^/\\\s"'')]+', '/Users/<user>'
  return $res
}

# Optional safe Win32 GetGuiResources helper for GDI/USER object leak detection
$guiHelperLoaded = $false
try {
  Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class SlideFlowGuiHelper {
  [DllImport("user32.dll")]
  public static extern uint GetGuiResources(IntPtr hProcess, uint uiFlags);
}
"@ -ErrorAction Stop
  $guiHelperLoaded = $true
} catch {
  $guiHelperLoaded = $false
}

function Get-GuiCounts($proc) {
  if (-not $guiHelperLoaded -or $null -eq $proc) {
    return @{ gdiObjects = $null; userObjects = $null }
  }
  try {
    $h = $proc.Handle
    if ($h -eq [IntPtr]::Zero) { return @{ gdiObjects = $null; userObjects = $null } }
    $gdi = [SlideFlowGuiHelper]::GetGuiResources($h, 0)
    $usr = [SlideFlowGuiHelper]::GetGuiResources($h, 1)
    return @{ gdiObjects = [int]$gdi; userObjects = [int]$usr }
  } catch {
    return @{ gdiObjects = $null; userObjects = $null }
  }
}

# Record hardware & Windows build snapshot once at start (no patient/user secrets)
try {
  $os = Get-CimInstance Win32_OperatingSystem
  $cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
  $gpu = Get-CimInstance Win32_VideoController | Select-Object Name, DriverVersion, DriverDate, AdapterRAM
  $monitors = @()
  try {
    $screens = [System.Windows.Forms.Screen]::AllScreens
    foreach ($s in $screens) {
      $monitors += @{
        primary = $s.Primary
        bounds = "$($s.Bounds.Width)x$($s.Bounds.Height)"
      }
    }
  } catch {}
  $hostInfo = @{
    capturedUtc = (Get-Date).ToUniversalTime().ToString('o')
    osCaption = [string]$os.Caption
    osBuild = [string]$os.BuildNumber
    osVersion = [string]$os.Version
    cpuName = [string]$cpu.Name
    physicalCores = [int]$cpu.NumberOfCores
    logicalProcessors = [int]$cpu.NumberOfLogicalProcessors
    totalMemoryMb = [math]::Round(($os.TotalVisibleMemorySize / 1024.0), 2)
    gpus = @($gpu | ForEach-Object { @{ name = $_.Name; driverVersion = $_.DriverVersion } })
    displayCount = $monitors.Count
  }
  $hostInfo | ConvertTo-Json -Depth 5 | Set-Content -Path $metaPath -Encoding UTF8
} catch {}

$sampleIndex = 0
$sawSlideFlow = $false
$IntervalSeconds = [math]::Max(2, [math]::Min(15, $IntervalSeconds))

while ($sampleIndex -lt $MaxSamples) {
  $nowUtc = (Get-Date).ToUniversalTime().ToString('o')
  $wmiProcs = @()
  try {
    $wmiProcs = @(Get-CimInstance Win32_Process -Filter "Name LIKE '%SlideFlow%'" | Select-Object ProcessId, ParentProcessId, Name, WorkingSetSize, ThreadCount, HandleCount, CommandLine)
  } catch {
    $wmiProcs = @()
  }

  $dotNetMap = @{}
  foreach ($p in (Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -like '*SlideFlow*' })) {
    $dotNetMap[$p.Id] = $p
  }

  if ($wmiProcs.Count -gt 0 -or $dotNetMap.Count -gt 0) {
    $sawSlideFlow = $true
  } elseif ($StopWhenSlideFlowExits -and $sawSlideFlow) {
    break
  }

  $procSnapshots = @()
  $totalWorkingSetMb = 0.0
  $anyNotResponding = $false

  foreach ($wp in $wmiProcs) {
    $pidInt = [int]$wp.ProcessId
    $dp = $dotNetMap[$pidInt]
    $wsMb = [math]::Round(([double]$wp.WorkingSetSize / 1048576.0), 2)
    $totalWorkingSetMb += $wsMb
    $responding = $true
    $cpuSec = $null
    $privMb = $null
    $gui = @{ gdiObjects = $null; userObjects = $null }
    if ($dp) {
      try { $responding = [bool]$dp.Responding } catch { $responding = $true }
      try { $cpuSec = [math]::Round($dp.CPU, 2) } catch {}
      try { $privMb = [math]::Round(([double]$dp.PrivateMemorySize64 / 1048576.0), 2) } catch {}
      $gui = Get-GuiCounts $dp
    }
    if (-not $responding) { $anyNotResponding = $true }

    $cmd = [string]$wp.CommandLine
    $role = 'main'
    if ($cmd -match '--type=renderer') { $role = 'renderer' }
    elseif ($cmd -match '--type=gpu-process') { $role = 'gpu' }
    elseif ($cmd -match '--type=utility') { $role = 'utility' }

    $procSnapshots += @{
      pid = $pidInt
      parentPid = [int]$wp.ParentProcessId
      role = $role
      responding = $responding
      cpuSec = $cpuSec
      workingSetMb = $wsMb
      privateMb = $privMb
      threads = [int]$wp.ThreadCount
      handles = [int]$wp.HandleCount
      gdiObjects = $gui.gdiObjects
      userObjects = $gui.userObjects
    }
  }

  $freeRamMb = $null
  $freePageFileMb = $null
  try {
    $osNow = Get-CimInstance Win32_OperatingSystem
    $freeRamMb = [math]::Round(($osNow.FreePhysicalMemory / 1024.0), 2)
    $freePageFileMb = [math]::Round(($osNow.FreeSpaceInPagingFiles / 1024.0), 2)
  } catch {}

  $diskAvgQueue = $null
  try {
    $perfDisk = Get-CimInstance Win32_PerfFormattedData_PerfDisk_LogicalDisk -Filter "Name='_Total'"
    if ($perfDisk) { $diskAvgQueue = [double]$perfDisk.CurrentDiskQueueLength }
  } catch {}

  $record = @{
    sampleIndex = $sampleIndex
    timestampUtc = $nowUtc
    processCount = $procSnapshots.Count
    totalWorkingSetMb = [math]::Round($totalWorkingSetMb, 2)
    anyNotResponding = $anyNotResponding
    systemFreeRamMb = $freeRamMb
    systemFreePageFileMb = $freePageFileMb
    diskQueueLength = $diskAvgQueue
    processes = $procSnapshots
  }

  $line = Sanitize-UserText(($record | ConvertTo-Json -Compress -Depth 5))
  Add-Content -Path $logPath -Value $line -Encoding UTF8

  $sampleIndex += 1
  Start-Sleep -Seconds $IntervalSeconds
}
