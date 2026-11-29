# CI and GitHub Actions supply chain

The workflows of this repository, the action-pinning rules and the cache rules. Carried over from
upstream `docs/agents/ci.md` (stefanf81/taskflow-enterprise) for the jobs that moved here; `§n`
references are upstream `docs/BENCHMARKS.md`.

## Workflows

| Workflow | When | What |
| --- | --- | --- |
| `react-native-ci.yml` | push to `main`, every PR, nightly, dispatch | `Mobile JavaScript` (tsc, Jest + coverage, component map, dependency tree, script tests); Android lint + debug build and iOS simulator build behind the `android-gate`/`ios-gate` aggregators (required contexts "Android build and test", "iOS simulator build"); native fingerprint report (PRs, observation only); nightly and dispatched Detox E2E on both platforms, asserted by the non-required "Mobile E2E" context (`e2e-gate`) |
| `upstream-sync.yml` | push, every PR (`Upstream contract`); weekly + dispatch (`Upstream drift`) | `npm run upstream:check`: vendored copies byte-identical to upstream at the pinned commit, mapped web paths exist upstream, the E2E image serves the pinned `api/openapi.json`. The weekly job runs `upstream:status --fail-on-drift` and writes the drift to the job summary |
| `workflow-lint.yml` | changes under `.github/`, `scripts/`, the manifests; weekly | actionlint, zizmor, Renovate config validation, the `node:test` suites of `scripts/` and `.github/scripts/` |
| `expo-maintenance.yml` | weekly | `expo install --fix/--check`, `expo-doctor`, then a PR on `maintenance/expo-sdk` |
| `security.yml` | nightly | CodeQL (JS/TS, actions; `shared/` excluded: upstream scans it), Trivy on `package-lock.json` (report-only) |
| `dependency-health-audit.yml` | after Renovate on Mondays | knip (unused dependencies) and the Renovate abandonment report into one tracking issue |
| `gitleaks.yml`, `renovate.yml`, `cleanup-pr-caches.yml`, `delete-old-caches.yml` | as upstream | secret scan, Renovate, cache hygiene |

Required checks to set in the branch ruleset of the new repository: `Mobile JavaScript`,
`Android build and test`, `iOS simulator build`, `Upstream contract`. They run unfiltered on every
pull request and decide internally whether to do work, so they never stay "Expected".

**Interim, while the app is still the `mobile` / `claude/mobile` branch of
stefanf81/taskflow-enterprise:** GitHub fires schedules and manual runs only from that repository's
default branch, whose copy of these workflows is gone. So `react-native-ci.yml`, `upstream-sync.yml`
(including the drift report), `workflow-lint.yml` and `gitleaks.yml` also run on a push to those two
branch names, and that push is their only trigger. Create the new repository *before* upstream
removes its mobile workflows, push this branch there as `main`, then drop the two names from
`on.push.branches`.

## Rules

- **GitHub Actions supply chain**: every action, GitHub-owned `actions/*` and `github/*` included,
  is pinned to a full commit SHA with a `# vX.Y.Z` version comment (in March 2026, 76 of 77
  `aquasecurity/trivy-action` tags were force-pushed to malicious commits). zizmor's
  `unpinned-uses` audit in `workflow-lint.yml` fails on a tag ref, and
  `.github/scripts/workflow-policy.test.cjs` checks it offline. Renovate's `pinDigests` rule pins a
  new action and keeps each digest current from the version comment. A justified single-line
  zizmor exception is an inline `# zizmor: ignore[<audit>]` comment (on the `run:` line for a
  finding inside a `run: |` block). Tool images are pinned as `tag@sha256:<index digest>` below a
  `# <name>-image: tracked by the dedicated regex manager` marker (`ACTIONLINT_IMAGE`,
  `ZIZMOR_IMAGE`, `RENOVATEBOT_VERSION`, the last one in both `workflow-lint.yml` and
  `renovate.yml`); `TRIVY_VERSION` carries a `# renovate:` comment instead, and the Trivy tarball is
  verified against the SHA-256 pinned in `.github/actions/install-trivy/action.yml`. Non-automerged
  groups: the Renovate image, a digest-only change of a pinned action (its tag was moved), and the
  actions that verify the E2E backend image, move it between jobs or run Renovate.
