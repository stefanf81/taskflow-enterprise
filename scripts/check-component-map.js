#!/usr/bin/env node
/**
 * Fails when a path listed in src/component-map.json no longer exists.
 *
 * The map tells humans and agents which upstream web files (stefanf81/taskflow-enterprise, the
 * source of truth) and which mobile files implement the same feature, so a moved file must be
 * reflected there. Local paths (src/…, shared/…) are always checked. `frontend/…` paths live in
 * the upstream repository: they are checked only when an upstream checkout is given, which
 * `npm run upstream:check` (scripts/sync-upstream.mjs --check) does at the pinned commit.
 *
 * Usage: node scripts/check-component-map.js [--upstream <dir>]
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const MAP = 'src/component-map.json';
const PATH_LIKE = /^[A-Za-z0-9_.@-][^\s:]*\/[^\s:]*\.[A-Za-z0-9]+$/;
const UPSTREAM_PREFIX = 'frontend/';

function collectPaths(value, found = []) {
  if (typeof value === 'string') {
    if (PATH_LIKE.test(value)) found.push(value);
  } else if (Array.isArray(value)) {
    value.forEach((item) => collectPaths(item, found));
  } else if (value && typeof value === 'object') {
    Object.values(value).forEach((item) => collectPaths(item, found));
  }
  return found;
}

function checkComponentMap({ upstreamDir } = {}) {
  const parsed = JSON.parse(fs.readFileSync(path.join(ROOT, MAP), 'utf8'));
  const problems = [];
  let checked = 0;
  let skipped = 0;
  for (const file of new Set(collectPaths(parsed))) {
    const upstream = file.startsWith(UPSTREAM_PREFIX);
    if (upstream && !upstreamDir) {
      skipped += 1;
      continue;
    }
    checked += 1;
    const base = upstream ? upstreamDir : ROOT;
    if (!fs.existsSync(path.join(base, file))) {
      problems.push(`${MAP}: ${upstream ? 'upstream ' : ''}${file} does not exist`);
    }
  }
  return { problems, checked, skipped };
}

/** Upstream paths the map names, for a sparse checkout. */
function upstreamPaths() {
  const parsed = JSON.parse(fs.readFileSync(path.join(ROOT, MAP), 'utf8'));
  return [...new Set(collectPaths(parsed))].filter((file) => file.startsWith(UPSTREAM_PREFIX));
}

module.exports = { checkComponentMap, upstreamPaths, collectPaths };

if (require.main === module) {
  const flag = process.argv.indexOf('--upstream');
  const upstreamDir = flag >= 0 ? path.resolve(process.argv[flag + 1]) : undefined;
  const { problems, checked, skipped } = checkComponentMap({ upstreamDir });
  for (const line of problems) console.error(line);
  if (problems.length > 0) {
    console.error(`${problems.length} path(s) in the component map do not exist.`);
    process.exit(1);
  }
  const note = skipped > 0 ? `; ${skipped} upstream web paths not checked (no --upstream)` : '';
  console.log(`Component map is consistent (${checked} paths checked${note}).`);
}
