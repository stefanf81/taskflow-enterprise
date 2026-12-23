// Text-level guards for the workflow rules in docs/agents/ci.md. Workflows use
// two-space indentation, so a job's own keys sit at four spaces.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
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

test('step conditions use always() only for teardown', () => {
  // always() keeps a step running after the run was cancelled (a superseded push), which holds
  // the cancellation up. Uploads, SARIF and cache steps that must also run after a failure use
  // !cancelled(); always() is for steps that stop what the job started (docs/agents/ci.md).
  const offenders = [];
  for (const file of [...workflows, ...actions]) {
    const isWorkflow = workflows.includes(file);
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, i) => {
      if (line.trimStart().startsWith('#') || !line.includes('always()')) return;
      let start = i;
      for (; start >= 0; start -= 1) {
        const current = lines[start];
        if (/^\s*- /.test(current) && (!isWorkflow || indent(current) >= 6)) break;
        // A job-level condition: the job-level test above covers it.
        if (isWorkflow && current.trim() !== '' && indent(current) <= 4) return;
      }
      if (start < 0) return;
      const block = stepBlock(lines, start + 1 < lines.length ? start + 1 : start);
      const name = block.map((l) => l.match(/^\s*(?:- )?name:\s*(.+)$/)).find(Boolean)?.[1] ?? '';
      if (!/^(Stop|Teardown)\b/.test(name)) offenders.push(`${rel(file)}:${i + 1} (${name || 'unnamed step'})`);
    });
  }
  assert.deepEqual(offenders, [], 'use ${{ !cancelled() }}; always() only in Stop/Teardown steps');
});

test('scanner and load-test images are pinned to a tag and index digest', () => {
  // A Docker Hub tag can be pushed again: without the digest, what the load test runs changes
  // without a pull request.
  const pins = [
    ['k6.yml', 'k6-image', 'K6_VERSION', 'grafana/k6'],
  ];
  for (const [file, marker, variable, image] of pins) {
    const workflow = fs.readFileSync(path.join(workflowDir, file), 'utf8');
    assert.match(workflow, new RegExp(
      `# ${marker}: tracked by the dedicated regex manager in \\.github/renovate\\.json\\n`
      + `\\s+${variable}: "[^@"\\s]+@sha256:[a-f0-9]{64}"`,
    ), `${file}: pin ${variable} as "<tag>@sha256:<digest>" below the # ${marker}: marker`);
    // Every use goes through the variable: no second, unpinned reference to the image.
    const refs = [...workflow.matchAll(new RegExp(`${escapeRegExp(image)}:(\\S+)`, 'g'))].map((m) => m[1]);
    assert.notDeepEqual(refs, [], `${file} does not use ${image}`);
    for (const ref of refs) {
      assert.ok(ref.startsWith(`\${${variable}}`), `${file}: ${image}:${ref} must use \${${variable}}`);
    }
  }
});

test('the BuildKit image is pinned to a version and index digest', () => {
  const action = fs.readFileSync(path.join(root, 'actions', 'prepull-buildkit', 'action.yml'), 'utf8');
  const marker = '# buildkit-image: tracked by the dedicated regex manager in .github/renovate.json';
  assert.match(action, new RegExp(
    `${escapeRegExp(marker)}\\n\\s+default: "moby/buildkit:v\\d+\\.\\d+\\.\\d+@sha256:[a-f0-9]{64}"`,
  ));
});

test('the release build pins its Dockerfile frontend and SBOM generator', () => {
  // Both run inside the build of the signed release images, and both used floating Docker
  // Hub tags (`docker/dockerfile:1`, BuildKit's default `buildkit-syft-scanner:stable-1`,
  // which the attested SBOM recorded).
  const pinned = (image) => new RegExp(`${escapeRegExp(image)}:\\d+\\.\\d+\\.\\d+@sha256:[a-f0-9]{64}$`);
  for (const file of ['Dockerfile', path.join('frontend', 'Dockerfile')]) {
    const first = fs.readFileSync(path.resolve(root, '..', file), 'utf8').split('\n')[0];
    assert.match(first, new RegExp(`^# syntax=${pinned('docker/dockerfile').source}`), `${file}: pin the # syntax= frontend`);
  }
  const workflow = fs.readFileSync(path.join(workflowDir, 'pushdockerimage.yml'), 'utf8');
  const marker = '# syft-scanner-image: tracked by the dedicated regex manager in .github/renovate.json';
  assert.match(workflow, new RegExp(
    `${escapeRegExp(marker)}\\n\\s+sbom: generator=${pinned('docker/buildkit-syft-scanner').source}`, 'm',
  ));
  assert.doesNotMatch(workflow, /^\s+sbom:\s*true\s*$/m, 'sbom: true runs the floating default generator');
});

