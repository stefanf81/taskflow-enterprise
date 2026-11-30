// Text-level guards for the workflow rules in docs/agents/ci.md (ported from
// stefanf81/taskflow-enterprise). Workflows use two-space indentation, so a job's own keys sit at
// four spaces.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const root = path.resolve(__dirname, '..');
const workflowDir = path.join(root, 'workflows');
const workflows = fs.readdirSync(workflowDir)
  .filter((name) => /\.ya?ml$/.test(name))
  .map((name) => path.join(workflowDir, name));
const actions = fs.readdirSync(path.join(root, 'actions'))
  .map((name) => path.join(root, 'actions', name, 'action.yml'))
  .filter((file) => fs.existsSync(file));

const indent = (line) => line.length - line.trimStart().length;
const rel = (file) => path.relative(path.resolve(root, '..'), file);
// Every RegExp metacharacter, backslash included: an image or marker is matched literally.
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The lines of the step mapping that contains line `i` (stops at the next step).
function stepBlock(lines, i) {
  const keyIndent = indent(lines[i]);
  let start = i;
  while (start > 0 && !lines[start].trimStart().startsWith('- ')) start -= 1;
  const block = [lines[start]];
  for (let j = start + 1; j < lines.length; j += 1) {
    if (lines[j].trim() !== '' && indent(lines[j]) < keyIndent) break;
    block.push(lines[j]);
  }
  return block;
}

test('setup-node never caches npm itself', () => {
  // The npm-ci action (cache-node-modules) or explicit actions/cache steps own
  // ~/.npm. Without `package-manager-cache: false` setup-node enables npm
  // caching from the root `packageManager` field, and a job that never runs
  // `npm ci` saves an empty ~/.npm that later exact hits never replace.
  const offenders = [];
  for (const file of [...workflows, ...actions]) {
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, i) => {
      if (!/^\s*(- )?uses: actions\/setup-node@/.test(line)) return;
      const block = stepBlock(lines, i);
      const disabled = block.some((l) => /^\s*package-manager-cache:\s*false\s*$/.test(l));
      const cached = block.some((l) => /^\s*cache(-dependency-path)?:/.test(l));
      if (!disabled || cached) offenders.push(`${rel(file)}:${i + 1}`);
    });
  }
  assert.deepEqual(offenders, [], 'set `package-manager-cache: false` and drop `cache:`');
});

test('job conditions use !cancelled(), never always()', () => {
  const offenders = [];
  for (const file of workflows) {
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, i) => {
      if (!/^ {4}if:/.test(line)) return;
      let condition = line.replace(/^ {4}if:\s*/, '');
      if (/^[|>][-+]?$/.test(condition)) {
        const body = [];
        for (let j = i + 1; j < lines.length && (lines[j].trim() === '' || indent(lines[j]) > 4); j += 1) {
          body.push(lines[j]);
        }
        condition = body.join('\n');
      }
      if (condition.includes('always()')) offenders.push(`${rel(file)}:${i + 1}`);
    });
  }
  assert.deepEqual(offenders, []);
});

test('the Trivy binary is pinned to a release and the checksum of its tarball', () => {
  // The release's own checksums file proves nothing about a replaced asset or a malicious
  // release, so install-trivy compares the tarball with a SHA-256 kept here in Git.
  const action = fs.readFileSync(path.join(root, 'actions', 'install-trivy', 'action.yml'), 'utf8');
  const pin = action.match(new RegExp(
    '# trivy-release: tracked by the dedicated regex manager in \\.github/renovate\\.json\\n'
    + '\\s+TRIVY_PINNED_VERSION: "(v\\d+\\.\\d+\\.\\d+)"\\n'
    + '\\s+TRIVY_LINUX_64BIT_SHA256: "[a-f0-9]{64}"\\n',
  ));
  assert.ok(pin, 'install-trivy must pin TRIVY_PINNED_VERSION and TRIVY_LINUX_64BIT_SHA256 below the marker');
  assert.match(action, /echo "\$\{sha256\}  \$\{work\}\/\$\{archive\}" \| sha256sum --check --strict/);
  assert.doesNotMatch(action, /checksums\.txt"/, 'do not fall back to the release checksums file');

  // The action refuses any other version at run time; fail here first, in the pull request.
  const versions = [];
  for (const file of workflows) {
    for (const match of fs.readFileSync(file, 'utf8').matchAll(/^\s*TRIVY_VERSION:\s*"?(v[\d.]+)"?\s*$/gm)) {
      versions.push(`${rel(file)}: ${match[1]}`);
      assert.equal(match[1], pin[1], `${rel(file)} must use the Trivy version install-trivy pins`);
    }
  }
  assert.ok(versions.length >= 1, `expected TRIVY_VERSION in security.yml: ${versions}`);
});

// The lines of one job: from its key to the next job key (or the end of the file).
function jobBlock(workflow, name) {
  const lines = workflow.split('\n');
  const start = lines.indexOf(`  ${name}:`);
  assert.notEqual(start, -1, `job not found: ${name}`);
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^ {2}[A-Za-z_][\w-]*:\s*$/.test(lines[i])) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end);
}

