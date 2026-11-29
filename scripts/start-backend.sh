#!/usr/bin/env bash
# Runs the backend this app is pinned to (upstream.json backendImage) on localhost:8080:
# the signed image stefanf81/taskflow-enterprise publishes, default profile (in-memory H2 with
# the demo seed data, no Redis; admin / admin-password). The same backend the Detox CI jobs use.
#
#   scripts/start-backend.sh        start (detached) and wait for readiness
#   scripts/start-backend.sh stop   stop and remove the container
#
# For the full stack (PostgreSQL, Redis, nginx on :4200) run upstream's ./start-docker.sh in a
# checkout of stefanf81/taskflow-enterprise instead.
set -euo pipefail

cd "$(dirname "$0")/.."
name=taskflow-mobile-backend

if [[ "${1:-}" == "stop" ]]; then
  docker rm -f "$name" > /dev/null 2>&1 || true
  echo "Stopped $name."
  exit 0
fi

ref="$(node -p "const b = require('./upstream.json').backendImage; b.image + '@' + b.digest")"
echo "Starting ${ref}"
docker rm -f "$name" > /dev/null 2>&1 || true
# Loopback only: the backend runs with the demo admin login. The iOS simulator reaches the host's
# localhost and the Android emulator reaches it as 10.0.2.2. No --rm, so a crashed container keeps
# its logs; the next start or `stop` removes it.
# No OTLP collector runs locally either; tracing stays on, only the export is off.
docker run -d --name "$name" --platform linux/amd64 -p 127.0.0.1:8080:8080 \
  -e MANAGEMENT_TRACING_EXPORT_OTLP_ENABLED=false "$ref" > /dev/null

for _ in $(seq 1 120); do
  if curl -fs --max-time 3 http://localhost:8080/actuator/health/readiness > /dev/null; then
    echo "Backend ready on http://localhost:8080 (stop with: scripts/start-backend.sh stop)"
    exit 0
  fi
  if ! docker inspect -f '{{.State.Running}}' "$name" 2> /dev/null | grep -q true; then
    echo "Backend container exited; its last log lines:" >&2
    docker logs --tail 50 "$name" >&2 || true
    exit 1
  fi
  sleep 1
done
echo "Backend did not become ready within 120 s; see: docker logs $name" >&2
exit 1