test("one component's failed artifact job does not block the other's publication", () => {
  // A job-level `if` cannot read `matrix`: `!contains(needs.*.result, 'failure')` on `push`
  // skipped both legs when one artifact job failed. Each leg checks its own artifact job.
  const workflow = fs.readFileSync(path.join(workflowDir, 'pushdockerimage.yml'), 'utf8');
  const push = workflow.slice(workflow.indexOf('\n  push:\n'), workflow.indexOf('\n  scan:\n'));
  assert.match(push, /^ {4}if: \$\{\{ !cancelled\(\) && needs\.resolve\.result == 'success' \}\}$/m);
  assert.match(push, /^ {6}- name: Require this component's artifact$/m);
  assert.match(push, /needs\.backend-artifact\.result/);
  assert.match(push, /needs\.frontend-artifact\.result/);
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
  assert.ok(versions.length >= 3, `expected TRIVY_VERSION in ci.yml, security.yml and pushdockerimage.yml: ${versions}`);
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

test('published images are signed, attested and verified before they are promoted', () => {
  // A final tag must never point at an unsigned digest: once the cluster verifies signatures,
  // an image promoted before a failed signing step could not be deployed.
  const workflow = fs.readFileSync(path.join(workflowDir, 'pushdockerimage.yml'), 'utf8');
  const job = jobBlock(workflow, 'promote');
  // Only the `steps:` list: `needs:` items sit at the same indentation.
  const promote = job.slice(job.indexOf('    steps:') + 1);
  assert.notEqual(job.indexOf('    steps:'), -1);
  const stepStarts = promote.flatMap((line, i) => (/^ {6}- /.test(line) ? [i] : []));
  const steps = stepStarts.map((start, n) => promote.slice(start, stepStarts[n + 1] ?? promote.length));
  const names = steps.map((step) => (step[0].match(/^ {6}- name: (.+)$/) ?? [])[1]);

  const order = [
    'Sign Image',
    'Attest Build Provenance',
    'Verify Signature and Attestation',
    'Promote Image to Final Tags',
  ];
  const positions = order.map((name) => names.indexOf(name));
  assert.ok(!positions.includes(-1), `promote needs the steps ${order.join(', ')}`);
  assert.deepEqual(positions, [...positions].sort((x, y) => x - y), 'sign, attest, verify, then promote');

  // A skipped or tolerated signing step would promote an unsigned digest.
  for (const position of positions) {
    const step = steps[position].join('\n');
    assert.doesNotMatch(step, /^ {8}(if|continue-on-error):/m, `${names[position]} must not be conditional`);
  }

  const body = (name) => steps[names.indexOf(name)].join('\n');
  assert.match(body('Sign Image'), /cosign sign --yes .*-a "scan=\$\{SCAN\}" "\$\{IMAGE\}@\$\{DIGEST\}"/);
  assert.match(body('Attest Build Provenance'), /^ {8}uses: actions\/attest@/m);
  assert.ok(body('Verify Signature and Attestation').includes('cosign verify "${IMAGE}@${DIGEST}"'));
  assert.ok(body('Verify Signature and Attestation').includes('gh attestation verify "oci://${IMAGE}@${DIGEST}"'));

  // The scan report is checked before anything is signed, attested after the provenance and
  // verified with it. Only skip_scan may skip these steps: the cluster requires the attestation.
  const scanSteps = ['Download Scan Report', 'Check Scan Report', 'Attest Scan Report'];
  const scanPositions = scanSteps.map((name) => names.indexOf(name));
  assert.ok(!scanPositions.includes(-1), `promote needs the steps ${scanSteps.join(', ')}`);
  assert.ok(scanPositions[1] < names.indexOf('Sign Image'), 'check the scan report before signing');
  assert.ok(names.indexOf('Attest Build Provenance') < scanPositions[2]);
  assert.ok(scanPositions[2] < names.indexOf('Verify Signature and Attestation'));
  for (const name of scanSteps) {
    assert.deepEqual(
      steps[names.indexOf(name)].filter((line) => /^ {8}(if|continue-on-error):/.test(line)),
      ['        if: ${{ !inputs.skip_scan }}'],
      `${name} runs whenever the image was scanned`,
    );
  }
  assert.match(body('Check Scan Report'), /\.scanner\.result\.ArtifactName == \$ref/);
  assert.match(body('Attest Scan Report'), /^ {8}uses: actions\/attest@/m);
  assert.match(body('Attest Scan Report'), /^ {10}predicate-type: \$\{\{ env\.SCAN_PREDICATE \}\}$/m);
  assert.match(job.join('\n'), /^ {6}SCAN_PREDICATE: https:\/\/cosign\.sigstore\.dev\/attestation\/vuln\/v1$/m);
  assert.ok(body('Verify Signature and Attestation').includes('--predicate-type "$SCAN_PREDICATE"'));

  // Tags are written by the promote step only; the next test covers when `latest` moves.
  const tagging = names.filter((name, i) => steps[i].some((line) => line.includes('imagetools create')));
  assert.deepEqual(tagging, ['Promote Image to Final Tags']);
  for (const other of ['push', 'scan']) {
    assert.doesNotMatch(jobBlock(workflow, other).join('\n'), /imagetools create|:latest/);
  }

  // The operator's tag would otherwise be a second way to move `latest` from any ref.
  assert.match(
    jobBlock(workflow, 'resolve').join('\n'),
    /if \[\[ "\$tag" == "latest" \]\]; then\n\s+echo "::error::[^"]*"\n\s+exit 1/,
  );

  // `a && x || y` falls through to y when x is empty, which would hand one component the
  // other's digest when its own build or scan failed.
  for (const [consumer, producer] of [['scan', 'push'], ['promote', 'push'], ['promote', 'scan']]) {
    const digestLines = jobBlock(workflow, consumer).filter((line) => line.includes(`needs.${producer}.outputs`));
    assert.notDeepEqual(digestLines, [], `${consumer} reads the digests from ${producer}`);
    for (const line of digestLines) {
      assert.doesNotMatch(line, /&&|\|\|/, `pick the digest by component, not with && / ||: ${line.trim()}`);
    }
  }
});

test('latest moves only forward, from main and to a scanned image', () => {
  // "Re-run failed jobs" on an old run moved `latest` back to that run's image. The step's own
  // script, with docker and gh stubbed.
  const lines = fs.readFileSync(path.join(workflowDir, 'pushdockerimage.yml'), 'utf8').split('\n');
  const step = stepBlock(lines, lines.indexOf('      - name: Promote Image to Final Tags') + 1);
  const script = step.slice(step.indexOf('        run: |') + 1).join('\n');
  const image = (revision) => JSON.stringify({
    config: { Labels: revision ? { 'org.opencontainers.image.revision': revision } : {} },
  });
  const run = (settings) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'promote-'));
    try {
      const stub = (name, body) => fs.writeFileSync(path.join(dir, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
      stub('docker', `case "$*" in
  *'imagetools create'*) printf '%s\\n' "$*" > "$RUNNER_TEMP/created" ;;
  *'{{json .Image}}'*) [ -z "$LATEST_ERROR" ] || { echo "$LATEST_ERROR" >&2; exit 1; }; printf '%s\\n' "$LATEST" ;;
  *) echo '{"digest":"sha256:new"}' ;;
esac`);
      stub('gh', '[ -n "$RELATION" ] || exit 1; [ "$2" = "repos/o/r/compare/old...new" ] || exit 1; echo "$RELATION"');
      const result = spawnSync('bash', ['-eo', 'pipefail', '-c', script], {
        encoding: 'utf8',
        env: {
          ...process.env, PATH: `${dir}:${process.env.PATH}`, RUNNER_TEMP: dir, GITHUB_STEP_SUMMARY: path.join(dir, 'summary'),
          IMAGE: 'ghcr.io/o/i', TAG: 'new', DIGEST: 'sha256:new', REF: 'refs/heads/main', COMMIT_SHA: 'new',
          REPOSITORY: 'o/r', SCAN: 'passed', IDENTITY: 'id', OIDC_ISSUER: 'issuer', SCAN_PREDICATE: 'p',
          LATEST: image('old'), LATEST_ERROR: '', RELATION: 'ahead', ...settings,
        },
      });
      assert.equal(result.status, 0, result.stderr);
      const created = fs.readFileSync(path.join(dir, 'created'), 'utf8');
      assert.match(created, /--tag ghcr\.io\/o\/i:new /, 'the image tag is always published');
      const moved = created.includes('ghcr.io/o/i:latest');
      const summary = fs.readFileSync(path.join(dir, 'summary'), 'utf8');
      assert.equal(summary.includes('`latest` was not moved'), !moved, 'the summary says when latest stays');
      return moved;
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
  assert.equal(run({}), true, 'a newer commit');
  assert.equal(run({ RELATION: 'identical' }), true, 'a rebuild of the same commit');
  assert.equal(run({ LATEST_ERROR: 'ERROR: ghcr.io/o/i:latest: not found' }), true, 'the first publication');
  assert.equal(run({ RELATION: 'behind' }), false, 'an older commit');
  assert.equal(run({ RELATION: 'diverged' }), false, 'a commit that does not contain the current one');
  assert.equal(run({ RELATION: '' }), false, 'the commits could not be compared');
  assert.equal(run({ LATEST: image('') }), false, 'the current image names no commit');
  assert.equal(run({ LATEST_ERROR: 'ERROR: unexpected status: 503' }), false, 'the registry did not answer');
  assert.equal(run({ SCAN: 'skipped' }), false, 'an unscanned image');
  assert.equal(run({ REF: 'refs/heads/other' }), false, 'another branch');
});

test('a waiting publication is queued, not replaced', () => {
  // Without `queue: max` GitHub keeps one pending run per group and cancels it for the next.
  const workflow = fs.readFileSync(path.join(workflowDir, 'pushdockerimage.yml'), 'utf8');
  assert.match(workflow, /^concurrency:\n {2}group: .*\n {2}cancel-in-progress: false\n {2}queue: max$/m);
});

test('[gradle-refresh] runs the backend job whatever the commit changed', () => {
  // The marker was read only inside a step, so an empty or docs-only commit skipped the job.
  const ci = fs.readFileSync(path.join(workflowDir, 'ci.yml'), 'utf8');
  const job = jobBlock(ci, 'backend').join('\n');
  const condition = job.slice(job.indexOf('\n    if: |'), job.indexOf('\n    runs-on:'));
  assert.match(condition,
    /\(github\.event_name == 'push' && contains\(github\.event\.head_commit\.message, '\[gradle-refresh\]'\)\) \|\|/);
});

test('CI runs every script test, also when only the tested script changes', () => {
  // scripts/update-mcp.test.cjs existed for months without a job that ran it.
  const ci = fs.readFileSync(path.join(workflowDir, 'ci.yml'), 'utf8');
  const job = jobBlock(ci, 'workflow-lint').join('\n');
  const filter = ci.slice(ci.indexOf('\n            workflows:\n'), ci.indexOf('\n            renovate_validator:\n'));
  const scripts = path.resolve(root, '..', 'scripts');
  const tests = fs.readdirSync(scripts).filter((name) => name.endsWith('.test.cjs'));
  assert.ok(tests.includes('update-mcp.test.cjs'), String(tests));
  for (const name of tests) {
    assert.ok(job.includes(`run: node --test scripts/${name}`), `workflow-lint must run scripts/${name}`);
    assert.ok(filter.includes(`- 'scripts/${name}'`), `scripts/${name} must select workflow-lint`);
  }
  for (const file of ['update-mcp.sh', 'start-docker.sh', 'scripts/sync-api-types.js',
    'scripts/benchmark-cds-startup.sh', 'scripts/benchmark-glibc-tuning.sh']) {
    assert.ok(filter.includes(`- '${file}'`), `${file} must select workflow-lint`);
  }
});

test('promote signs the digest the build pushed, and only if the scan reported that same digest', () => {
  // The scan job runs a third-party scanner and writes its own outputs and report. If promote
  // took the digest from it, a compromised scanner could name another digest of the package
  // (an older release, a staged image that failed its scan) with a clean report, and promote
  // would sign, attest and tag it under the identity the cluster trusts. Admission checks that
  // the attestations name the deployed digest, not that this run built it.
  const workflow = fs.readFileSync(path.join(workflowDir, 'pushdockerimage.yml'), 'utf8');
  const job = jobBlock(workflow, 'promote');
  const needsAt = job.indexOf('    needs:');
  assert.notEqual(needsAt, -1, 'promote lists its needs');
  const needs = [];
  for (let i = needsAt + 1; i < job.length && /^ {6}- /.test(job[i]); i += 1) needs.push(job[i].trim().slice(2));
  assert.ok(needs.includes('push') && needs.includes('scan'), `promote needs push and scan, not [${needs}]`);
  // Both tolerated as success or failure (the components are independent), never skipped.
  const condition = job.join('\n').match(/^ {4}if: (?:>-\n)?([\s\S]*?)\n {4}\S/m)?.[1] ?? '';
  for (const producer of ['push', 'scan']) {
    assert.match(
      condition,
      new RegExp(`needs\\.${producer}\\.result == 'success' \\|\\| needs\\.${producer}\\.result == 'failure'`),
      `promote runs after a finished ${producer}`,
    );
  }

  const steps = job.slice(job.indexOf('    steps:') + 1);
  const stepStarts = steps.flatMap((line, i) => (/^ {6}- /.test(line) ? [i] : []));
  const blocks = stepStarts.map((start, n) => steps.slice(start, stepStarts[n + 1] ?? steps.length));
  const names = blocks.map((block) => (block[0].match(/^ {6}- name: (.+)$/) ?? [])[1]);
  const resolveAt = names.indexOf('Resolve Scanned Digest');
  assert.equal(resolveAt, 0, 'the digest is resolved and compared before any other step');
  const resolve = blocks[resolveAt].join('\n');
  assert.match(resolve, /^ {8}id: image$/m);
  assert.doesNotMatch(resolve, /^ {8}(if|continue-on-error):/m, 'the digest comparison must not be skippable');

  // DIGEST (what is signed) from push; SCANNED (the confirmation) from scan.
  for (const component of ['backend', 'frontend']) {
    const upper = component.toUpperCase();
    assert.match(resolve, new RegExp(`^ {10}${upper}_DIGEST: \\$\\{\\{ needs\\.push\\.outputs\\.${component}_digest \\}\\}$`, 'm'));
    assert.match(resolve, new RegExp(`^ {10}${upper}_SCANNED: \\$\\{\\{ needs\\.scan\\.outputs\\.${component}_digest \\}\\}$`, 'm'));
    assert.match(resolve, new RegExp(`${component}\\) DIGEST="\\$${upper}_DIGEST"; SCANNED="\\$${upper}_SCANNED" ;;`));
  }
  assert.doesNotMatch(resolve, /_DIGEST: \$\{\{ needs\.scan\./, 'the signed digest must not come from the scan job');
  // Unconditional, not only for SCAN == passed: with skip_scan the scan job still reports it.
  assert.match(resolve, /^ {10}if \[\[ "\$SCANNED" != "\$DIGEST" \]\]; then\n\s+echo "::error::[^"]*"\n\s+exit 1\n\s+fi$/m);
  assert.match(resolve, /echo "digest=\$\{DIGEST\}"/);
  assert.ok(
    resolve.indexOf('"$SCANNED" != "$DIGEST"') < resolve.indexOf('>> "$GITHUB_OUTPUT"'),
    'compare before the digest is handed to the later steps',
  );

  // Every step that checks, signs, attests or tags acts on that step's output and nothing else.
  for (const name of ['Check Scan Report', 'Sign Image', 'Attest Build Provenance', 'Attest Scan Report',
    'Verify Signature and Attestation', 'Promote Image to Final Tags']) {
    const at = names.indexOf(name);
    assert.ok(at > resolveAt, `${name} comes after the digest comparison`);
    const block = blocks[at].join('\n');
    assert.match(block, /\$\{\{ steps\.image\.outputs\.digest \}\}/, `${name} uses the compared digest`);
    assert.doesNotMatch(block, /needs\.(push|scan)\.outputs/, `${name} reads no digest of its own`);
  }
});

test('only the promote job can sign, and it runs no build or third-party step', () => {
  // A step that holds `id-token: write` can obtain a certificate with this workflow's identity,
  // so the token stays away from the image build, the scanner and their actions.
  const workflow = fs.readFileSync(path.join(workflowDir, 'pushdockerimage.yml'), 'utf8');
  const promote = jobBlock(workflow, 'promote').join('\n');
  assert.match(promote, /^ {6}id-token: write$/m);
  assert.match(promote, /^ {6}attestations: write$/m);

  const elsewhere = workflow.replace(promote, '');
  assert.notEqual(elsewhere, workflow);
  assert.doesNotMatch(elsewhere, /^\s*(id-token|attestations):/m);
  // `write-all` grants `id-token: write` too, in any job or at the top level.
  assert.doesNotMatch(workflow, /^\s*permissions:\s*write-all\b/m);

  // Every `uses:`, including local composite actions and docker:// images, which have no `@`.
  const uses = [...promote.matchAll(/^\s*(?:- )?uses:\s*(\S+)/gm)].map((match) => match[1].split('@')[0]);
  assert.deepEqual(uses, [
    'actions/download-artifact',
    'sigstore/cosign-installer',
    'actions/attest',
    'actions/attest',
  ]);
});

test('the scanner runs without a package write token', () => {
  // Trivy (a downloaded binary, a third-party action and databases from a registry) must not
  // hold the token that pushes images or moves tags: the `scan` job may only pull.
  const workflow = fs.readFileSync(path.join(workflowDir, 'pushdockerimage.yml'), 'utf8');
  const scan = jobBlock(workflow, 'scan');
  const start = scan.indexOf('    permissions:');
  assert.notEqual(start, -1, 'scan sets its own permissions');
  const granted = [];
  for (let i = start + 1; i < scan.length && /^ {6}\S/.test(scan[i]); i += 1) granted.push(scan[i].trim());
  assert.deepEqual(granted, ['contents: read', 'packages: read', 'security-events: write']);

  const scanner = /^\s*(?:- )?uses:\s*(aquasecurity\/|\.\/\.github\/actions\/(install-trivy|upload-sarif))/m;
  assert.match(scan.join('\n'), scanner);
  for (const other of ['push', 'promote']) {
    assert.doesNotMatch(jobBlock(workflow, other).join('\n'), scanner, `no scanner step in ${other}`);
    assert.doesNotMatch(jobBlock(workflow, other).join('\n'), /^\s+trivy\s/m, `no trivy command in ${other}`);
  }
});

test('a Trivy step that writes SARIF sets no severity filter it would drop', () => {
  // trivy-action (v0.36.0 entrypoint.sh) unsets TRIVY_SEVERITY for `format: sarif` unless
  // `limit-severities-for-sarif` is exactly `true`, so a `severity:` input without it only claims a
  // narrower gate. The image gates (exit-code 1) gate on HIGH/CRITICAL (docs/agents/ci.md) and
  // must set both.
  const sarifSteps = [];
  const gates = [];
  for (const file of workflows) {
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, i) => {
      if (!/^\s*(- )?uses: aquasecurity\/trivy-action@/.test(line)) return;
      const block = stepBlock(lines, i);
      const has = (regex) => block.some((l) => regex.test(l));
      const where = `${rel(file)}:${i + 1}`;
      const sarif = has(/^\s*format:\s*sarif\s*$/);
      if (has(/^\s*exit-code:\s*1\s*$/)) {
        // Every image gate, SARIF or not (the publish gate writes JSON, which keeps severity).
        gates.push(where);
        assert.ok(has(/^\s*severity:\s*HIGH,CRITICAL\s*$/), `${where}: the image gate filters on HIGH,CRITICAL`);
        assert.ok(has(/^\s*ignore-unfixed:\s*true\s*$/), `${where}: the image gate ignores unfixed vulnerabilities`);
        if (sarif) {
          assert.ok(has(/^\s*limit-severities-for-sarif:\s*true\s*$/), `${where}: set limit-severities-for-sarif: true`);
        }
      }
      if (!sarif) return;
      sarifSteps.push(where);
      if (has(/^\s*limit-severities-for-sarif:\s*true\s*$/)) return;
      assert.ok(!has(/^\s*severity:/), `${where}: severity does not apply to SARIF output; remove it or set limit-severities-for-sarif: true`);
    });
  }
  // The two CI image gates and the two report-only filesystem scans write SARIF directly.
  assert.ok(sarifSteps.length >= 4, `expected the Trivy SARIF steps: ${sarifSteps}`);
  assert.equal(gates.length, 3, `expected the three image gates: ${gates}`);
});

test('the publish scan job scans once and converts that report', () => {
  // A second `trivy image` run only scanned the same digest again: for the same findings
  // `trivy convert` writes the same cosign-vuln report apart from its timestamps. convert
  // cannot apply --ignore-unfixed, so the filters must sit on the gate that writes the JSON.
  const workflow = fs.readFileSync(path.join(workflowDir, 'pushdockerimage.yml'), 'utf8');
  const scan = jobBlock(workflow, 'scan');
  const steps = scan.slice(scan.indexOf('    steps:') + 1);
  const starts = steps.flatMap((line, i) => (/^ {6}- /.test(line) ? [i] : []));
  const blocks = starts.map((start, n) => steps.slice(start, starts[n + 1] ?? steps.length).join('\n'));
  const names = blocks.map((block) => (block.match(/^ {6}- name: (.+)$/m) ?? [])[1]);
  const body = (name) => {
    assert.notEqual(names.indexOf(name), -1, `scan needs the step ${name}`);
    return blocks[names.indexOf(name)];
  };

  const code = scan.filter((line) => !line.trimStart().startsWith('#')).join('\n');
  assert.doesNotMatch(code, /trivy (image|fs|rootfs)\b/, 'one scan: the trivy-action gate');
  const gate = body('Scan Docker Image');
  for (const input of [/format: json$/m, /output: trivy-results\.json$/m, /list-all-pkgs: true$/m,
    /severity: HIGH,CRITICAL$/m, /ignore-unfixed: true$/m, /exit-code: 1$/m]) {
    assert.match(gate, input);
  }
  const report = body('Write Scan Report');
  assert.match(report, /trivy convert \\/);
  for (const flag of ['--severity HIGH,CRITICAL', '--exit-code 1', '--format cosign-vuln',
    '--output "$RUNNER_TEMP/scan-report.json"', 'trivy-results.json']) {
    assert.ok(report.includes(flag), `Write Scan Report: ${flag}`);
  }
  // SARIF comes after the digest is recorded (a conversion error never holds back a passed
  // image) and also after a failed gate (its findings reach Code Scanning).
  const sarif = body('Convert Scan Results to SARIF');
  assert.match(sarif, /if: \$\{\{ !cancelled\(\) && hashFiles\('trivy-results\.json'\) != '' \}\}/);
  assert.match(sarif, /trivy convert --severity HIGH,CRITICAL --format sarif --output trivy-results\.sarif trivy-results\.json/);
  assert.ok(names.indexOf('Record Scanned Digest') < names.indexOf('Convert Scan Results to SARIF'));
  assert.ok(names.indexOf('Convert Scan Results to SARIF') < names.indexOf('Upload SARIF'));
});

test('the node_modules cache survives Node patch releases', () => {
  // `node-version: 26` resolves to each new patch release; keyed on the full version, every
  // release emptied the cache. Native add-ons depend on the ABI, which the key keeps.
  const action = fs.readFileSync(path.join(root, 'actions', 'npm-ci', 'action.yml'), 'utf8');
  assert.doesNotMatch(action, /\$\(node --version\)/);
  assert.match(action, /process\.versions\.modules/);
});

test('ci.yml decides once whether tests run', () => {
  const ci = fs.readFileSync(path.join(workflowDir, 'ci.yml'), 'utf8');
  const definitions = [...ci.matchAll(/^( *)RUN_TESTS:/gm)].map((match) => match[1].length);
  assert.deepEqual(definitions, [2], 'one workflow-level RUN_TESTS');
  assert.match(ci, /^ {2}RUN_TESTS: \$\{\{ github\.event_name != 'workflow_dispatch' \|\| inputs\.run_tests \}\}$/m);
});

test('the publish workflow reads and writes no Actions cache', () => {
  // A release build must not restore what another workflow (or a pull request) saved: a
  // poisoned cache would flow into a signed image or its scan. `cache-mode: none` makes the
  // cache service refuse every read and write; the steps also ask for none.
  const workflow = fs.readFileSync(path.join(workflowDir, 'pushdockerimage.yml'), 'utf8');
  assert.match(workflow, /^cache-mode: none$/m);
  assert.doesNotMatch(workflow, /^ {4,}cache-mode:/m, 'no job overrides cache-mode');
  assert.doesNotMatch(workflow, /uses:\s*actions\/cache\b/);
  assert.doesNotMatch(workflow, /type=gha|cache-(from|to):/);
  assert.doesNotMatch(workflow, /cache-node-modules:\s*"?true/);
  const jar = workflow.split('\n').findIndex((line) => line.trim() === 'uses: ./.github/actions/build-backend-jar');
  assert.notEqual(jar, -1);
  assert.ok(stepBlock(workflow.split('\n'), jar).some((line) => line.trim() === 'gradle-cache: disabled'),
    'build the backend JAR with gradle-cache: disabled');
  const lines = workflow.split('\n');
  const trivy = lines.flatMap((line, i) => (/^\s+uses: aquasecurity\/trivy-action@/.test(line) ? [i] : []));
  assert.notDeepEqual(trivy, []);
  for (const i of trivy) {
    assert.ok(stepBlock(lines, i).some((line) => line.trim() === 'cache: false'), `trivy-action at line ${i + 1}`);
  }
});

test('every trivy-action step leaves its vulnerability-DB cache off', () => {
  // trivy-action caches the DB under `cache-trivy-<date>`. A restored entry is always older
  // than the DB's 6 h freshness window, so each scan restored it, downloaded the DB again
  // and raced the other scans to save it. The steps share $GITHUB_WORKSPACE/.cache/trivy
  // anyway; only the Java index DB is cached, by explicit actions/cache steps.
  const offenders = [];
  for (const file of workflows) {
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, i) => {
      if (!/^\s+(- )?uses: aquasecurity\/trivy-action@/.test(line)) return;
      if (!stepBlock(lines, i).some((l) => l.trim() === 'cache: false')) offenders.push(`${rel(file)}:${i + 1}`);
    });
  }
  assert.deepEqual(offenders, [], 'set `cache: false` on the trivy-action step');
});

test('the DAST API scan sends its token and proves it', () => {
  const dast = fs.readFileSync(path.join(workflowDir, 'dast.yml'), 'utf8');
  // ZAP adds the auth header when the request's host name contains this value. A URL never
  // matches, and the scan then runs unauthenticated without any error (BENCHMARKS.md §69).
  const sites = [...dast.matchAll(/^\s*ZAP_AUTH_HEADER_SITE:\s*(\S+)\s*$/gm)].map((match) => match[1]);
  assert.notDeepEqual(sites, []);
  for (const site of sites) {
    assert.doesNotMatch(site, /[:/]/, 'ZAP_AUTH_HEADER_SITE is a host-name substring, not a URL');
  }

  const api = dast.slice(dast.indexOf('\n  dast-api:'), dast.indexOf('\n  dast-web:'));
  assert.match(api, /^\s+uses: \.\/\.github\/actions\/zap-report$/m);
  assert.match(api, /^\s+require-success: \/api\/v1\/\S+$/m);
  assert.match(api, /^\s+token: \$\{\{ steps\.auth\.outputs\.token \}\}$/m);
});

test('a missing boolean input is never compared with false', () => {
  // Scheduled and push runs have no inputs, and GitHub compares null and false as equal
  // (both 0), so `inputs.x != false` is false there: every nightly DAST scan ran in audit
  // mode without the AJAX spider, and k6 never ran its early-click check. Default with
  // `github.event_name != 'workflow_dispatch' || inputs.x` instead.
  const offenders = [];
  for (const file of [...workflows, ...actions]) {
    fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      if (line.trimStart().startsWith('#')) return;
      if (/\binputs\.[\w-]+\s*[!=]=\s*false\b|\bfalse\s*[!=]=\s*inputs\./.test(line)) {
        offenders.push(`${rel(file)}:${i + 1}`);
      }
    });
  }
  assert.deepEqual(offenders, []);
});