// The job IDs a job lists under `needs:`, in each form YAML allows here: a scalar
// (`needs: changes`), a one-line flow list (`needs: [a, b]`, on the key's line or the next) or a
// block list (one `- a` per line). Forms it cannot read fail the assertion instead of being
// misread: a flow list split over several lines, and YAML anchors or aliases (this guard reads
// lines, it does not resolve `*name`).
function jobNeeds(workflow, name) {
  const lines = jobBlock(workflow, name);
  const at = lines.findIndex((line) => /^ {4}needs:/.test(line));
  if (at === -1) return [];
  const strip = (text) => text.replace(/\s+#.*$/, '').trim();
  const unquote = (id) => id.trim().replace(/^(['"])(.*)\1$/, '$2');
  const noAnchor = (text) =>
    assert.doesNotMatch(text, /^[&*]/, `${name}: needs uses a YAML anchor or alias; write the job IDs out`);
  const flowList = (text) => {
    assert.match(text, /\]$/, `${name}: write a flow-style needs list on one line`);
    return text.slice(1, -1).split(',').map(unquote).filter(Boolean);
  };
  const value = strip(lines[at].replace(/^ {4}needs:/, ''));
  noAnchor(value);
  if (value.startsWith('[')) return flowList(value);
  if (value !== '') return [unquote(value)];
  const ids = [];
  for (const line of lines.slice(at + 1)) {
    if (line.trim() === '' || /^\s*#/.test(line)) continue;
    const item = /^( {4,})- (.+)$/.exec(line);
    if (item) {
      const id = strip(item[2]);
      noAnchor(id);
      ids.push(unquote(id));
      continue;
    }
    if (ids.length === 0 && /^ {5,}\[/.test(line)) return flowList(strip(line));
    break;
  }
  assert.ok(ids.length > 0, `${name}: empty needs list`);
  return ids;
}

// The IDs of the jobs under `jobs:` (not the `on:` triggers at the same indentation).
function jobIds(workflow) {
  const lines = workflow.split('\n');
  const start = lines.indexOf('jobs:');
  assert.notEqual(start, -1, 'no top-level jobs: key');
  const ids = [];
  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line)) break;
    const id = /^ {2}([A-Za-z_][\w-]*):\s*$/.exec(line);
    if (id) ids.push(id[1]);
  }
  return ids;
}

// Every job `name` waits for, directly or through other jobs.
function jobNeedsClosure(workflow, name, seen = new Set()) {
  for (const dep of jobNeeds(workflow, name)) {
    if (!seen.has(dep)) {
      seen.add(dep);
      jobNeedsClosure(workflow, dep, seen);
    }
  }
  return seen;
}

test('jobNeeds reads scalar, flow and block needs', () => {
  const workflow = [
    'jobs:',
    '  scalar:',
    '    needs: changes # comment',
    '  flow:',
    "    needs: [changes, 'javascript', android]",
    '  block:',
    '    needs:',
    '      - changes',
    '',
    '      # a comment',
    '      - android-e2e # comment',
    '    runs-on: ubuntu-26.04',
    '  sameindent:',
    '    needs:',
    '    - ios',
    '    if: ${{ !cancelled() }}',
    '  none:',
    '    runs-on: ubuntu-26.04',
  ].join('\n');
  assert.deepEqual(jobNeeds(workflow, 'scalar'), ['changes']);
  assert.deepEqual(jobNeeds(workflow, 'flow'), ['changes', 'javascript', 'android']);
  assert.deepEqual(jobNeeds(workflow, 'block'), ['changes', 'android-e2e']);
  assert.deepEqual(jobNeeds(workflow, 'sameindent'), ['ios']);
  assert.deepEqual(jobNeeds(workflow, 'none'), []);
  assert.throws(() => jobNeeds('  split:\n    needs: [a,\n      b]\n', 'split'), /one line/);
  assert.deepEqual(jobNeeds('  nextline:\n    needs:\n      [changes, ios]\n', 'nextline'), ['changes', 'ios']);
  for (const needs of ['*shared', '&shared [a, b]', '\n      - *shared']) {
    assert.throws(() => jobNeeds(`  aliased:\n    needs: ${needs}\n`, 'aliased'), /anchor or alias/);
  }
  assert.deepEqual(jobIds('on:\n  push:\njobs:\n  a:\n    runs-on: x\n  b-c:\n    runs-on: x\n'), ['a', 'b-c']);
});

test('a Trivy step that writes SARIF sets no severity filter it would drop', () => {
  // trivy-action (v0.36.0 entrypoint.sh) unsets TRIVY_SEVERITY for `format: sarif` unless
  // `limit-severities-for-sarif` is exactly `true`, so a `severity:` input without it only claims a
  // narrower gate. An image gate (exit-code 1) gates on HIGH/CRITICAL (docs/agents/ci.md) and
  // must set both.
  const sarifSteps = [];
  const gates = [];
  for (const file of workflows) {
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, i) => {
      if (!/^\s*(- )?uses: aquasecurity\/trivy-action@/.test(line)) return;
      const block = stepBlock(lines, i);
      const has = (regex) => block.some((l) => regex.test(l));
      if (!has(/^\s*format:\s*sarif\s*$/)) return;
      const where = `${rel(file)}:${i + 1}`;
      sarifSteps.push(where);
      if (has(/^\s*exit-code:\s*1\s*$/)) {
        gates.push(where);
        assert.ok(has(/^\s*severity:\s*HIGH,CRITICAL\s*$/), `${where}: the image gate filters on HIGH,CRITICAL`);
        assert.ok(has(/^\s*limit-severities-for-sarif:\s*true\s*$/), `${where}: set limit-severities-for-sarif: true`);
      }
      if (has(/^\s*limit-severities-for-sarif:\s*true\s*$/)) return;
      assert.ok(!has(/^\s*severity:/), `${where}: severity does not apply to SARIF output; remove it or set limit-severities-for-sarif: true`);
    });
  }
  // The report-only lockfile scan; this repository has no image to gate.
  assert.ok(sarifSteps.length >= 1, `expected the Trivy SARIF step: ${sarifSteps}`);
  assert.equal(gates.length, 0, `unexpected Trivy gate: ${gates}`);
});

