// start-docker.sh and the benchmark scripts, run against stubbed tools.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const root = path.resolve(__dirname, '..');
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const STUB = String.raw`#!/usr/bin/env bash
name="$(basename "$0")"
echo "$name $*" >> "$FIXTURE/calls"
case "$name $*" in
  'docker compose ps --all --quiet') [ -z "$EXISTING" ] || echo "$EXISTING" ;;
  'docker run --rm -i hadolint/hadolint'*) [ "$FAIL_LINT" = 0 ] || exit 1 ;;
  # Where each benchmark is interrupted, once its containers exist.
  'docker inspect taskflow-backend'* | 'docker exec cds-bench-db'*)
    echo ready > "$FIXTURE/ready"; sleep 1; echo healthy ;;
esac
exit 0
`;

function fixture(t, settings = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shell-scripts-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const name of ['bin', 'scripts', 'frontend', 'tmp']) fs.mkdirSync(path.join(dir, name));
  for (const file of ['scripts/start-docker.sh', 'scripts/sync-compose-secrets.sh', 'docker-compose.yml', 'Dockerfile', 'frontend/Dockerfile',
    'scripts/benchmark-cds-startup.sh', 'scripts/benchmark-glibc-tuning.sh']) {
    fs.copyFileSync(path.join(root, file), path.join(dir, file));
  }
  fs.writeFileSync(path.join(dir, '.env'), [
    'POSTGRES_DB=taskflow',
    'POSTGRES_USER=postgres',
    'POSTGRES_PASSWORD=pg-super-secret',
    'POSTGRES_MIGRATOR_USER=taskflow_migrator',
    'POSTGRES_MIGRATOR_PASSWORD=pg-migrator-secret',
    'POSTGRES_APP_USER=taskflow_app',
    'POSTGRES_APP_PASSWORD=pg-app-secret',
    'REDIS_PASSWORD=redis-secret',
    'SPRING_SECURITY_PASSWORD=admin-secret-value',
    'APP_RSA_PRIVATE_KEY=priv-b64',
    'APP_RSA_PUBLIC_KEY=pub-b64',
  ].join('\n') + '\n');
  fs.writeFileSync(path.join(dir, 'package-lock.json'), '{}');
  fs.mkdirSync(path.join(dir, 'node_modules'));
  for (const name of ['bin/docker', 'bin/npm', 'bin/hey', 'bin/jq', 'bin/openssl', 'gradlew']) {
    fs.writeFileSync(path.join(dir, name), STUB, { mode: 0o755 });
  }
  const start = (script) => {
    const child = spawn('bash', [path.join(dir, script)], {
      cwd: dir,
      env: {
        ...process.env, PATH: `${dir}/bin:${process.env.PATH}`, FIXTURE: dir, TMPDIR: `${dir}/tmp`,
        EXISTING: '', FAIL_LINT: '0', IMAGE: 'image', IMAGES: 'image', LABEL: 'label', ...settings,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => { output += data; });
    return { child, done: once(child, 'close').then(([code]) => ({ code, output })) };
  };
  return { dir, start, calls: () => fs.readFileSync(path.join(dir, 'calls'), 'utf8') };
}

test('start-docker.sh lints with a pinned image and reports the outcome', async (t) => {
  const passed = fixture(t);
  const ok = await passed.start('scripts/start-docker.sh').done;
  assert.equal(ok.code, 0, ok.output);
  assert.match(ok.output, /Dockerfile lint passed/);
  const lints = passed.calls().match(/^docker run .*hadolint.*$/gm);
  assert.equal(lints.length, 2);
  for (const lint of lints) assert.match(lint, /hadolint\/hadolint:v[\d.]+@sha256:[a-f0-9]{64} /);

  const failed = fixture(t, { FAIL_LINT: '1' });
  const bad = await failed.start('scripts/start-docker.sh').done;
  assert.equal(bad.code, 0, bad.output);
  assert.match(bad.output, /Hadolint reported issues or could not run for Dockerfile and frontend\/Dockerfile/);
  assert.doesNotMatch(bad.output, /lint passed/);
  assert.match(failed.calls(), /^docker compose up -d$/m);
});

test('the glibc benchmark refuses to take over an existing stack', async (t) => {
  const f = fixture(t, { EXISTING: 'abc123' });
  const result = await f.start('scripts/benchmark-glibc-tuning.sh').done;
  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /Existing Compose containers found/);
  assert.doesNotMatch(f.calls(), /\b(down|up)\b/);
});

