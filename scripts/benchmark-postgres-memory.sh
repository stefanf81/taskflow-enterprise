#!/usr/bin/env bash
# Concurrent memory-pressure benchmark for the Compose PostgreSQL 19 container.
#
# Starts a throwaway PostgreSQL container with the exact image, memory/CPU limits,
# shm_size, read-only rootfs, tmpfs mounts, and -c tuning flags from docker-compose.yml,
# populates a realistic dataset, then runs concurrent sort + hash-join + pgbench workers
# while sampling container memory peak and OOM events.
#
# Usage:
#   scripts/benchmark-postgres-memory.sh
#   CLIENTS=25 DURATION=30 ROWS=200000 scripts/benchmark-postgres-memory.sh
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

CLIENTS="${CLIENTS:-25}"
DURATION="${DURATION:-30}"
ROWS="${ROWS:-150000}"
PG_IMAGE="$(sed -n 's/^ *image: *\(postgres:[^ ]*\).*/\1/p' docker-compose.yml | head -1)"
CONTAINER="pg-mem-bench-$$"

[ -n "$PG_IMAGE" ] || { echo "could not read postgres image from docker-compose.yml" >&2; exit 1; }
command -v docker >/dev/null || { echo "docker is required" >&2; exit 1; }
docker info >/dev/null 2>&1 || { echo "Docker daemon is not running" >&2; exit 1; }

cleanup() {
  docker rm -fv "$CONTAINER" >/dev/null 2>&1 || true
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Extract PostgreSQL -c flags verbatim from docker-compose.yml's db service.
PG_FLAGS=()
while IFS= read -r flag; do
  [ -n "$flag" ] && PG_FLAGS+=(-c "$flag")
done < <(awk '
  /^  db:/ { in_db=1; next }
  in_db && /^  [a-z]/ { exit }
  in_db && /^      - "[a-z_]+=/ {
    gsub(/^      - "|"[[:space:]]*$/, "")
    print
  }
' docker-compose.yml)

echo "==> Starting ${PG_IMAGE} (cpus=2.0, memory=1024m, shm=256m, read-only) with $(( ${#PG_FLAGS[@]} / 2 )) settings"
docker run -d --name "$CONTAINER" \
  --user postgres \
  --read-only \
  --tmpfs /tmp:rw,nosuid,nodev,noexec,size=64m,uid=70,gid=70,mode=1777 \
  --tmpfs /run/postgresql:rw,nosuid,nodev,noexec,size=16m,uid=70,gid=70,mode=1775 \
  --cap-drop ALL --security-opt no-new-privileges:true \
  --cpus 2.0 --memory 1024m --memory-swap 1024m --shm-size 256m --pids-limit 256 \
  -e POSTGRES_DB=taskflow -e POSTGRES_USER=postgres -e POSTGRES_PASSWORD=bench \
  "$PG_IMAGE" postgres "${PG_FLAGS[@]}" >/dev/null

for _ in $(seq 1 60); do
  docker exec "$CONTAINER" pg_isready -h 127.0.0.1 -U postgres -d taskflow >/dev/null 2>&1 && break
  sleep 1
done
docker exec "$CONTAINER" pg_isready -h 127.0.0.1 -U postgres -d taskflow >/dev/null

echo "==> Seeding ${ROWS} synthetic rows for concurrent hash-join / sort pressure..."
docker exec -i "$CONTAINER" psql -v ON_ERROR_STOP=1 -U postgres -d taskflow >/dev/null <<SQL
CREATE TABLE bench_appointments (
  id BIGSERIAL PRIMARY KEY,
  barber_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  booking_date DATE NOT NULL,
  payload TEXT NOT NULL
);
INSERT INTO bench_appointments (barber_name, customer_email, booking_date, payload)
SELECT
  'barber_' || (g % 12),
  'user_' || (g % 5000) || '@example.com',
  DATE '2026-01-01' + (g % 365),
  repeat(md5(g::text), 4)
FROM generate_series(1, ${ROWS}) AS g;
ANALYZE bench_appointments;
SQL

BENCH_SQL='
SELECT a.barber_name, count(*), max(a.payload)
FROM bench_appointments a
JOIN bench_appointments b
  ON a.booking_date = b.booking_date AND a.barber_name = b.barber_name
WHERE a.id <= 40000 AND b.id <= 40000
GROUP BY a.barber_name
ORDER BY count(*) DESC;
'

echo "==> Running ${CLIENTS} concurrent clients for ${DURATION}s..."
docker exec -i "$CONTAINER" sh -c 'cat > /tmp/mem_bench.sql' <<< "$BENCH_SQL"

docker exec "$CONTAINER" pgbench -U postgres -d taskflow \
  -c "$CLIENTS" -j 4 -T "$DURATION" -n -f /tmp/mem_bench.sql

oom_killed="$(docker inspect "$CONTAINER" --format '{{.State.OOMKilled}}')"
mem_usage="$(docker stats --no-stream --format '{{.MemUsage}} ({{.MemPerc}})' "$CONTAINER")"
peak_bytes="$(docker exec "$CONTAINER" cat /sys/fs/cgroup/memory.peak 2>/dev/null || echo unavailable)"

echo "RESULT | clients=${CLIENTS} | duration=${DURATION}s | oom_killed=${oom_killed} | current_mem=${mem_usage} | cgroup_peak_bytes=${peak_bytes}"
[ "$oom_killed" = "false" ] || { echo "PostgreSQL container was OOM-killed under concurrent pressure" >&2; exit 1; }