test('the DAST web scan with the AJAX spider must reach the backend like one', () => {
  // Without the spider the web scan serves a few hundred requests, with it a few thousand
  // (BENCHMARKS.md §69). One low floor for both let spider-less scans pass unnoticed.
  const dast = fs.readFileSync(path.join(workflowDir, 'dast.yml'), 'utf8');
  const web = dast.slice(dast.indexOf('\n  dast-web:'));
  assert.match(web, /^\s+min-served: \$\{\{ env\.ENABLE_AJAX_SPIDER == 'true' && '\d{4,}' \|\| '\d+' \}\}$/m);
});

test('the Java vulnerability scan uses protected credentials and preserves failed-scan reports', () => {
  const workflow = fs.readFileSync(path.join(workflowDir, 'security.yml'), 'utf8');
  const job = workflow.match(/^ {2}java-dependency-check:\n(?:^ {4}.*\n|^$\n)*/m)?.[0];
  assert.ok(job, 'the nightly workflow runs Dependency-Check');
  assert.match(job, /if: github\.ref == format\('refs\/heads\/\{0\}', github\.event\.repository\.default_branch\)/);
  assert.match(job, /--no-configuration-cache dependencyCheckUpdate[\s\S]*--no-configuration-cache dependencyCheckAnalyze/);
  assert.doesNotMatch(job, /continue-on-error:/);
  assert.match(job, /!cancelled\(\) && hashFiles\('build\/reports\/dependency-check\/dependency-check-report\.\*'\) != ''/);
});