for (const [script, cleanup] of [
  ['scripts/benchmark-glibc-tuning.sh', /^docker compose .* down /gm],
  ['scripts/benchmark-cds-startup.sh', /^docker rm -f cds-bench-app cds-bench-db cds-bench-redis$/gm],
]) {
  for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
    test(`${script} cleans up once and stops on ${signal}`, async (t) => {
      const f = fixture(t);
      const { child, done } = f.start(script);
      t.after(() => { if (child.exitCode === null) child.kill('SIGKILL'); });
      for (let attempt = 0; !fs.existsSync(path.join(f.dir, 'ready')); attempt++) {
        assert.ok(attempt < 1000, 'the benchmark did not start');
        await delay(10);
      }
      child.kill(signal);
      const result = await done;
      assert.equal(result.code, code, result.output);
      const calls = f.calls();
      assert.equal(calls.match(cleanup)?.length, 1, calls);
      // Nothing starts after the cleanup.
      assert.doesNotMatch(calls.slice(calls.search(cleanup)), /^(hey|docker (run|exec|compose .* up)) /m);
    });
  }
}

test('sync-compose-secrets.sh fails fast on missing secrets and writes 0700 dir + 0444 files', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-secrets-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const runSync = (envContent, extraEnv = {}) => {
    const envFile = path.join(dir, '.env');
    const secretsDir = path.join(dir, '.secrets');
    fs.writeFileSync(envFile, envContent);
    const child = spawn('bash', [path.join(root, 'scripts/sync-compose-secrets.sh')], {
      env: {
        PATH: process.env.PATH,
        TASKFLOW_ENV_FILE: envFile,
        TASKFLOW_SECRETS_DIR: secretsDir,
        ...extraEnv,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => { output += d; });
    return once(child, 'close').then(([code]) => ({ code, output, secretsDir }));
  };

  const missing = await runSync('POSTGRES_PASSWORD=only-one\n');
  assert.equal(missing.code, 1);
  assert.match(missing.output, /REDIS_PASSWORD/);
  assert.match(missing.output, /POSTGRES_MIGRATOR_PASSWORD/);
  assert.match(missing.output, /POSTGRES_APP_PASSWORD/);

  // Simulate a prior bare `docker compose up` having auto-created an empty directory at a secret path.
  fs.mkdirSync(path.join(dir, '.secrets', 'redis_password'), { recursive: true });

  const ok = await runSync([
    'POSTGRES_PASSWORD="pg\\"super\\\\pw"',
    "POSTGRES_MIGRATOR_PASSWORD='pg-mig'",
    'POSTGRES_APP_PASSWORD=pg-app # trailing inline comment',
    'REDIS_PASSWORD=redis-from-file',
    'SPRING_SECURITY_PASSWORD=admin-pw',
    'APP_RSA_PRIVATE_KEY=priv-key',
    'APP_RSA_PUBLIC_KEY=pub-key',
  ].join('\n') + '\n', { REDIS_PASSWORD: 'redis-from-env' });
  assert.equal(ok.code, 0, ok.output);
  assert.equal(fs.statSync(ok.secretsDir).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(ok.secretsDir, 'redis_password')).mode & 0o777, 0o444);
  assert.equal(fs.readFileSync(path.join(ok.secretsDir, 'postgres_password'), 'utf8'), 'pg"super\\pw');
  assert.equal(fs.readFileSync(path.join(ok.secretsDir, 'postgres_migrator_password'), 'utf8'), 'pg-mig');
  assert.equal(fs.readFileSync(path.join(ok.secretsDir, 'postgres_app_password'), 'utf8'), 'pg-app');
  assert.equal(fs.readFileSync(path.join(ok.secretsDir, 'redis_password'), 'utf8'), 'redis-from-env');
  assert.equal(fs.readFileSync(path.join(ok.secretsDir, 'app_metrics_scrape_token'), 'utf8'), '');
  assert.equal(fs.readFileSync(path.join(ok.secretsDir, 'app_notification_smtp_password'), 'utf8'), '');
});

