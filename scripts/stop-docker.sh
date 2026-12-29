#!/bin/bash

# =========================================================================================
# TaskFlow Docker Compose Teardown Script
# Safely spins down the container orchestration, cleans up networks, and preserves volumes.
# =========================================================================================

# Exit on the first failure: without it the script reported success when Compose had failed.
set -euo pipefail

# Run from the repository root regardless of the caller's working directory.
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

echo "=========================================="
echo "🛑 Stopping TaskFlow Full-Stack App"
echo "=========================================="

# Check for Docker daemon to prevent confusing Compose errors
if ! docker info >/dev/null 2>&1; then
    echo "❌ Error: Docker daemon is not running. Please start Docker."
    exit 1
fi

echo "🔌 Shutting down containers and removing temporary networks..."
# Include the optional Playwright inbox, if the stack was started with --e2e.
# Note: Named volumes (pgdata, redisdata) are inherently preserved by default.
docker compose -f docker-compose.yml -f docker-compose.e2e.yml down

echo "✅ App stopped successfully!"