test('the dependency audit writes its issue from main, once a week', () => {
  // A dispatch from any branch rewrote the tracking issue with that branch's results, and
  // every Renovate run dispatched on a Monday started another full audit.
  const workflow = fs.readFileSync(path.join(workflowDir, 'dependency-health-audit.yml'), 'utf8');
  const report = workflow.slice(workflow.indexOf('\n  report:\n'));
  const condition = report.slice(report.indexOf('\n    if: |'), report.indexOf('\n    runs-on:'));
  assert.match(condition, /github\.ref == format\('refs\/heads\/\{0\}', github\.event\.repository\.default_branch\)/);
  assert.match(workflow, /^\s+RENOVATE_EVENT: \$\{\{ github\.event\.workflow_run\.event \}\}$/m);
  assert.match(workflow, /if \[\[ "\$\{RENOVATE_EVENT\}" != "schedule" \]\]; then/);
  // The search index lags: a lookup right after the issue was created missed it and opened a
  // duplicate. The issues API lists what exists.
  assert.doesNotMatch(workflow, /search\.issuesAndPullRequests/);
  assert.doesNotMatch(workflow, /check-latest:\s*true/, 'resolve Node like CI does');
});

test('Renovate never skips the release-age soak for releases without a timestamp', () => {
  // `timestamp-optional` lets a release the registry reports no timestamp for through at once,
  // automerge included. Such updates wait on the Dependency Dashboard instead (docs/agents/ci.md).
  const config = fs.readFileSync(path.join(root, 'renovate.json'), 'utf8');
  assert.doesNotMatch(config, /timestamp-optional/);
});

