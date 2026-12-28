#!/usr/bin/env bash
# Materializes Compose secret files under .secrets/ (gitignored) from .env and/or the
# caller's environment so Docker Compose mounts them read-only under /run/secrets/ instead
# of passing secrets through env_file, container environment variables, or command lines.
#
# Permissions:
#   - .secrets/ directory: mode 0700 (created under umask 077, blocked from other local host users)
#   - individual secret files: mode 0444 (readable by non-root container UIDs 70/999/10001
#     when bind-mounted directly into /run/secrets/<target>, which bypasses parent traversal)
#
# Written for Bash 3.2+ compatibility (macOS default /bin/bash as well as Linux).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${TASKFLOW_ENV_FILE:-$ROOT/.env}"
SECRETS_DIR="${TASKFLOW_SECRETS_DIR:-$ROOT/.secrets}"

lookup_dotenv() {
  local target_key="$1"
  [ -f "$ENV_FILE" ] || return 0
  local found=""
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line%$'\r'}"
    local trimmed="${line#"${line%%[![:space:]]*}"}"
    [ -z "$trimmed" ] && continue
    case "$trimmed" in
      \#*) continue ;;
    esac
    if [[ "$trimmed" == export\ * ]]; then
      trimmed="${trimmed#export }"
      trimmed="${trimmed#"${trimmed%%[![:space:]]*}"}"
    fi
    case "$trimmed" in
      "${target_key}="*)
        local val="${trimmed#*=}"
        if [[ "$val" == \"*\" && ${#val} -ge 2 ]]; then
          val="${val:1:${#val}-2}"
          # Unescape \" and \\ inside double-quoted values.
          val="${val//\\\"/\"}"
          val="${val//\\\\/\\}"
        elif [[ "$val" == \'*\' && ${#val} -ge 2 ]]; then
          val="${val:1:${#val}-2}"
        else
          # Strip unquoted inline comments (whitespace followed by #) and trailing whitespace.
          val="${val%%[[:space:]]#*}"
          val="${val%"${val##*[![:space:]]}"}"
        fi
        found="$val"
        ;;
    esac
  done < "$ENV_FILE"
  printf '%s' "$found"
}

# Resolve a variable with Compose precedence: process environment wins over .env.
resolve_var() {
  local key="$1"
  if [ "${!key+x}" = "x" ]; then
    printf '%s' "${!key}"
  else
    lookup_dotenv "$key"
  fi
}

REQUIRED_SPECS=(
  "POSTGRES_PASSWORD:postgres_password"
  "POSTGRES_MIGRATOR_PASSWORD:postgres_migrator_password"
  "POSTGRES_APP_PASSWORD:postgres_app_password"
  "REDIS_PASSWORD:redis_password"
  "SPRING_SECURITY_PASSWORD:spring_security_password"
  "APP_RSA_PRIVATE_KEY:app_rsa_private_key"
  "APP_RSA_PUBLIC_KEY:app_rsa_public_key"
)

OPTIONAL_SPECS=(
  "APP_METRICS_SCRAPE_TOKEN:app_metrics_scrape_token"
  "APP_NOTIFICATION_SMTP_PASSWORD:app_notification_smtp_password"
)

missing=()
for spec in "${REQUIRED_SPECS[@]}"; do
  var_name="${spec%%:*}"
  val="$(resolve_var "$var_name")"
  if [ -z "$val" ]; then
    missing+=("$var_name")
  fi
done

if [ "${#missing[@]}" -gt 0 ]; then
  printf 'Missing or empty required secret(s) in %s or environment: %s\n' \
    "$ENV_FILE" "${missing[*]}" >&2
  exit 1
fi

umask 077
mkdir -p "$SECRETS_DIR"
chmod 0700 "$SECRETS_DIR"

write_secret() {
  local filename="$1" value="$2"
  local target="$SECRETS_DIR/$filename"
  # Recover if a prior bare `docker compose up` auto-created an empty directory at the bind path.
  if [ -d "$target" ]; then
    if ! rmdir "$target" 2>/dev/null; then
      printf 'Refusing to overwrite non-empty directory at secret path: %s\n' "$target" >&2
      exit 1
    fi
  fi
  local tmp
  tmp="$(mktemp "$SECRETS_DIR/.${filename}.XXXXXX")"
  printf '%s' "$value" > "$tmp"
  chmod 0444 "$tmp"
  mv -f "$tmp" "$target"
}

for spec in "${REQUIRED_SPECS[@]}"; do
  var_name="${spec%%:*}"
  filename="${spec#*:}"
  write_secret "$filename" "$(resolve_var "$var_name")"
done

for spec in "${OPTIONAL_SPECS[@]}"; do
  var_name="${spec%%:*}"
  filename="${spec#*:}"
  write_secret "$filename" "$(resolve_var "$var_name")"
done
