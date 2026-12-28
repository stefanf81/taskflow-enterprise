#!/usr/bin/env bash
# Initializes least-privilege PostgreSQL roles and pre-installs required extensions while running
# as the database superuser during container initialization (/docker-entrypoint-initdb.d/).
#
# Role separation:
#   - POSTGRES_USER (superuser): administration and one-time initialization only.
#   - POSTGRES_MIGRATOR_USER (non-superuser): owns the database and public schema for Flyway DDL.
#   - POSTGRES_APP_USER (non-superuser): runtime application account with DML-only privileges.
#
# Passwords are read directly inside PostgreSQL via pg_read_file() so they never appear in
# argv, SQL heredoc text, or error logs, and cannot interact with SQL quoting/dollar-quoting.
#
# Idempotent: safe to re-run manually against an existing database to create/rotate roles and
# re-apply grants (note: existing tables created by `postgres` still require ownership transfer
# or a fresh volume in local dev).
set -euo pipefail

require_identifier() {
  local name="$1" value="$2"
  if [[ ! "$value" =~ ^[a-zA-Z_][a-zA-Z0-9_]*$ ]]; then
    echo "Invalid PostgreSQL identifier for ${name}: '${value}'" >&2
    exit 1
  fi
}

verify_secret_file() {
  local var_name="$1" file_path="$2"
  if [[ -z "$file_path" || ! -r "$file_path" || ! -f "$file_path" ]]; then
    echo "Required secret file ${var_name} is not readable: '${file_path}'" >&2
    exit 1
  fi
  if [[ -z "$(tr -d '\r\n' < "$file_path")" ]]; then
    echo "Required secret file ${var_name} is empty: '${file_path}'" >&2
    exit 1
  fi
}

: "${POSTGRES_DB:?POSTGRES_DB must be set}"
: "${POSTGRES_USER:?POSTGRES_USER must be set}"

MIGRATOR_USER="${POSTGRES_MIGRATOR_USER:-taskflow_migrator}"
APP_USER="${POSTGRES_APP_USER:-taskflow_app}"

require_identifier "POSTGRES_DB" "$POSTGRES_DB"
require_identifier "POSTGRES_USER" "$POSTGRES_USER"
require_identifier "POSTGRES_MIGRATOR_USER" "$MIGRATOR_USER"
require_identifier "POSTGRES_APP_USER" "$APP_USER"

if [[ "$MIGRATOR_USER" == "$POSTGRES_USER" || "$APP_USER" == "$POSTGRES_USER" || "$MIGRATOR_USER" == "$APP_USER" ]]; then
  echo "POSTGRES_USER, POSTGRES_MIGRATOR_USER, and POSTGRES_APP_USER must be three distinct roles." >&2
  exit 1
fi

MIGRATOR_PASSWORD_FILE="${POSTGRES_MIGRATOR_PASSWORD_FILE:-/run/secrets/postgres_migrator_password}"
APP_PASSWORD_FILE="${POSTGRES_APP_PASSWORD_FILE:-/run/secrets/postgres_app_password}"

verify_secret_file "POSTGRES_MIGRATOR_PASSWORD_FILE" "$MIGRATOR_PASSWORD_FILE"
verify_secret_file "POSTGRES_APP_PASSWORD_FILE" "$APP_PASSWORD_FILE"

# Pass only the non-secret file paths via psql -v; PostgreSQL reads the secret bytes directly
# with pg_read_file() so passwords never enter argv, SQL source text, or error messages.
psql --variable=ON_ERROR_STOP=1 \
  --variable="migrator_pw_file=${MIGRATOR_PASSWORD_FILE}" \
  --variable="app_pw_file=${APP_PASSWORD_FILE}" \
  --username "$POSTGRES_USER" \
  --dbname "$POSTGRES_DB" <<SQL
SELECT set_config('taskflow.migrator_pw_file', :'migrator_pw_file', false),
       set_config('taskflow.app_pw_file', :'app_pw_file', false);

DO \$roles\$
DECLARE
  migrator_pw text := rtrim(pg_read_file(current_setting('taskflow.migrator_pw_file')), E'\r\n');
  app_pw text := rtrim(pg_read_file(current_setting('taskflow.app_pw_file')), E'\r\n');
BEGIN
  IF migrator_pw = '' OR app_pw = '' THEN
    RAISE EXCEPTION 'Role password secret files must not be empty';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${MIGRATOR_USER}') THEN
    EXECUTE format(
      'CREATE ROLE %I WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L',
      '${MIGRATOR_USER}',
      migrator_pw
    );
  ELSE
    EXECUTE format(
      'ALTER ROLE %I WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L',
      '${MIGRATOR_USER}',
      migrator_pw
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${APP_USER}') THEN
    EXECUTE format(
      'CREATE ROLE %I WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L',
      '${APP_USER}',
      app_pw
    );
  ELSE
    EXECUTE format(
      'ALTER ROLE %I WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L',
      '${APP_USER}',
      app_pw
    );
  END IF;
END
\$roles\$;

-- Pre-install extensions as superuser so Flyway V35 (btree_gist), V36 (pg_trgm)
-- and V37 (pg_stat_statements) succeed without superuser privileges.
CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA public;
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;
CREATE EXTENSION IF NOT EXISTS pg_stat_statements WITH SCHEMA public;

-- Lock down default PUBLIC access and hand schema/database ownership to the migrator role.
REVOKE ALL ON DATABASE "${POSTGRES_DB}" FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;

ALTER DATABASE "${POSTGRES_DB}" OWNER TO "${MIGRATOR_USER}";
ALTER SCHEMA public OWNER TO "${MIGRATOR_USER}";

-- Least-privilege runtime access (DML + sequence usage only; no DDL, no superuser).
GRANT CONNECT ON DATABASE "${POSTGRES_DB}" TO "${APP_USER}";
GRANT USAGE ON SCHEMA public TO "${APP_USER}";

ALTER DEFAULT PRIVILEGES FOR ROLE "${MIGRATOR_USER}" IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO "${APP_USER}";
ALTER DEFAULT PRIVILEGES FOR ROLE "${MIGRATOR_USER}" IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO "${APP_USER}";

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO "${APP_USER}";
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO "${APP_USER}";
SQL