test('docker/redis/entrypoint.sh loads password from secret file and keeps it out of argv', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redis-entry-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const binDir = path.join(dir, 'bin');
  fs.mkdirSync(binDir);
  const argsFile = path.join(dir, 'args');
  const confCopy = path.join(dir, 'auth.conf');
  const confMode = path.join(dir, 'auth.mode');
  fs.writeFileSync(path.join(binDir, 'redis-server'), [
    '#!/bin/sh',
    `printf '%s\\n' "$@" > "${argsFile}"`,
    `cp /tmp/redis-auth.conf "${confCopy}"`,
    `stat -f '%Lp' /tmp/redis-auth.conf 2>/dev/null || stat -c '%a' /tmp/redis-auth.conf > "${confMode}"`,
    `if [ ! -s "${confMode}" ]; then stat -f '%Lp' /tmp/redis-auth.conf > "${confMode}"; fi`,
  ].join('\n') + '\n', { mode: 0o755 });

  const secretFile = path.join(dir, 'redis_password');
  fs.writeFileSync(secretFile, 's3cr"et\\val\n');
  const child = spawn('sh', [path.join(root, 'docker/redis/entrypoint.sh'), '--appendonly', 'yes'], {
    env: { PATH: `${binDir}:${process.env.PATH}`, REDIS_PASSWORD_FILE: secretFile },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => { output += d; });
  const [code] = await once(child, 'close');
  assert.equal(code, 0, output);
  const args = fs.readFileSync(argsFile, 'utf8');
  assert.match(args, /--appendonly\nyes\n--include\n\/tmp\/redis-auth\.conf/);
  assert.doesNotMatch(args, /s3cr/);
  assert.equal(fs.readFileSync(confCopy, 'utf8'), 'requirepass "s3cr\\"et\\\\val"\n');
  assert.equal(fs.readFileSync(confMode, 'utf8').trim(), '600');
});

test('docker/postgres/init-roles.sh provisions non-superuser roles via stdin without secrets in argv', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-init-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const binDir = path.join(dir, 'bin');
  fs.mkdirSync(binDir);
  const argvFile = path.join(dir, 'psql.argv');
  const sqlFile = path.join(dir, 'psql.sql');
  fs.writeFileSync(path.join(binDir, 'psql'), [
    '#!/bin/sh',
    `printf '%s\\n' "$@" > "${argvFile}"`,
    `cat > "${sqlFile}"`,
  ].join('\n') + '\n', { mode: 0o755 });

  const migPw = path.join(dir, 'mig_pw');
  const appPw = path.join(dir, 'app_pw');
  fs.writeFileSync(migPw, "mig'secret\n");
  fs.writeFileSync(appPw, "app'secret\n");

  const runInit = (extraEnv = {}) => {
    const child = spawn('bash', [path.join(root, 'docker/postgres/init-roles.sh')], {
      env: {
        PATH: `${binDir}:${process.env.PATH}`,
        POSTGRES_DB: 'taskflow',
        POSTGRES_USER: 'postgres',
        POSTGRES_MIGRATOR_USER: 'taskflow_migrator',
        POSTGRES_MIGRATOR_PASSWORD_FILE: migPw,
        POSTGRES_APP_USER: 'taskflow_app',
        POSTGRES_APP_PASSWORD_FILE: appPw,
        ...extraEnv,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => { output += d; });
    return once(child, 'close').then(([code]) => ({ code, output }));
  };

  const dup = await runInit({ POSTGRES_APP_USER: 'postgres' });
  assert.equal(dup.code, 1);
  assert.match(dup.output, /three distinct roles/);

  const ok = await runInit();
  assert.equal(ok.code, 0, ok.output);
  const argv = fs.readFileSync(argvFile, 'utf8');
  assert.doesNotMatch(argv, /mig'secret|app'secret/);
  assert.match(argv, /migrator_pw_file=/);
  assert.match(argv, /app_pw_file=/);
  const sql = fs.readFileSync(sqlFile, 'utf8');
  assert.doesNotMatch(sql, /mig'secret|app'secret/);
  assert.match(sql, /pg_read_file\(/);
  assert.match(sql, /NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION/);
  assert.match(sql, /CREATE EXTENSION IF NOT EXISTS btree_gist/);
  assert.match(sql, /CREATE EXTENSION IF NOT EXISTS pg_trgm/);
  assert.match(sql, /CREATE EXTENSION IF NOT EXISTS pg_stat_statements/);
  assert.match(sql, /GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO "taskflow_app"/);
});
