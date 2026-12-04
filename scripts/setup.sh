#!/usr/bin/env bash
# Starts Postgres (Docker), waits until it is healthy, runs migrations and
# seeds demo users. Safe to run again. If DATABASE_URL is set (in the
# environment or in .env), Docker is skipped and that database is used.
set -euo pipefail
cd "$(dirname "$0")/.."

if [ -f .env ]; then
  set -a
  # shellcheck disable=SC1091
  . ./.env
  set +a
fi

if [ -n "${DATABASE_URL:-}" ]; then
  echo "Using DATABASE_URL from your environment, skipping Docker."
else
  if ! command -v docker >/dev/null 2>&1; then
    echo "Docker is not installed. Install Docker Desktop (or docker engine), or set DATABASE_URL to an existing Postgres." >&2
    exit 1
  fi
  if ! docker info >/dev/null 2>&1; then
    echo "Docker is installed but not running. Start Docker Desktop and run this script again." >&2
    exit 1
  fi
  echo "Starting Postgres 16 on localhost:5433 ..."
  docker compose up -d db

  echo -n "Waiting for Postgres to report healthy "
  container="$(docker compose ps -q db)"
  for _ in $(seq 1 60); do
    status="$(docker inspect -f '{{.State.Health.Status}}' "$container" 2>/dev/null || echo starting)"
    if [ "$status" = "healthy" ]; then break; fi
    echo -n "."
    sleep 1
  done
  echo
  if [ "$status" != "healthy" ]; then
    echo "Postgres did not become healthy in 60s. Check: docker compose logs db" >&2
    exit 1
  fi
fi

if [ ! -d node_modules ]; then
  echo "Installing dependencies ..."
  npm install
fi

npm run --silent build:server
node dist/server/cli.js wait
node dist/server/cli.js setup

echo
echo "Database ready. Start the app with: npm start"
