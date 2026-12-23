const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const GENERATED = 'shared/schemas/src/generated/api-types.ts';

// The script resolves its output next to itself, so a copy never touches the committed files.
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-api-types-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'scripts'));
  fs.copyFileSync(path.join(__dirname, 'sync-api-types.js'), path.join(dir, 'scripts/sync-api-types.js'));
  const run = (schemas, args) => {
    fs.writeFileSync(path.join(dir, 'openapi.json'), JSON.stringify({ paths: {}, components: { schemas } }));
    return spawnSync(process.execPath, ['scripts/sync-api-types.js', ...args], { cwd: dir, encoding: 'utf8' });
  };
  return { dir, run, generated: path.join(dir, GENERATED) };
}

const string = { type: 'string' };
const login = (properties, required) => ({
  LoginResponse: { type: 'object', properties, required },
});

test('--check never writes, wherever it stands', (t) => {
  const { dir, run, generated } = fixture(t);
  fs.mkdirSync(path.dirname(generated), { recursive: true });
  for (const args of [['--check', 'openapi.json'], ['openapi.json', '--check']]) {
    fs.writeFileSync(generated, 'stale\n');
    const result = run({ Name: { type: 'object', properties: { a: string } } }, args);
    assert.equal(result.status, 1, `${args}: ${result.stdout}${result.stderr}`);
    assert.match(result.stderr, /are stale/);
    assert.equal(fs.readFileSync(generated, 'utf8'), 'stale\n', `${args} overwrote the generated file`);
  }
  assert.ok(fs.existsSync(dir));
});

test('an unknown flag or a second file is refused instead of generating', (t) => {
  const { run, generated } = fixture(t);
  for (const args of [['openapi.json', '--chekc'], ['openapi.json', 'other.json']]) {
    assert.equal(run({}, args).status, 2, String(args));
    assert.equal(fs.existsSync(generated), false);
  }
});

test('a type override must match the schema in both directions', (t) => {
  const { run } = fixture(t);
  const all = { emailVerified: { type: 'boolean' }, role: string, username: string };
  const names = Object.keys(all);
  const { username, ...withoutUsername } = all;
  for (const [schemas, problem] of [
    [login(all, names), null],
    [login({ ...all, extra: string }, [...names, 'extra']), /LoginResponse does not match .*: add extra\./],
    [login(withoutUsername, ['emailVerified', 'role']), /LoginResponse does not match .*: remove username\./],
    [login(all, ['emailVerified', 'role']), /LoginResponse does not match .*: make username optional\./],
  ]) {
    const result = run(schemas, ['openapi.json']);
    assert.equal(result.status, problem ? 1 : 0, result.stderr);
    if (problem) assert.match(result.stderr, problem);
  }
});

test('an array of an enum keeps the whole union as its item type', (t) => {
  const { run, generated } = fixture(t);
  const roles = { type: 'array', items: { type: 'string', enum: ['A', 'B'] } };
  assert.equal(run({ Roles: { type: 'object', properties: { roles } } }, ['openapi.json']).status, 0);
  assert.match(fs.readFileSync(generated, 'utf8'), /roles\?: \("A" \| "B"\)\[\];/);
});
