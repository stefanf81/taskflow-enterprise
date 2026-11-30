#!/usr/bin/env node
/**
 * Keeps the vendored upstream contract in step with stefanf81/taskflow-enterprise, the source of
 * truth for the API (api/openapi.json), the shared packages (@taskflow/schemas, @taskflow/domain,
 * @taskflow/theme) and the web features this app ports. upstream.json pins the commit.
 *
 * Usage:
 *   node scripts/sync-upstream.mjs [--ref <sha|branch>] [--image <tag>]   refresh the copies
 *   node scripts/sync-upstream.mjs --check                                verify the copies
 *   node scripts/sync-upstream.mjs --status [--fail-on-drift]             compare with upstream
 *
 * Sync (default) fetches `--ref` (default: upstream.json `trackedBranch`), replaces every
 * `vendored` path with upstream's bytes and pins the resolved commit. `--image <tag>` also
 * re-pins the E2E backend image to that tag's current digest and revision (GHCR, anonymous for a
 * public package; GHCR_TOKEN for a private one). The generated API types live in the vendored
 * shared/schemas/src/generated/, so nothing is regenerated here: upstream generates them.
 *
 * --check fails when a vendored file differs from upstream at the pinned commit (an edit made
 * here instead of upstream), when a web path in src/component-map.json does not exist upstream,
 * or when the pinned backend image was built from a commit whose api/openapi.json differs.
 *
 * --status lists what changed upstream since the pin: vendored files (a contract or rule change
 * to sync) and the web files the component map names (a feature change to port). With
 * --fail-on-drift it exits 1 when anything moved. Writes a Markdown summary to
 * $GITHUB_STEP_SUMMARY when set.
 *
 * Options: --upstream-dir <git checkout> uses an existing clone instead of a temporary partial
 * clone (missing commits are fetched in full, so the clone stays a normal, non-shallow one).
 * UPSTREAM_URL overrides the clone URL. UPSTREAM_READ_TOKEN (contents: read on a private upstream)
 * is sent as an HTTP header to the upstream's host only, through git's GIT_CONFIG_* environment:
 * never in the URL, on git's command line or in a config file.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG = path.join(ROOT, 'upstream.json');
const require = createRequire(import.meta.url);
const { checkComponentMap, upstreamPaths } = require('./check-component-map.js');

const SHA = /^[0-9a-f]{40}$/;

function parseArgs(argv) {
  const args = { mode: 'sync', ref: undefined, image: undefined, upstreamDir: undefined, failOnDrift: false };
  // A flag's value must be present and must not be the next flag: `--ref` with its value forgotten
  // would otherwise quietly pin trackedBranch instead of the commit that was meant.
  const value = (i, flag) => {
    const v = argv[i];
    if (v === undefined || v.startsWith('--')) throw new Error(`${flag} needs a value`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--check') args.mode = 'check';
    else if (arg === '--status') args.mode = 'status';
    else if (arg === '--fail-on-drift') args.failOnDrift = true;
    else if (arg === '--ref') {
      args.ref = value(++i, arg);
      // git fetch cannot resolve an abbreviated SHA on the remote: take a full SHA or a branch.
      if (/^[0-9a-f]{4,39}$/.test(args.ref)) {
        throw new Error(`--ref ${args.ref} looks like a short SHA; pass the full 40-character SHA or a branch`);
      }
    } else if (arg === '--image') args.image = value(++i, arg);
    else if (arg === '--upstream-dir') args.upstreamDir = path.resolve(value(++i, arg));
    else if (arg === '--help' || arg === '-h') args.mode = 'help';
    else throw new Error(`unknown argument ${arg}`);
  }
  return args;
}

const readConfig = () => JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
const writeConfig = (config) => fs.writeFileSync(CONFIG, `${JSON.stringify(config, null, 2)}\n`);

function git(cwd, args, options = {}) {
  return execFileSync('git', args, {
    cwd,
    env: options.env ?? process.env,
    encoding: options.encoding ?? 'utf8',
    maxBuffer: 512 * 1024 * 1024,
    stdio: ['ignore', 'pipe', options.quiet ? 'ignore' : 'inherit'],
  });
}

/** A git repository holding the upstream commits: the given checkout or a blob-less temp clone. */
class Upstream {
  constructor(config, upstreamDir) {
    this.url = process.env.UPSTREAM_URL || `https://github.com/${config.repository}.git`;
    // Before anything is created, so a bad URL leaves no temporary clone behind.
    this.env = Upstream.gitEnv(this.url);
    this.temp = !upstreamDir;
    this.dir = upstreamDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'taskflow-upstream-'));
    if (this.temp) {
      this.git(['init', '-q']);
      this.git(['remote', 'add', 'origin', this.url]);
    }
  }

  /** Runs git in this upstream's repository, with this upstream's environment. */
  git(args, options = {}) {
    return git(this.dir, args, { ...options, env: this.env });
  }

  /** Makes `ref` (a SHA or branch) available and returns its commit SHA. */
  resolve(ref) {
    // A commit already in a given checkout is used as is; a branch is always fetched, because a
    // local branch or remote-tracking ref can be stale.
    if (!this.temp && SHA.test(ref)) {
      const local = this.tryRevParse(ref);
      if (local) return local;
    }
    // The temp clone is blob-less and shallow: trees only, and git archive/diff fetch the blobs
    // they need lazily (authenticated through this.env). A given checkout is the
    // developer's own clone: a plain fetch, so it is not made shallow or partial and needs no
    // credentials after this call.
    const shape = this.temp ? ['--depth=1', '--filter=blob:none'] : [];
    this.git(['fetch', '-q', ...shape, this.url, ref]);
    return this.git(['rev-parse', 'FETCH_HEAD^{commit}']).trim();
  }

  /** Like resolve(), but returns null when the ref cannot be fetched (e.g. force-pushed away). */
  tryResolve(ref) {
    try {
      return this.resolve(ref);
    } catch {
      return null;
    }
  }

  /**
   * The environment for this upstream's git calls. With UPSTREAM_READ_TOKEN set, it adds an
   * Authorization header for the upstream's origin only, as one more GIT_CONFIG_* entry after
   * any the caller's environment already has. The header never goes on git's command line (a
   * failed command's error message prints its arguments, and `ps` shows them) or into a config
   * file; every git call gets it, the lazy blob fetches of the partial clone included. Neither
   * secret itself reaches git or anything git starts (credential helpers, ssh, hooks): the token
   * travels only inside that header, and GHCR_TOKEN is for resolveImage().
   */
  static gitEnv(url, env = process.env) {
    const token = env.UPSTREAM_READ_TOKEN;
    const base = { ...env };
    delete base.UPSTREAM_READ_TOKEN;
    delete base.GHCR_TOKEN;
    if (!token) return base;
    if (!/^https:\/\//i.test(url)) {
      // Meant as https but mistyped (a leading space, `https:/`): stop instead of quietly
      // fetching without the token and failing later with a misleading not-found error.
      if (/^\s*https:/i.test(url)) {
        throw new Error(
          'the upstream URL (UPSTREAM_URL, or upstream.json repository) must start with exactly ' +
            '"https://": check for a leading space or a missing slash',
        );
      }
      console.warn(
        'warning: UPSTREAM_READ_TOKEN is only sent to an https:// upstream; this one is not ' +
          '(a local path, or an http:// or ssh URL), so the token is not used.',
      );
      return base;
    }
    let origin;
    try {
      origin = new URL(url).origin;
    } catch {
      // The value itself is not printed: a URL can carry credentials.
      throw new Error('the upstream URL (UPSTREAM_URL, or upstream.json repository) is not a valid https URL');
    }
    const count = base.GIT_CONFIG_COUNT || '0';
    if (!/^\d+$/.test(count)) throw new Error(`GIT_CONFIG_COUNT in the environment is not a number: ${count}`);
    const n = Number(count);
    return {
      ...base,
      GIT_CONFIG_COUNT: String(n + 1),
      [`GIT_CONFIG_KEY_${n}`]: `http.${origin}/.extraHeader`,
      [`GIT_CONFIG_VALUE_${n}`]: `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`,
    };
  }

  tryRevParse(ref) {
    try {
      return this.git(['rev-parse', '--verify', '-q', `${ref}^{commit}`], { quiet: true }).trim();
    } catch {
      return null;
    }
  }

  /** Extracts `paths` at `sha` into a fresh directory; paths missing upstream are skipped. */
  extract(sha, paths) {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'taskflow-upstream-files-'));
    const present = paths.filter((p) => this.exists(sha, p));
    if (present.length > 0) {
      const tar = this.git(['archive', '--format=tar', sha, '--', ...present], { encoding: 'buffer' });
      execFileSync('tar', ['-x', '-C', out], { input: tar });
    }
    return out;
  }

  exists(sha, file) {
    try {
      this.git(['cat-file', '-e', `${sha}:${file}`], { quiet: true });
      return true;
    } catch {
      return false;
    }
  }

  changed(from, to, paths) {
    if (paths.length === 0 || from === to) return [];
    const out = this.git(['diff', '--no-renames', '--name-status', from, to, '--', ...paths]);
    return out
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [status, file] = line.split('\t');
        return { status, file };
      });
  }

  dispose() {
    if (this.temp) fs.rmSync(this.dir, { recursive: true, force: true });
  }
}

