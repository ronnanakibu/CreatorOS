<#
.SYNOPSIS
Verifies a Creator OS full-instance backup bundle (manifest.json, store.json, and all media SHA-256 checksums).

.DESCRIPTION
Mounts ONLY the selected backup directory read-only inside the Creator OS container and runs
`scripts/restore.ts --verify-only`. Never mounts or modifies the live `creator_os_data` volume.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [string]$BackupPathOrName,
  [string]$BackupRoot = $(if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'CreatorOS\backups' } else { Join-Path $HOME 'CreatorOS\backups' }),
  [string]$ImageName = 'creator-os:2.4-personal'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
  throw 'DOCKER_CLI_MISSING: Docker CLI (docker) is not installed or not in PATH.'
}

$null = docker info --format '{{.ServerVersion}}' 2>$null
if ($LASTEXITCODE -ne 0) {
  throw 'DOCKER_DAEMON_UNAVAILABLE: Docker daemon is not running. Start Docker Desktop and retry.'
}

$null = docker image inspect $ImageName 2>$null
if ($LASTEXITCODE -ne 0) {
  throw "DOCKER_IMAGE_MISSING: Image '$ImageName' not found. Build it first with 'docker build -t $ImageName .'."
}

$candidatePath = $BackupPathOrName
if (-not (Test-Path -LiteralPath $candidatePath -PathType Container)) {
  $candidatePath = Join-Path $BackupRoot $BackupPathOrName
}

if (-not (Test-Path -LiteralPath $candidatePath -PathType Container)) {
  throw "BACKUP_NOT_FOUND: Backup directory not found at '$BackupPathOrName' or '$candidatePath'."
}

$resolvedBackupDir = (Resolve-Path -LiteralPath $candidatePath).Path
$backupName = Split-Path -Leaf $resolvedBackupDir

$verifyJson = docker run --rm `
  -v "${resolvedBackupDir}:/backups/${backupName}:ro" `
  $ImageName `
  bun run scripts/restore.ts --backup-dir "/backups/${backupName}" --verify-only

if ($LASTEXITCODE -ne 0) {
  throw "BACKUP_VERIFICATION_FAILED: Verification failed for '$resolvedBackupDir'."
}

$parsed = ($verifyJson -join "`n") | ConvertFrom-Json
Write-Host '=== Creator OS Backup Verification ==='
Write-Host "Backup Directory : $resolvedBackupDir"
Write-Host "Store SHA-256    : $($parsed.storeChecksumSha256)"
Write-Host "Verified Media   : $($parsed.verifiedMediaCount)"
Write-Host 'Status           : VERIFIED'
