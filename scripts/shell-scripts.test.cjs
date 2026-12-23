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
  for (const file of ['scripts/start-docker.sh', 'docker-compose.yml', 'Dockerfile', 'frontend/Dockerfile',
    'scripts/benchmark-cds-startup.sh', 'scripts/benchmark-glibc-tuning.sh']) {
    fs.copyFileSync(path.join(root, file), path.join(dir, file));
  }
  fs.writeFileSync(path.join(dir, '.env'), '');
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
