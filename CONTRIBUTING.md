# Contributing to TaskFlow Mobile

This repository is the React Native / Expo client of TaskFlow. The backend and the web app in
[stefanf81/taskflow-enterprise](https://github.com/stefanf81/taskflow-enterprise) ("upstream") are
the source of truth for the API, the booking rules, the design tokens and the features; see
[docs/agents/contracts.md](docs/agents/contracts.md) before changing anything that talks to the
backend.

## Setup

```bash
npm ci                 # the app plus the vendored shared/* workspaces, one lockfile
cp .env.example .env   # EXPO_PUBLIC_API_URL, see development-set.md
npm run backend:start  # the pinned upstream backend image on localhost:8080 (Docker)
npm start
```

Node and npm versions come from `.nvmrc` and `package.json` `packageManager`. Native builds,
simulators and EAS are described in [development-set.md](development-set.md), Detox in
[e2e/README.md](e2e/README.md).

## Checks

```bash
npm run lint            # tsc for the app and the tests
npm test                # node:test security suites + Jest
npm run lint:all        # lint + component map + dependency tree
npm run test:scripts    # node:test suites of scripts/ and .github/scripts/
npm run upstream:check  # vendored copies still byte-identical to upstream at the pin
```

## Changes that start upstream

`api/openapi.json`, `shared/**` and the vendored ADRs in `docs/adr/` are read-only copies of
upstream at the commit in `upstream.json`. A change to the API, a schema, a booking rule or a
design token is made and merged upstream first, then brought here with `npm run upstream:sync`
(see [docs/agents/contracts.md](docs/agents/contracts.md)). A feature is ported from the web app
(the `port-from-web` skill). The `Upstream contract` check fails a pull request that edits a copy.

## JavaScript dependencies

`overrides` and `allowScripts` live in the root `package.json`. A package that a tool consumes as a
peer (`test-renderer` for React Native Testing Library) is pinned exactly in `devDependencies`;
`test/security/test-renderer-resolution.test.cjs` checks it.

`npm run check:dependency-tree` (part of `lint:all`, run by CI after every install) reads
`npm ls --all` and fails when a package resolves a dependency outside its declared range;
`legacy-peer-deps` (Expo needs it) hides peer conflicts otherwise. It also checks that every
lockfile entry has a `resolved` URL on `https://registry.npmjs.org/` (or a `file:vendor/*.tgz`
patch) and an `integrity` hash. Regenerate the lockfile with `npm install`; never hand-edit or
merge it. Security patches without an upstream release are vendored in `vendor/`
([vendor/README.md](vendor/README.md)).

Security overrides that cross a major are keyed by the vulnerable line only (`"minimatch@^9"`,
`"glob@^10"`, …), so older lines with a different API keep their versions;
`test/security/minimatch.test.cjs` fails if an installed copy below 11.0.1 ships the vulnerable
code.

### Dependency updates

Renovate opens update PRs; do not push to a Renovate branch. Patch, pin and digest updates
automerge after the required checks pass and a 3-day release soak; minor, major and lock-file
maintenance updates need review; security fixes skip the soak. New versions you add by hand also
age 3 days first. Renovate does not touch `shared/` (it moves with upstream).

Renovate excludes the direct Expo, React, React Native and native test dependencies. Add an
Expo-compatible native module with `npx expo install <package>`. For an Expo SDK upgrade, pick the
`expo` version, then:

```bash
npx expo install --fix
npx expo install --check
npx expo-doctor
```

Commit `package.json` and `package-lock.json` together and run the test and native build suites
(`react-native-ci.yml` dispatch with `target: all`).

## Branches & PRs

- Main branch: `main`; feature branches from `main`.
- Required checks: `Mobile JavaScript`, `Android build and test`, `iOS simulator build`,
  `Upstream contract` ([docs/agents/ci.md](docs/agents/ci.md)).
- Prettier is not run in bulk (no `.prettierrc`): follow the existing style, single quotes.
