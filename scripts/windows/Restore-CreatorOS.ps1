<#
.SYNOPSIS
Safely restores a verified Creator OS backup into the `creator_os_data` Docker volume on Windows.

.DESCRIPTION
Verifies the backup's SHA-256 manifest BEFORE stopping Creator OS, requires explicit confirmation,
stops the running service, restores into `/app/.data` while preserving the `.pre-restore-*` snapshot,
restarts the service if it was running, and verifies `/readyz` returns `ready: true`.
#>
[CmdletBinding(SupportsShouldProcess = $true, ConfirmImpact = 'Medium')]
param(
  [Parameter(Mandatory = $true)]
  [string]$BackupName,
  [string]$BackupRoot = $(if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'CreatorOS\backups' } else { Join-Path $HOME 'CreatorOS\backups' }),
  [string]$ComposeFile = '',
  [string]$ServiceName = 'creator-os',
  [string]$VolumeName = 'creator_os_data',
  [string]$ImageName = 'creator-os:2.4-personal',
  [string]$ReadinessUrl = 'http://127.0.0.1:8080/readyz',
  [switch]$Force
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$RepoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
if ([string]::IsNullOrWhiteSpace($ComposeFile)) {
  $ComposeFile = Join-Path $RepoRoot 'compose.prod.yaml'
}

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
  throw 'DOCKER_CLI_MISSING: Docker CLI (docker) is not installed or not in PATH.'
}

$null = docker info --format '{{.ServerVersion}}' 2>$null
if ($LASTEXITCODE -ne 0) {
  throw 'DOCKER_DAEMON_UNAVAILABLE: Docker daemon is not running. Start Docker Desktop and retry.'
}

if (-not (Test-Path -LiteralPath $ComposeFile -PathType Leaf)) {
  throw "COMPOSE_FILE_MISSING: Compose file not found at '$ComposeFile'."
}

$null = docker image inspect $ImageName 2>$null
if ($LASTEXITCODE -ne 0) {
  throw "DOCKER_IMAGE_MISSING: Image '$ImageName' not found. Build it first with 'docker build -t $ImageName .'."
}

$null = docker volume inspect $VolumeName 2>$null
if ($LASTEXITCODE -ne 0) {
  throw "DOCKER_VOLUME_MISSING: Named volume '$VolumeName' does not exist."
}

$candidatePath = if (Test-Path -LiteralPath $BackupName -PathType Container) {
  $BackupName
} else {
  Join-Path $BackupRoot $BackupName
}

if (-not (Test-Path -LiteralPath $candidatePath -PathType Container)) {
  throw "BACKUP_NOT_FOUND: Selected backup '$BackupName' does not exist under '$BackupRoot'."
}

$resolvedBackupDir = (Resolve-Path -LiteralPath $candidatePath).Path
$leafName = Split-Path -Leaf $resolvedBackupDir

# 1. Verify backup completely BEFORE touching the running application or volume
Write-Host "[Creator OS] Pre-restore SHA-256 verification of '$leafName'..."
$verifyScript = Join-Path $PSScriptRoot 'Verify-CreatorOSBackup.ps1'
& $verifyScript -BackupPathOrName $resolvedBackupDir -ImageName $ImageName
if ($LASTEXITCODE -ne 0) {
  throw "RESTORE_ABORTED: Backup '$leafName' failed integrity verification."
}

if (-not $PSCmdlet.ShouldProcess("Docker volume '$VolumeName'", "Restore verified backup '$leafName' (preserves .pre-restore-* snapshot)")) {
  return
}

if (-not $Force) {
  Write-Warning "This will replace live data in Docker volume '$VolumeName' with backup '$leafName' (a .pre-restore-* safety snapshot will be preserved)."
  $confirmation = Read-Host "Type RESTORE to proceed"
  if ($confirmation -cne 'RESTORE') {
    throw 'RESTORE_CANCELLED: Explicit confirmation "RESTORE" was not provided.'
  }
}

$runningIds = @(docker compose -f $ComposeFile ps --status running -q $ServiceName 2>$null | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
$wasRunning = ($runningIds.Count -gt 0)
$operationErr = $null

try {
  if ($wasRunning) {
    Write-Host "[Creator OS] Stopping service '$ServiceName' before restore..."
    docker compose -f $ComposeFile stop -t 30 $ServiceName | Out-Null
    if ($LASTEXITCODE -ne 0) {
      throw "COMPOSE_STOP_FAILED: Failed to stop '$ServiceName' cleanly."
    }
  }

  Write-Host "[Creator OS] Restoring '$leafName' into volume '$VolumeName'..."
  $restoreJson = docker run --rm `
    -v "${VolumeName}:/app/.data" `
    -v "${resolvedBackupDir}:/backups/${leafName}:ro" `
    $ImageName `
    bun run scripts/restore.ts --backup-dir "/backups/${leafName}" --target-dir /app/.data

  if ($LASTEXITCODE -ne 0) {
    throw 'RESTORE_FAILED: scripts/restore.ts exited with a non-zero status.'
  }

  $parsed = ($restoreJson -join "`n") | ConvertFrom-Json

  Write-Host ''
  Write-Host '=== Creator OS Restore Complete ==='
  Write-Host "Restored Backup    : $resolvedBackupDir"
  Write-Host "Pre-Restore Snap   : $($parsed.preRestoreSnapshotDir)"
  Write-Host "Store SHA-256      : $($parsed.storeChecksumSha256)"
  Write-Host "Verified Media     : $($parsed.verifiedMediaCount)"
}
catch {
  $operationErr = $_
}
finally {
  if ($wasRunning) {
    Write-Host "[Creator OS] Restarting service '$ServiceName'..."
    $restartOk = $false
    $readyOk = $false
    docker compose -f $ComposeFile start $ServiceName | Out-Null
    if ($LASTEXITCODE -eq 0) {
      $restartOk = $true
      for ($i = 0; $i -lt 30; $i++) {
        try {
          $resp = Invoke-RestMethod -Uri $ReadinessUrl -TimeoutSec 3
          if ($resp.ready -eq $true) {
            $readyOk = $true
            break
          }
        } catch {
          Start-Sleep -Seconds 1
        }
      }
    }

    if ($null -ne $operationErr) {
      if ($readyOk) {
        Write-Warning "[Creator OS] Restore failed, but service '$ServiceName' was restarted and is READY ($ReadinessUrl returned ready: true)."
      } elseif ($restartOk) {
        Write-Warning "[Creator OS] Restore failed AND service '$ServiceName' restarted but did NOT report ready=true at '$ReadinessUrl' within 30s. Check logs: docker compose -f `"$ComposeFile`" logs --tail=50 $ServiceName"
      } else {
        Write-Warning "[Creator OS] Restore failed AND automatic restart of '$ServiceName' failed. Manual recovery: docker compose -f `"$ComposeFile`" up -d"
      }
    } else {
      if (-not $restartOk) {
        throw "SERVICE_RESTART_FAILED: Restore succeeded, but restarting '$ServiceName' failed. Manual recovery: docker compose -f `"$ComposeFile`" up -d"
      }
      if (-not $readyOk) {
        throw "READINESS_CHECK_FAILED: Restore succeeded and '$ServiceName' restarted, but '$ReadinessUrl' did not report ready=true within 30s. Manual recovery: docker compose -f `"$ComposeFile`" logs --tail=50 $ServiceName"
      }
      Write-Host 'Readiness Status   : READY (ready: true)'
    }
  }
}

if ($null -ne $operationErr) {
  throw $operationErr
}