test('CI path filters select the consumers of shared scripts and build inputs', () => {
  const ci = fs.readFileSync(path.join(workflowDir, 'ci.yml'), 'utf8');
  const filterBlock = ci.split('          filters: |\n')[1].split('\n      - name:')[0];
  const filters = Object.fromEntries(filterBlock.split(/\n(?= {12}\w+:)/).map((block) => {
    const name = block.split(':', 1)[0].trim();
    const patterns = [...block.matchAll(/^ {14}- '?([^'#\n]+)'?$/gm)]
      .map(([, pattern]) => pattern.trim());
    return [name, patterns];
  }));
  const matches = (file, name) => filters[name].some((pattern) => path.matchesGlob(file, pattern));

  for (const [file, names] of [
    ['spotbugs-exclude.xml', ['backend']],
    ['.github/actions/build-backend-jar/action.yml', ['backend', 'workflows']],
    ['.github/actions/npm-ci/action.yml', ['frontend', 'workflows']],
    ['.github/actions/install-trivy/action.yml', ['workflows', 'docker_backend', 'docker_frontend']],
    ['scripts/check-component-map.js', ['frontend']],
    ['scripts/prepare-booking-time-migration.sh', ['backend']],
    ['scripts/check-openapi-contract.js', ['backend']],
    ['shared/schemas/src/generated/api-types.ts', ['backend', 'frontend']],
    ['scripts/benchmark-glibc-tuning.sh', ['container_config']],
    ['docs/BENCHMARKS.md', ['container_config']],
    ['frontend/src/styles.css', ['frontend', 'container_config']],
    ['.env.example', ['container_config']],
    ['.github/workflows/pushdockerimage.yml', ['workflows', 'container_config']],
    ['.github/workflows/ci.yml', ['docker_backend']],
    // Read by this file's own tests.
    ...['Dockerfile', 'frontend/Dockerfile', 'docker-compose.yml', 'build.gradle', 'docs/deployment/x.yaml',
      'src/containerConfigTest/java/X.java'].map((file) => [file, ['workflows']]),
    ['docker-compose.yml', ['docker_backend']],
    ['scripts/test_zap_scan_health.py', ['workflows']],
    ['.github/renovate.json', ['workflows', 'renovate_validator']],
    ['gradle/wrapper/gradle-wrapper.properties', ['backend', 'gradle_wrapper']],
  ]) {
    for (const name of names) {
      assert.ok(matches(file, name), `${file} must select ${name}`);
    }
  }

  for (const file of ['scripts/README.md', 'scripts/benchmark-jdk-runtime.sh', 'scripts/test_zap_scan_health.py']) {
    for (const name of ['backend', 'frontend', 'docker_backend', 'docker_frontend', 'renovate_validator', 'container_config']) {
      assert.ok(!matches(file, name), `${file} must not select ${name}`);
    }
  }

  // Files only containerConfigTest reads must not build, scan and smoke-test the backend image.
  for (const file of ['docs/BENCHMARKS.md', 'frontend/src/styles.css', 'frontend/nginx.conf', '.env.example',
    'scripts/benchmark-cds-startup.sh', '.github/workflows/pushdockerimage.yml']) {
    for (const name of ['backend', 'docker_backend']) {
      assert.ok(!matches(file, name), `${file} must not select ${name}`);
    }
  }

  // Every file containerConfigTest declares as an input runs the `backend` job, which runs that
  // task: an edit to it would otherwise leave the guards unchecked until the nightly.
  const gradle = fs.readFileSync(path.resolve(root, '..', 'build.gradle'), 'utf8');
  const task = gradle.slice(gradle.indexOf('containerConfigTest(JvmTestSuite)'));
  const inputs = task.slice(task.indexOf('inputs.files('), task.indexOf('.withPropertyName("containerConfigFiles")'));
  const declared = [...inputs.matchAll(/"([^"]+)"/g)].map(([, file]) => file);
  assert.ok(declared.includes('docs/BENCHMARKS.md'), `containerConfigTest inputs not found: ${declared}`);
  const guards = path.resolve(root, '..', 'src/containerConfigTest');
  const read = new Set(fs.readdirSync(guards, { recursive: true }).filter((name) => name.endsWith('.java'))
    .flatMap((name) => [...fs.readFileSync(path.join(guards, name), 'utf8').matchAll(/Path\.of\(\s*"([^"]+)"/g)])
    .map(([, file]) => file));
  assert.ok(read.has('frontend/angular.json'), `no guarded files found: ${[...read]}`);
  assert.deepEqual([...read].filter((file) => !declared.includes(file)), [],
    'files the guards read but build.gradle does not declare as containerConfigTest inputs');
  for (const file of declared) {
    if (file.startsWith('src/')) continue; // `backend` selects src/**.
    assert.ok(
      ['backend', 'docker_backend', 'container_config'].some((name) => matches(file, name)),
      `${file} (a containerConfigTest input) must select the backend job: add it to container_config`,
    );
  }

  // `container_config` selects `backend` alone; the image job follows `build_backend_image`.
  const backend = jobBlock(ci, 'backend').join('\n');
  assert.match(backend, /needs\.changes\.outputs\.container_config == 'true'/);
  for (const job of ['backend-integration', 'package', 'docker-backend']) {
    assert.doesNotMatch(jobBlock(ci, job).join('\n'), /container_config/, `${job} must not run for container_config`);
  }
  assert.doesNotMatch(jobBlock(ci, 'changes').join('\n'), /CONTAINER_CONFIG/, 'build_backend_image ignores container_config');
});

test("a pull request does not run the untouched stack's lint and test jobs", () => {
  // E2E needs only the artifacts (`package`, `frontend-bundle`), and the gates accept skipped
  // jobs, so a backend-only pull request skips `frontend` and a frontend-only one skips the
  // backend suites. The shared inputs (api/**, shared/**) are in both filters.
  const ci = fs.readFileSync(path.join(workflowDir, 'ci.yml'), 'utf8');
  const condition = (job) => {
    const lines = jobBlock(ci, job);
    const at = lines.findIndex((line) => /^ {4}if:/.test(line));
    assert.notEqual(at, -1, `${job} has a condition`);
    const body = [lines[at]];
    for (let i = at + 1; i < lines.length && (lines[i].trim() === '' || indent(lines[i]) > 4); i += 1) body.push(lines[i]);
    return body.join('\n');
  };
  assert.doesNotMatch(condition('frontend'), /outputs\.backend\b/);
  for (const job of ['backend', 'backend-integration']) {
    assert.doesNotMatch(condition(job), /outputs\.frontend\b/, job);
  }
  // The artifact jobs still build for the other stack's pull requests, for E2E.
  assert.match(condition('package'), /outputs\.frontend == 'true' &&\s+github\.event_name == 'pull_request'/);
  assert.match(condition('frontend-bundle'), /outputs\.backend == 'true' &&\s+github\.event_name == 'pull_request'/);
});

test('actions that can shape the attested scan report or hold a publish token need review', () => {
  // trivy-action runs in `scan` before the report `promote` attests is written; checkout gets the
  // `push` job's package write token. Neither may be automerged (docs/agents/ci.md).
  const config = JSON.parse(fs.readFileSync(path.join(root, 'renovate.json'), 'utf8'));
  const rule = config.packageRules.find((r) => r.groupName === 'Privileged GitHub Actions');
  assert.ok(rule, 'the Privileged GitHub Actions rule exists');
  assert.equal(rule.automerge, false);
  const workflow = fs.readFileSync(path.join(workflowDir, 'pushdockerimage.yml'), 'utf8');
  for (const job of ['push', 'scan', 'promote']) {
    const used = [...jobBlock(workflow, job).join('\n').matchAll(/^\s*(?:- )?uses:\s*([\w.-]+\/[\w.-]+)[^@\s]*@/gm)]
      .map(([, name]) => name);
    for (const name of used) {
      if (name === 'github/codeql-action') continue; // SARIF upload after the digest is recorded.
      assert.ok(rule.matchPackageNames.includes(name), `${name} (pushdockerimage.yml ${job}) belongs in Privileged GitHub Actions`);
    }
  }
  // Every action in Renovate's job runs beside RENOVATE_TOKEN. The package name is owner/repo, also
  // for a sub-action such as actions/cache/restore.
  const renovate = fs.readFileSync(path.join(workflowDir, 'renovate.yml'), 'utf8');
  const beside = [...renovate.matchAll(/^\s*(?:- )?uses:\s*([\w.-]+\/[\w.-]+)[^@\s]*@/gm)].map(([, name]) => name);
  assert.ok(beside.includes('actions/cache'), String(beside));
  for (const name of beside) {
    assert.ok(rule.matchPackageNames.includes(name), `${name} (renovate.yml) belongs in Privileged GitHub Actions`);
  }
});

test('each Jackson version updates in one pull request', () => {
  // `com.fasterxml.jackson:**` misses the group com.fasterxml.jackson.core, so the BOM and
  // databind of one release came as two pull requests (118 and 119, 122 and 123).
  const { packageRules } = JSON.parse(fs.readFileSync(path.join(root, 'renovate.json'), 'utf8'));
  const catalog = fs.readFileSync(path.resolve(root, '..', 'gradle', 'libs.versions.toml'), 'utf8');
  for (const [prefix, groupName] of [
    ['com.fasterxml.jackson', 'Jackson 2 dependencies'], ['tools.jackson', 'Jackson 3 dependencies'],
  ]) {
    const modules = [...catalog.matchAll(/module = "([^"]+)"/g)].map(([, name]) => name).filter((name) => name.startsWith(prefix));
    assert.ok(modules.some((name) => name.startsWith(`${prefix}:`)) && modules.some((name) => name.startsWith(`${prefix}.`)),
      `expected the BOM and a sub-group module: ${modules}`);
    const rule = packageRules.find((r) => r.groupName === groupName);
    for (const name of modules) {
      assert.ok(rule.matchPackageNames.some((pattern) => path.matchesGlob(name, pattern)), `${name} is not in "${groupName}"`);
    }
  }
});

test('tools that build or scan the release images are never automerged', () => {
  const { packageRules } = JSON.parse(fs.readFileSync(path.join(root, 'renovate.json'), 'utf8'));
  for (const name of ['aquasecurity/trivy', 'moby/buildkit', 'docker/dockerfile', 'docker/buildkit-syft-scanner']) {
    // Later rules override earlier ones, so the last word on both settings counts.
    const applies = packageRules.filter((rule) => (rule.matchPackageNames ?? [name]).includes(name)
      && !(rule.matchManagers ?? []).length);
    assert.equal(applies.filter((rule) => 'automerge' in rule).at(-1).automerge, false, name);
    const group = applies.filter((rule) => rule.groupName).at(-1);
    assert.ok(group.matchPackageNames, `${name} needs a group of its own, not "${group.groupName}"`);
  }
});

test('every push to main keeps its own CI run', () => {
  // `changes` diffs a push against the commit before it: a cancelled run's changes are tested by no
  // later run until the nightly.
  const ci = fs.readFileSync(path.join(workflowDir, 'ci.yml'), 'utf8');
  assert.match(ci, /^concurrency:\n {2}group: .*github\.event_name == 'push' && github\.sha/m);
});

test('a pull request cannot hide a secret from the scan', () => {
  // The scan step's own script, with gitleaks replaced by the `git log` it runs.
  const lines = fs.readFileSync(path.join(workflowDir, 'gitleaks.yml'), 'utf8').split('\n');
  const step = stepBlock(lines, lines.indexOf('      - name: Run Gitleaks') + 1);
  const script = step.slice(step.indexOf('        run: |') + 1).join('\n');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'secret-scan-'));
  try {
    fs.mkdirSync(path.join(dir, 'bin'));
    fs.writeFileSync(path.join(dir, 'bin', 'gitleaks'),
      '#!/usr/bin/env bash\nfor arg; do case "$arg" in --log-opts=*) git log -p -U0 ${arg#--log-opts=} > "$OUT" ;; esac; done\n',
      { mode: 0o755 });
    const repo = path.join(dir, 'repo');
    fs.mkdirSync(repo);
    const out = path.join(dir, 'out');
    const env = {
      ...process.env, PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`, OUT: out,
      GITHUB_STEP_SUMMARY: path.join(dir, 'summary'), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
      GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid',
    };
    const git = (...args) => {
      const run = spawnSync('git', args, { cwd: repo, env, encoding: 'utf8' });
      assert.equal(run.status, 0, `git ${args.join(' ')}: ${run.stderr}`);
      return run.stdout.trim();
    };
    const commit = (message, files) => {
      for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(repo, name), text);
      git('add', '.');
      git('commit', '-qm', message);
    };
    git('init', '-q', '-b', 'main');
    commit('base', { a: 'a\n' });
    const base = git('rev-parse', 'HEAD');
    git('switch', '-qc', 'pr');
    commit('attributes', { '.gitattributes': '* -diff\n', b: 'MARK_ATTRIBUTES\n' });
    commit('nul byte', { c: 'MARK_NUL\n\0\n' });
    git('switch', '-q', 'main');
    commit('main', { d: 'd\n' });
    git('switch', '-q', 'pr');
    git('merge', '-q', '--no-commit', 'main');
    commit('merge', { e: 'MARK_MERGE\n' });
    const head = git('rev-parse', 'HEAD');

    for (const [event, shas] of [['pull_request', { BASE_SHA: base, HEAD_SHA: head }], ['push', {}]]) {
      const run = spawnSync('bash', ['-eo', 'pipefail', '-c', script],
        { cwd: repo, encoding: 'utf8', env: { ...env, GITHUB_EVENT_NAME: event, ...shas } });
      assert.equal(run.status, 0, run.stderr);
      const scanned = fs.readFileSync(out, 'latin1');
      for (const mark of ['MARK_ATTRIBUTES', 'MARK_NUL', 'MARK_MERGE']) {
        assert.ok(scanned.includes(`+${mark}`), `${event}: ${mark} is not scanned`);
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('pinned images sit inside their Renovate version bounds', () => {
  // An `allowedVersions` bound that the pinned tag has left stops every update of that image:
  // frontend/Dockerfile moved to alpine:3.25.1 while the rule still allowed 3.24.x only, so no
  // 3.25 patch release (security fixes included) would have been offered.
  const config = JSON.parse(fs.readFileSync(path.join(root, 'renovate.json'), 'utf8'));
  const repo = path.resolve(root, '..');
  const files = [
    'Dockerfile', path.join('frontend', 'Dockerfile'), 'docker-compose.yml',
    ...workflows.map((file) => path.relative(repo, file)),
    ...actions.map((file) => path.relative(repo, file)),
  ];
  const deployment = path.join(repo, 'docs', 'deployment');
  if (fs.existsSync(deployment)) {
    for (const name of fs.readdirSync(deployment).filter((n) => /\.ya?ml$/.test(n))) files.push(path.join('docs', 'deployment', name));
  }
  const texts = files.filter((file) => fs.existsSync(path.join(repo, file)))
    .map((file) => [file, fs.readFileSync(path.join(repo, file), 'utf8')]);

  const checked = [];
  for (const rule of config.packageRules) {
    if (!rule.allowedVersions || !(rule.matchDatasources ?? []).includes('docker')) continue;
    const bound = new RegExp(rule.allowedVersions.replace(/^\/|\/$/g, ''));
    for (const name of rule.matchPackageNames ?? []) {
      const ref = new RegExp(`(?<![\\w./-])${escapeRegExp(name)}:([\\w.-]+)@sha256:`, 'g');
      const tags = texts.flatMap(([file, text]) => [...text.matchAll(ref)].map((m) => [file, m[1]]));
      assert.notDeepEqual(tags, [], `no pinned ${name} image found for its allowedVersions rule`);
      for (const [file, tag] of tags) {
        assert.match(tag, bound, `${file}: ${name}:${tag} is outside renovate.json's allowedVersions ${rule.allowedVersions}`);
        checked.push(`${name}:${tag}`);
      }
    }
  }
  for (const image of ['alpine', 'eclipse-temurin', 'postgres']) {
    assert.ok(checked.some((ref) => ref.startsWith(`${image}:`)), `expected a checked ${image} pin: ${checked}`);
  }
});

test("backend-integration restores only its own Gradle entry", () => {
  // Without strict matching a PR's later pushes restored the `backend` job's PR-scoped entry
  // (GitHub searches the PR scope first for every restore key): no testcontainersTest or
  // spotbugsMain outputs, no SpotBugs plugins, so both tasks ran and findsecbugs came from Maven
  // Central on every run (PR 314).
  const ci = fs.readFileSync(path.join(workflowDir, 'ci.yml'), 'utf8');
  const lines = jobBlock(ci, 'backend-integration');
  const at = lines.findIndex((line) => /uses: gradle\/actions\/setup-gradle@/.test(line));
  assert.notEqual(at, -1, 'backend-integration sets up Gradle');
  const step = stepBlock(lines, at).join('\n');
  assert.match(step, /^ {10}gradle-home-cache-strict-match: true$/m);
  assert.match(step, /^ {10}cache-read-only: \$\{\{ github\.event_name != 'push' \}\}$/m);
});

test('required CI contexts include the applicable security and lint checks', () => {
  const ci = fs.readFileSync(path.join(workflowDir, 'ci.yml'), 'utf8');
  assert.match(ci, /^  secret-scan:\n[\s\S]*?^    if: github\.event_name == 'pull_request'\n[\s\S]*?^    uses: \.\/\.github\/workflows\/gitleaks\.yml$/m);
  const backend = ci.match(/^  backend-gate:\n[\s\S]*?(?=^  \w)/m)[0];
  for (const job of ['workflow-lint', 'secret-scan', 'docker-backend']) {
    assert.match(backend, new RegExp(`^    needs: \\[.*\\b${job}\\b.*\\]$`, 'm'));
  }
  assert.match(backend, /required: .*'changes secret-scan'/);
  assert.match(ci, /^  frontend-gate:\n    name: Frontend\n    needs: \[changes, frontend, frontend-bundle, docker-frontend\]$/m);
});

test('the backend image builds in the background and its failure still fails the job', () => {
  // The build overlaps the smoke databases and the Trivy setup (BENCHMARKS.md §100), so its exit
  // status reaches the job only through `Build Image`. A killed build never writes a status.
  const lines = jobBlock(fs.readFileSync(path.join(workflowDir, 'ci.yml'), 'utf8'), 'docker-backend');
  const at = (name) => {
    const i = lines.indexOf(`      - name: ${name}`);
    assert.notEqual(i, -1, `docker-backend needs the step ${name}`);
    return i;
  };
  const order = ['Download Backend JAR', 'Start image build', 'Start smoke-test dependencies',
    'Install Trivy', 'Keep the Trivy cache in memory', 'Download Trivy vulnerability DB',
    'Restore Trivy Java DB cache', 'Refresh Trivy Java DB', 'Build Image',
    'Start production image', 'Scan Docker Image'].map(at);
  assert.deepEqual(order, [...order].sort((x, y) => x - y));

  // From a key of the step: stepBlock stops at a line indented less than the one it is given.
  const step = stepBlock(lines, at('Build Image') + 1);
  assert.doesNotMatch(step.join('\n'), /^ {8}(if|continue-on-error):/m);
  const script = step.slice(step.indexOf('        run: |') + 1).join('\n');
  const run = (build) => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'image-build-'));
    try {
      const start = 'bash -c "$BUILD" > "$RUNNER_TEMP/image-build.log" 2>&1 &\necho "$!" > "$RUNNER_TEMP/image-build.pid"\n';
      return spawnSync('bash', ['-c', start + script], {
        encoding: 'utf8', timeout: 20_000, env: { ...process.env, RUNNER_TEMP: temp, BUILD: build },
      });
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  };
  const status = (code) => `echo building; sleep 0.3; echo done; echo ${code} > "$RUNNER_TEMP/image-build.status"`;
  const passed = run(status(0));
  assert.equal(passed.status, 0, passed.stderr);
  assert.match(passed.stdout, /building\ndone\n/, 'the build log is streamed');
  assert.equal(run(status(1)).status, 1);
  assert.equal(run('kill -9 $$').status, 1, 'a build killed before it wrote a status fails the step');
});

test('Renovate leaves the lockfile alone for npm overrides', () => {
  // Renovate deletes the updated packages' lockfile entries and npm never adds an overridden
  // package back (PRs 299 and 318). The lockfile is skipped only if every update on the branch
  // asks for it, so the rule needs its own group, below every rule that sets another one.
  const { packageRules } = JSON.parse(fs.readFileSync(path.join(root, 'renovate.json'), 'utf8'));
  const at = packageRules.findIndex((rule) => rule.groupSlug === 'npm-overrides');
  assert.notEqual(at, -1, 'the npm overrides group exists');
  const rule = packageRules[at];
  assert.deepEqual(rule.matchDepTypes, ['overrides']);
  assert.equal(rule.skipArtifactsUpdate, true);
  assert.equal(rule.automerge, false);
  for (const later of packageRules.slice(at + 1)) {
    assert.ok(!later.groupName && later.automerge !== true, `${later.groupName} must stay above the npm overrides rule`);
  }
});