- **Job conditions**: a job that must still run when one of its `needs` was skipped starts its
  `if:` with `!cancelled()`, never `always()` (GitHub keeps an `always()` job running after the run
  was cancelled, §61). The policy test fails on any job-level `always()`. Step-level `always()` is
  kept for teardown.
- **The E2E backend is upstream's, never built here**: `e2e-backend` reads `backendImage` from
  `upstream.json`, verifies the image with `cosign verify` against upstream's
  `pushdockerimage.yml@refs/heads/main` identity, checks that its
  `org.opencontainers.image.revision` label is the pinned `revision`, and copies `/app`
  (`application.jar` + `lib/`, without the JVM-specific AOT cache) into an artifact. The Android and
  iOS jobs run it with JDK 25 through `start-backend`/`wait-backend` (default profile: in-memory H2
  with demo data, `admin`/`admin-password`). The job has `packages: read`: if the upstream package
  becomes private, grant this repository read access in the package settings. The policy test
  checks the order (verify before use) and that no job builds a backend.
- **Caches**: every `setup-node` sets `package-manager-cache: false` and none uses `cache: npm`
  (policy test). `~/.npm` is cached per lockfile by the `react-native-ci.yml` jobs; pull requests
  fall back to the newest `main` snapshot and never save. `android-e2e` keeps its own Gradle entry
  (written on `main`) with the build cache on: restoring the `android` job's entry (Debug)
  gave its Release build no task hits. Both Android builds use JDK 21 (`JAVA_VERSION`). The Detox APKs/app are cached per Expo native
  fingerprint and a hit is repacked with the commit's JavaScript (`repack-*-e2e.sh`), which is
  verified byte for byte against a native build before it is cached. `delete-old-caches.yml` drops
  caches idle for 3 days.
- **`react-native-ci.yml` manual runs and gating**: `workflow_dispatch` takes `target`
  (`all`/`native`/`e2e`) and `native_scope` (`fast`/`full`). Native builds run on the nightly, on
  dispatch, and on same-repo `renovate/*` / `maintenance/expo-sdk` pull requests that touch app
  inputs (everything but `*.md`, `docs/`, `.claude/`, `.opencode/`). The `native-fingerprint` job
  is observation only: it reports whether Expo's native fingerprint differs between a pull
  request's base and head, next to what that branch rule decided; replace the rule with it once a
  few pull requests show they agree. Both E2E jobs end with `.github/scripts/mobile-e2e-summary.sh`
  (Spring's startup time, slowest backend requests, connection leaks, iOS runner load) and stop the
  backend; a bounded authentication preflight (`mobile-e2e-backend.cjs preflight`) runs before
  Detox. The E2E results have their own context, "Mobile E2E" (`e2e-gate`; `require-job-results`:
  `skipped` passes, `failure` and `cancelled` fail). Do not make it a required check, and do not add
  the Detox jobs to the android/ios gates: contexts attach to the commit, so a manual E2E run on a
  pull request's branch would then block that PR. A red nightly run shows as a red "Mobile E2E". `changes` runs
  paths-filter on pull requests only; every other event forces the jobs by event name. There are
  no native Android unit tests (`android/` is generated by prebuild), so the Android job runs lint
  and the debug build only.
- **Security scans are report-only**: Trivy on the lockfile uploads SARIF with `exit-code: 0`;
  dependency fixes are driven by Renovate's vulnerability alerts, `npm audit` and the vendored
  patches (`vendor/README.md`), not by failing the nightly.
