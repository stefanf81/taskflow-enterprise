#!/bin/sh
# Starts redis-server with its password loaded from a mounted secret file instead of
# passing --requirepass on the container command line (which exposes the plaintext password
# in `docker inspect` and `/proc/<pid>/cmdline`).
set -eu

password_file="${REDIS_PASSWORD_FILE:-/run/secrets/redis_password}"
if [ ! -r "$password_file" ]; then
  echo "Redis password file is not readable: $password_file" >&2
  exit 1
fi

password="$(tr -d '\r\n' < "$password_file")"
if [ -z "$password" ]; then
  echo "Redis password file is empty: $password_file" >&2
  exit 1
fi

# Escape backslashes and double quotes for Redis's double-quoted config string syntax.
escaped="$(printf '%s' "$password" | sed 's/\\/\\\\/g; s/"/\\"/g')"

auth_conf="/tmp/redis-auth.conf"
umask 077
printf 'requirepass "%s"\n' "$escaped" > "$auth_conf"

exec redis-server "$@" --include "$auth_conf"
