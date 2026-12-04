# Starts Postgres (Docker), waits until it is healthy, runs migrations and
# seeds demo users. Safe to run again. If DATABASE_URL is set (in the
# environment or in .env), Docker is skipped and that database is used.
#
# Run from the repo root:
#   powershell -ExecutionPolicy Bypass -File scripts\setup.ps1
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')

if (Test-Path .env) {
  Get-Content .env | ForEach-Object {
    if ($_ -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$' -and -not $_.TrimStart().StartsWith('#')) {
      if (-not [Environment]::GetEnvironmentVariable($Matches[1])) {
        [Environment]::SetEnvironmentVariable($Matches[1], $Matches[2].Trim('"'))
      }
    }
  }
}

if ($env:DATABASE_URL) {
  Write-Host 'Using DATABASE_URL from your environment, skipping Docker.'
} else {
  if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    Write-Error 'Docker is not installed. Install Docker Desktop, or set DATABASE_URL to an existing Postgres.'
  }
  docker info *> $null
  if ($LASTEXITCODE -ne 0) {
    Write-Error 'Docker is installed but not running. Start Docker Desktop and run this script again.'
  }
  Write-Host 'Starting Postgres 16 on localhost:5433 ...'
  docker compose up -d db
  if ($LASTEXITCODE -ne 0) { Write-Error 'docker compose up failed.' }

  Write-Host -NoNewline 'Waiting for Postgres to report healthy '
  $container = (docker compose ps -q db).Trim()
  $status = 'starting'
  for ($i = 0; $i -lt 60; $i++) {
    $status = (docker inspect -f '{{.State.Health.Status}}' $container 2>$null)
    if ($status -eq 'healthy') { break }
    Write-Host -NoNewline '.'
    Start-Sleep -Seconds 1
  }
  Write-Host ''
  if ($status -ne 'healthy') { Write-Error 'Postgres did not become healthy in 60s. Check: docker compose logs db' }
}

if (-not (Test-Path node_modules)) {
  Write-Host 'Installing dependencies ...'
  npm install
  if ($LASTEXITCODE -ne 0) { Write-Error 'npm install failed.' }
}

npm run --silent build:server
if ($LASTEXITCODE -ne 0) { Write-Error 'Build failed.' }
node dist/server/cli.js wait
if ($LASTEXITCODE -ne 0) { exit 1 }
node dist/server/cli.js setup
if ($LASTEXITCODE -ne 0) { exit 1 }

Write-Host ''
Write-Host 'Database ready. Start the app with: npm start'