test('every remote action is pinned to a full commit SHA with its version comment', () => {
  // zizmor's unpinned-uses audit (workflow-lint.yml) is the authority; this fails first, offline.
  const offenders = [];
  for (const file of [...workflows, ...actions]) {
    fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      const match = line.match(/^\s*(?:- )?uses:\s*(\S+)(.*)$/);
      if (!match || match[1].startsWith('./')) return;
      if (!/@[0-9a-f]{40}$/.test(match[1]) || !/^\s+# v\d+(\.\d+){0,2}\s*$/.test(match[2])) {
        offenders.push(`${rel(file)}:${i + 1}: ${line.trim()}`);
      }
    });
  }
  assert.deepEqual(offenders, [], 'pin as `owner/repo@<40-hex sha> # vX.Y.Z`');
});

test('the linter images are pinned to a tag and index digest', () => {
  const workflow = fs.readFileSync(path.join(workflowDir, 'workflow-lint.yml'), 'utf8');
  for (const [marker, variable] of [['actionlint-image', 'ACTIONLINT_IMAGE'], ['zizmor-image', 'ZIZMOR_IMAGE'], ['renovate-image', 'RENOVATEBOT_VERSION']]) {
    assert.match(workflow, new RegExp(
      `# ${marker}: tracked by the dedicated regex manager in \\.github/renovate\\.json\\n`
      + `\\s+${variable}: "[^@"\\s]+@sha256:[a-f0-9]{64}"`,
    ), `pin ${variable} as "<tag>@sha256:<digest>" below the # ${marker}: marker`);
  }
  const renovate = fs.readFileSync(path.join(workflowDir, 'renovate.yml'), 'utf8');
  const version = (text) => text.match(/RENOVATEBOT_VERSION: "([^"]+)"/)[1];
  assert.equal(version(workflow), version(renovate), 'workflow-lint.yml and renovate.yml use one Renovate image');
});