/** Every file under `rel` (a file or directory) relative to `base`. */
function listFiles(base, rel) {
  const abs = path.join(base, rel);
  if (!fs.existsSync(abs)) return [];
  if (fs.statSync(abs).isFile()) return [rel];
  return fs
    .readdirSync(abs, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(base, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
    .filter((file) => !file.split('/').includes('node_modules'));
}

function compareTrees(expectedBase, actualBase, paths) {
  const problems = [];
  for (const rel of paths) {
    const expected = new Set(listFiles(expectedBase, rel));
    const actual = new Set(listFiles(actualBase, rel));
    if (expected.size === 0) problems.push(`${rel}: not in upstream`);
    for (const file of expected) {
      if (!actual.has(file)) problems.push(`${file}: missing here`);
      else if (!fs.readFileSync(path.join(expectedBase, file)).equals(fs.readFileSync(path.join(actualBase, file)))) {
        problems.push(`${file}: differs from upstream`);
      }
    }
    for (const file of actual) if (!expected.has(file)) problems.push(`${file}: not in upstream`);
  }
  return problems;
}

async function resolveImage(image, tag) {
  const [registry, ...rest] = image.split('/');
  const name = rest.join('/');
  if (registry !== 'ghcr.io') throw new Error(`only ghcr.io images are supported, got ${image}`);
  const fetchOk = async (url, options, what) => {
    const res = await fetch(url, options);
    if (!res.ok) throw new Error(`GHCR ${what}: HTTP ${res.status}`);
    return res;
  };
  // The registry API takes a registry token, never a PAT: exchange GHCR_TOKEN (a PAT with
  // read:packages, for a private package) at /token as `docker login` does, or ask anonymously.
  // `||`, not `??`: an unset CI secret expands to an empty string, which must fall back too.
  const pat = process.env.GHCR_TOKEN || '';
  const tokenRes = await fetchOk(
    `https://ghcr.io/token?scope=repository:${name}:pull&service=ghcr.io`,
    pat ? { headers: { Authorization: `Basic ${Buffer.from(`token:${pat}`).toString('base64')}` } } : {},
    `token for ${image}${pat ? ' (GHCR_TOKEN)' : ' (anonymous)'}`,
  );
  const token = (await tokenRes.json()).token;
  if (!token) throw new Error(`GHCR returned no token for ${image}`);
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.oci.image.index.v1+json,application/vnd.oci.image.manifest.v1+json',
  };
  const get = async (ref) => {
    const res = await fetchOk(`https://ghcr.io/v2/${name}/manifests/${ref}`, { headers }, `${image}:${ref}`);
    return { digest: res.headers.get('docker-content-digest'), body: await res.json() };
  };
  const index = await get(tag);
  let amd64 = index.body;
  if (index.body.manifests) {
    const entry = index.body.manifests.find((m) => m.platform?.os === 'linux' && m.platform?.architecture === 'amd64');
    if (!entry) throw new Error(`${image}:${tag} has no linux/amd64 image (the E2E runners need one)`);
    amd64 = (await get(entry.digest)).body;
  }
  const config = await (
    await fetchOk(
      `https://ghcr.io/v2/${name}/blobs/${amd64.config.digest}`,
      { headers: { Authorization: headers.Authorization } },
      `${image} config blob ${amd64.config.digest}`,
    )
  ).json();
  const revision = config.config?.Labels?.['org.opencontainers.image.revision'];
  if (!SHA.test(revision ?? '')) throw new Error(`${image}:${tag} has no org.opencontainers.image.revision label`);
  return { digest: index.digest, revision };
}

function summary(lines) {
  const text = `${lines.join('\n')}\n`;
  process.stdout.write(text);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
}

async function sync(config, upstream, args) {
  // Everything that talks to the network or to git runs first, so a failure (an unreachable
  // upstream, a force-pushed old pin, a bad image tag) leaves upstream.json and the copies as
  // they were.
  const target = upstream.resolve(args.ref ?? config.trackedBranch);
  const previous = config.ref;
  const previousCommit = previous === target ? target : upstream.tryResolve(previous);
  const web = previousCommit ? upstream.changed(previousCommit, target, upstreamPaths()) : null;
  const backendImage = { ...config.backendImage };
  if (args.image) {
    const { digest, revision } = await resolveImage(backendImage.image, args.image);
    Object.assign(backendImage, { tag: args.image, digest, revision });
  }
  const imageDrift = imageContractDrift(backendImage, target, upstream);
  const extracted = upstream.extract(target, config.vendored);
  const before = compareTrees(extracted, ROOT, config.vendored);

  for (const rel of config.vendored) {
    fs.rmSync(path.join(ROOT, rel), { recursive: true, force: true });
    const source = path.join(extracted, rel);
    if (fs.existsSync(source)) fs.cpSync(source, path.join(ROOT, rel), { recursive: true });
    else console.warn(`warning: ${rel} no longer exists upstream; remove it from upstream.json`);
  }
  fs.rmSync(extracted, { recursive: true, force: true });
  config.ref = target;
  config.backendImage = backendImage;
  writeConfig(config);

  console.log(`Pinned ${config.repository}@${target} (was ${previous}).`);
  console.log(before.length === 0 ? 'Vendored files unchanged.' : `Updated:\n  ${before.join('\n  ')}`);
  if (web === null) {
    console.warn(`warning: the previous pin ${previous} is no longer fetchable; check the mapped web files by hand.`);
  } else if (web.length > 0) {
    console.log(`Web files in the component map changed upstream (port them, see the port-from-web skill):`);
    for (const { status, file } of web) console.log(`  ${status} ${file}`);
  }
  if (imageDrift) console.warn(`warning: ${imageDrift}`);
  // `npm ci` refuses a lockfile that no longer matches a workspace manifest, so a changed
  // shared/*/package.json needs `npm install` (which updates package-lock.json) first.
  const manifestChanged = before.some((line) => /^shared\/[^/]+\/package\.json:/.test(line));
  console.log(
    manifestChanged
      ? 'Next: a shared package.json changed, so run npm install (it updates package-lock.json), then ' +
          'npm run lint:all and npm test, and commit upstream.json, the copies and package-lock.json.'
      : 'Next: npm ci, npm run lint:all, npm test, then commit upstream.json with the copies.',
  );
}

function imageContractDrift({ revision, image, digest }, ref, upstream) {
  upstream.resolve(revision);
  const diff = upstream.changed(revision, ref, ['api/openapi.json']);
  return diff.length > 0
    ? `${image}@${digest} was built from ${revision}, whose api/openapi.json differs from the pinned ` +
        `${ref}; publish a newer image upstream and re-pin with --image <tag>.`
    : null;
}

function check(config, upstream) {
  const pinned = upstream.resolve(config.ref);
  if (pinned !== config.ref) throw new Error(`upstream.json ref ${config.ref} resolved to ${pinned}`);
  const extracted = upstream.extract(pinned, [...config.vendored, ...upstreamPaths()]);
  const problems = compareTrees(extracted, ROOT, config.vendored);
  problems.push(...checkComponentMap({ upstreamDir: extracted }).problems);
  fs.rmSync(extracted, { recursive: true, force: true });
  const imageDrift = imageContractDrift(config.backendImage, pinned, upstream);
  if (imageDrift) problems.push(imageDrift);
  if (problems.length > 0) {
    for (const line of problems) console.error(line);
    console.error(
      `${problems.length} problem(s). Vendored files are read-only copies of ${config.repository}@${pinned}: ` +
        'make the change upstream, then run `npm run upstream:sync`.',
    );
    // exitCode, not process.exit(): main()'s finally must still remove the temporary clone.
    process.exitCode = 1;
    return;
  }
  console.log(`Vendored files match ${config.repository}@${pinned} (${config.vendored.length} paths).`);
}

function status(config, upstream, args) {
  const pinned = upstream.resolve(config.ref);
  const head = upstream.resolve(config.trackedBranch);
  const contract = upstream.changed(pinned, head, config.vendored);
  const web = upstream.changed(pinned, head, upstreamPaths());
  const lines = [`### Upstream ${config.repository}`, '', `- Pinned: \`${pinned}\``, `- \`${config.trackedBranch}\`: \`${head}\``];
  if (contract.length === 0 && web.length === 0) {
    lines.push('', 'Up to date: nothing this app consumes or ports changed upstream.');
  }
  if (contract.length > 0) {
    lines.push('', '**Vendored contract changed** (run `npm run upstream:sync`):', '');
    for (const { status: s, file } of contract) lines.push(`- \`${s}\` ${file}`);
  }
  if (web.length > 0) {
    lines.push('', '**Mapped web files changed** (port with the port-from-web skill):', '');
    for (const { status: s, file } of web) lines.push(`- \`${s}\` ${file}`);
  }
  summary(lines);
  if (args.failOnDrift && contract.length + web.length > 0) process.exitCode = 1; // finally still cleans up
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.mode === 'help') {
    console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0]);
    return;
  }
  const config = readConfig();
  if (!SHA.test(config.ref)) throw new Error('upstream.json ref must be a full commit SHA');
  const upstream = new Upstream(config, args.upstreamDir);
  try {
    if (args.mode === 'check') check(config, upstream);
    else if (args.mode === 'status') status(config, upstream, args);
    else await sync(config, upstream, args);
  } finally {
    upstream.dispose();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
