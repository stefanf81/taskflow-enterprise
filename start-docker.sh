#!/bin/bash

# =========================================================================================
# TaskFlow Docker Compose Startup Script
# This script builds the optimized Docker images, runs static security analysis,
# and spins up the entire application stack in isolated Docker networks.
# =========================================================================================

# Exit immediately if any command fails, so a failed build step never starts the cluster.
# Dockerfile lint findings (section 3) are reported but do not stop it; CI gates on them.
set -e

# Enforce BuildKit for parallelized, high-performance container compilations
export DOCKER_BUILDKIT=1
export COMPOSE_DOCKER_CLI_BUILD=1

# Automatically move to the directory where this script is located.
# This guarantees the script works perfectly regardless of where the user executes it from.
SCRIPT_DIR="$( cd "$( dirname "${BASH_SOURCE[0]}" )" &> /dev/null && pwd )"
cd "$SCRIPT_DIR"

compose=(docker compose)
if [ "$#" -eq 1 ] && [ "$1" = "--e2e" ]; then
    compose+=(-f docker-compose.yml -f docker-compose.e2e.yml)
elif [ "$#" -ne 0 ]; then
    echo "Usage: $0 [--e2e]" >&2
    exit 2
fi

echo "============================================"
echo "🚀 Starting TaskFlow Full-Stack App in Docker"
echo "============================================"

# =========================================================================================
# 1. Prerequisite Checks
# =========================================================================================
# Check if the Docker daemon is actively running on the host machine.
if ! docker info >/dev/null 2>&1; then
    echo "❌ Error: Docker daemon is not running. Please start Docker first."
    exit 1
fi

# =========================================================================================
# 2. Build backend and frontend artifacts on the host
# Reusing pre-built artifacts in Docker is a huge optimization that prevents in-container rebuilding.
# =========================================================================================
echo "🔨 Building backend JAR on the host..."
# The daemon that ./gradlew check left running (verify.sh) is reused; --no-daemon forked a cold
# single-use JVM because gradle.properties sets org.gradle.jvmargs.
./gradlew bootJar

echo "🔨 Building frontend production bundle on the host..."
# One install from the root for every workspace (README "Install"). `npm ci` inside frontend/
# acts as `npm ci --workspace frontend`: it deletes the root node_modules and reinstalls only the
# frontend, leaving shared/* and the root tooling uninstalled afterwards.
# Skipped only when the tree was installed from THIS lockfile by a root install: the stamp below
# records the lockfile's hash and lives inside node_modules, so a different lockfile and a
# workspace-scoped `npm ci` (which wipes the root node_modules, stamp included) both bring the
# install back. Modification times could not tell those apart: npm rewrites
# node_modules/.package-lock.json on a partial install too, leaving it newer than the lockfile
# while shared/* and the root tooling are missing. verify.sh has just run every lint and
# test against a complete tree; reinstalling it cost 15-45 s.
INSTALL_STAMP="node_modules/.taskflow-root-install"
if command -v sha256sum >/dev/null 2>&1; then
    LOCK_HASH="$(sha256sum package-lock.json | cut -d' ' -f1)"
else
    LOCK_HASH="$(shasum -a 256 package-lock.json | cut -d' ' -f1)"
fi
if [ ! -f "$INSTALL_STAMP" ] || [ "$(cat "$INSTALL_STAMP")" != "$LOCK_HASH" ]; then
    npm ci --prefer-offline --no-audit --no-fund
    printf '%s\n' "$LOCK_HASH" > "$INSTALL_STAMP"
else
    echo "   node_modules was installed from this package-lock.json; skipping npm ci (delete node_modules to force it)."
fi
npm --prefix frontend run build:release

echo "📦 Building images..."
"${compose[@]}" build

# =========================================================================================
# 3. Shift-Left Security: Static Lints
# Same ignored rules as ci.yml's Dockerfile Lint job, which is the gate. Here a finding, or a
# linter that could not run (e.g. offline), is reported and the start continues.
# 
# [PERFORMANCE TWEAK] These IO/CPU-heavy scans are now backgrounded to run concurrently!
# =========================================================================================
echo "🔍 Running static lints in parallel..."

# hadolint-image: tracked by the dedicated regex manager in .github/renovate.json
HADOLINT_IMAGE="hadolint/hadolint:v2.17.0@sha256:fcfb13bca1f605f3eb57d6afe57feb3451d1d4cbdfee1d3bdeeb3e7275b0f569"

docker run --rm -i "$HADOLINT_IMAGE" hadolint --ignore DL3008 - < Dockerfile &
BACKEND_LINT=$!
docker run --rm -i "$HADOLINT_IMAGE" hadolint --ignore DL3018 - < frontend/Dockerfile &
FRONTEND_LINT=$!

LINT_FAILED=""
wait "$BACKEND_LINT" || LINT_FAILED="Dockerfile"
wait "$FRONTEND_LINT" || LINT_FAILED="${LINT_FAILED:+$LINT_FAILED and }frontend/Dockerfile"
if [ -n "$LINT_FAILED" ]; then
    echo "⚠️  Hadolint reported issues or could not run for ${LINT_FAILED} (see above); starting anyway." >&2
else
    echo "✅ Dockerfile lint passed."
fi

# =========================================================================================
# 4. Spin up Containers
# The `-d` flag runs the containers in detached (background) mode.
# Docker Compose will automatically provision the zero-trust networks (`frontend-tier` & `backend-tier`)
# and enforce read-only filesystems and dropped capabilities as defined in the yaml.
# =========================================================================================
echo "🚀 Spinning up containers..."
"${compose[@]}" up -d

echo ""
echo "================================================="
echo "🎉 TaskFlow is successfully running in containers!"
echo "================================================="
echo "🖥️  Frontend       : http://localhost:4200"
echo "🔌 API             : http://localhost:4200/api/v1/appointments"
echo "📖 Swagger API Docs: disabled in the Compose production profile"
echo "🛢️  Durable Database: PostgreSQL 19 (Host port 5432)"
echo "================================================="
echo "💡 To view container logs:  docker compose logs -f"
echo "💡 To stop the application: ./stop-docker.sh"
echo "================================================="