test('the E2E backend is the signed upstream image pinned by digest in upstream.json', () => {
  // The backend is upstream's (the source of truth): this repository never builds it, and only
  // runs a digest whose signature comes from upstream's publish workflow on main.
  const config = JSON.parse(fs.readFileSync(path.join(root, '..', 'upstream.json'), 'utf8'));
  assert.match(config.ref, /^[0-9a-f]{40}$/, 'upstream.json ref is a full commit SHA');
  const image = config.backendImage;
  assert.match(image.image, /^ghcr\.io\/[a-z0-9._/-]+$/);
  assert.match(image.digest, /^sha256:[0-9a-f]{64}$/);
  assert.match(image.revision, /^[0-9a-f]{40}$/);
  assert.equal(
    image.certificateIdentity,
    `https://github.com/${config.repository}/.github/workflows/pushdockerimage.yml@refs/heads/main`,
  );
  assert.equal(image.certificateOidcIssuer, 'https://token.actions.githubusercontent.com');

  const workflow = fs.readFileSync(path.join(workflowDir, 'react-native-ci.yml'), 'utf8');
  assert.doesNotMatch(workflow, /build-backend-jar|bootJar/, 'never build the backend here');
  const job = jobBlock(workflow, 'e2e-backend').join('\n');
  const verify = job.indexOf('cosign verify "$IMAGE_REF" --certificate-identity "$IDENTITY"');
  const create = job.indexOf('docker create --platform linux/amd64 "$IMAGE_REF"');
  assert.ok(verify > 0 && create > verify, 'verify the signature before using the image');
  assert.match(job, /jq -r \.backendImage\.digest upstream\.json/);
  assert.match(job, /packages: read/);
  assert.doesNotMatch(job, /packages: write|id-token: write/);
  for (const e2e of ['android-e2e', 'ios-e2e']) {
    const lines = jobBlock(workflow, e2e).join('\n');
    assert.match(lines, /needs: e2e-backend\n/);
    assert.match(lines, /jar-path: e2e-backend\/application\.jar/);
  }
});

test('vendored upstream paths are never edited by a workflow', () => {
  // `npm run upstream:sync` in a pull request is the only way they change.
  const offenders = [];
  for (const file of workflows) {
    fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      if (/\bgit add\b.*\b(shared|api)\//.test(line)) offenders.push(`${rel(file)}:${i + 1}`);
    });
  }
  assert.deepEqual(offenders, []);
});

test('Detox results stay out of the required gates', () => {
  // Contexts attach to the commit: if a required gate waited for an E2E job, directly or through
  // another job, a manual E2E run on a pull request's branch could block that PR. E2E has its
  // own, non-required context, "Mobile E2E" (e2e-gate). The E2E jobs are read from the workflow,
  // so a new one is covered too: every job on the shared E2E condition (`&e2e-run-condition` or
  // its alias) and every job whose ID says e2e or detox, e2e-gate included.
  const workflow = fs.readFileSync(path.join(workflowDir, 'react-native-ci.yml'), 'utf8');
  const onE2eCondition = (job) =>
    jobBlock(workflow, job).some((line) => /^ {4}if: [&*]e2e-run-condition\b/.test(line));
  const e2e = jobIds(workflow).filter((job) => onE2eCondition(job) || /e2e|detox/i.test(job));
  for (const job of ['e2e-backend', 'android-e2e', 'ios-e2e', 'e2e-gate']) {
    assert.ok(e2e.includes(job), `expected ${job} among the E2E jobs (${e2e.join(', ')})`);
  }
  for (const gate of ['android-gate', 'ios-gate']) {
    const reached = [...jobNeedsClosure(workflow, gate)].filter((job) => e2e.includes(job));
    assert.deepEqual(reached, [], `${gate} must not wait for the E2E jobs`);
  }
  const e2eGate = jobBlock(workflow, 'e2e-gate').join('\n');
  assert.match(e2eGate, /name: Mobile E2E/);
  const asserted = jobNeeds(workflow, 'e2e-gate');
  for (const job of e2e.filter((id) => id !== 'e2e-gate')) {
    assert.ok(asserted.includes(job), `e2e-gate needs ${job}`);
  }
  assert.match(e2eGate, /if: \$\{\{ !cancelled\(\) \}\}/);
});
