<#
.SYNOPSIS
Creates and verifies a full-instance backup of Creator OS (store.json + storage/ + manifest.json)
from the Docker named volume `creator_os_data` on Windows.

.DESCRIPTION
Safely stops the Creator OS Compose service if running, backs up /app/.data (read-only) to a host
directory outside the Git repository and Docker volume using UID/GID 1001:1001, verifies the
SHA-256 manifest, and restores the original service state in a finally block.
#>
[CmdletBinding()]
param(
  [string]$BackupRoot = $(if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'CreatorOS\backups' } else { Join-Path $HOME 'CreatorOS\backups' }),
  [int]$RetentionCount = 14,
  [string]$ComposeFile = '',
  [string]$ServiceName = 'creator-os',
  [string]$VolumeName = 'creator_os_data',
  [string]$ImageName = 'creator-os:2.4-personal',
  [string]$ReadinessUrl = 'http://127.0.0.1:8080/readyz'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ($RetentionCount -lt 1) {
  throw "INVALID_RETENTION_COUNT: -RetentionCount must be a positive integer (>= 1); received $RetentionCount."
}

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

if (-not (Test-Path -LiteralPath $BackupRoot)) {
  New-Item -ItemType Directory -Force -Path $BackupRoot | Out-Null
}
$BackupRootResolved = (Resolve-Path -LiteralPath $BackupRoot).Path

# Validate backup destination is writable by UID/GID 1001:1001 BEFORE stopping the service
$probeOut = docker run --rm -v "${BackupRootResolved}:/backups" $ImageName sh -c 'touch /backups/.write-probe && rm -f /backups/.write-probe' 2>&1
if ($LASTEXITCODE -ne 0) {
  throw "BACKUP_ROOT_NOT_WRITABLE: Helper container (UID 1001) cannot write to '$BackupRootResolved'. Details: $probeOut"
}

$runningIds = @(docker compose -f $ComposeFile ps --status running -q $ServiceName 2>$null | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
$wasRunning = ($runningIds.Count -gt 0)
$operationErr = $null

try {
  if ($wasRunning) {
    Write-Host "[Creator OS] Stopping service '$ServiceName' for consistent backup (short maintenance interruption)..."
    docker compose -f $ComposeFile stop -t 30 $ServiceName | Out-Null
    if ($LASTEXITCODE -ne 0) {
      throw "COMPOSE_STOP_FAILED: Failed to stop '$ServiceName' cleanly."
    }
  }

  Write-Host "[Creator OS] Creating backup from volume '$VolumeName' into '$BackupRootResolved'..."
  $backupJson = docker run --rm `
    -v "${VolumeName}:/app/.data:ro" `
    -v "${BackupRootResolved}:/backups" `
    $ImageName `
    bun run scripts/backup.ts --data-dir /app/.data --backup-dir /backups --retention $RetentionCount

  if ($LASTEXITCODE -ne 0) {
    throw 'BACKUP_FAILED: scripts/backup.ts exited with a non-zero status.'
  }

  $parsed = ($backupJson -join "`n") | ConvertFrom-Json
  $backupName = Split-Path -Leaf $parsed.backupDir
  $hostBackupDir = Join-Path $BackupRootResolved $backupName

  Write-Host "[Creator OS] Verifying backup SHA-256 manifest for '$backupName'..."
  $verifyOut = docker run --rm `
    -v "${hostBackupDir}:/backups/${backupName}:ro" `
    $ImageName `
    bun run scripts/restore.ts --backup-dir "/backups/${backupName}" --verify-only

  if ($LASTEXITCODE -ne 0) {
    throw "BACKUP_VERIFY_FAILED: Verification failed for '$hostBackupDir'."
  }

  $verifyParsed = ($verifyOut -join "`n") | ConvertFrom-Json
  if (-not $verifyParsed.verifyOnly -or $verifyParsed.storeChecksumSha256 -ne $parsed.storeChecksumSha256) {
    throw 'BACKUP_VERIFY_MISMATCH: Verification output did not match created backup checksum.'
  }

  Write-Host ''
  Write-Host '=== Creator OS Backup Complete ==='
  Write-Host "Backup Location : $hostBackupDir"
  Write-Host "Backup Name     : $backupName"
  Write-Host "Store SHA-256   : $($parsed.storeChecksumSha256)"
  Write-Host "Media Files     : $($parsed.mediaCount) ($($parsed.totalMediaBytes) bytes)"
  Write-Host 'Verification    : VERIFIED'
  if ($parsed.prunedBackups -and $parsed.prunedBackups.Count -gt 0) {
    Write-Host "Pruned Old      : $($parsed.prunedBackups -join ', ')"
  }
  Write-Host 'NOTE: Backups do NOT include .env.production. Keep SESSION_SECRET and TOKEN_ENCRYPTION_KEYS backed up separately in a password manager or encrypted offline storage.'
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
        Write-Warning "[Creator OS] Backup failed, but service '$ServiceName' was restarted and is READY ($ReadinessUrl returned ready: true)."
      } elseif ($restartOk) {
        Write-Warning "[Creator OS] Backup failed AND service '$ServiceName' restarted but did NOT report ready=true at '$ReadinessUrl' within 30s. Check logs: docker compose -f `"$ComposeFile`" logs --tail=50 $ServiceName"
      } else {
        Write-Warning "[Creator OS] Backup failed AND automatic restart of '$ServiceName' failed. Manual recovery: docker compose -f `"$ComposeFile`" up -d"
      }
    } else {
      if (-not $restartOk) {
        throw "SERVICE_RESTART_FAILED: Backup succeeded, but restarting '$ServiceName' failed. Manual recovery: docker compose -f `"$ComposeFile`" up -d"
      }
      if (-not $readyOk) {
        throw "READINESS_CHECK_FAILED: Backup succeeded and '$ServiceName' restarted, but '$ReadinessUrl' did not report ready=true within 30s. Manual recovery: docker compose -f `"$ComposeFile`" logs --tail=50 $ServiceName"
      }
      Write-Host 'Readiness Status : READY (ready: true)'
    }
  }
}

if ($null -ne $operationErr) {
  throw $operationErr
}
