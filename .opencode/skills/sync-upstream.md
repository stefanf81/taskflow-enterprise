---
name: sync-upstream
description: Bring the vendored upstream contract (api/openapi.json, shared/domain, shared/schemas, shared/theme, the vendored ADRs) and the pinned E2E backend image up to date with stefanf81/taskflow-enterprise, then adapt the app. Use when upstream changed the API, a shared schema, a booking rule or a design token, when the weekly "Upstream drift" job is red, or when asked to sync, bump or re-pin upstream.
---

# Sync the upstream contract

stefanf81/taskflow-enterprise (upstream) is the source of truth. The files listed under `vendored`
in `upstream.json` are byte-identical copies of upstream at `ref`. You never edit them by hand; this
skill replaces them with upstream's bytes and adapts the app around them.

## 1. See what moved

```bash
npm run upstream:status
```

It lists, between the pinned `ref` and upstream `main`:
- **Vendored contract changed**: files this skill will replace.
- **Mapped web files changed**: web files named in `src/component-map.json`; their changes are
  features to port (skill `port-from-web`) after the sync.

Before syncing, check upstream's CI for the target commit is green (its Vitest suites and the
schema parity spec cover `shared/`, which this repository does not run).

## 2. Sync

```bash
npm run upstream:sync                       # to upstream main
npm run upstream:sync -- --ref <sha>        # to a specific upstream commit
npm run upstream:sync -- --image latest     # also re-pin the E2E backend image
```

Re-pin the image (`--image <tag>`) whenever `api/openapi.json` changed: the pinned image must have
been built from a commit with the same `api/openapi.json`, or `upstream:check` fails. If upstream
has not published an image of that commit yet, ask for one (upstream `pushdockerimage.yml`,
dispatched from `main`) instead of keeping a stale image.

Then reinstall. If a vendored `shared/*/package.json` changed (the sync output says so), `npm ci`
refuses the now-stale lockfile: run `npm install` once, which updates `package-lock.json` to match,
check it with `npm run check:dependency-tree`, and commit the lockfile with the copies. Otherwise:

```bash
npm ci
```

## 3. Adapt the app

Work from `git diff -- api shared` and the upstream commits in between:

- **New/changed DTO fields** (`shared/schemas/src/generated/api-types.ts`): `npm run lint` shows
  the type errors; update the API modules (`src/features/*/*.ts`, `src/core/*/*.ts`), screens and
  tests. Response validation stays with the shared validators in `src/api/contracts.ts`.
- **New public endpoint**: add it to `src/api/publicEndpoints.ts` (method-aware, mirrors the
  backend's `permitAll` rules) so it never carries the token and its 401 does not log out.
- **Changed rule** in `shared/domain`: the app imports it, so behaviour follows; update tests that
  pinned the old behaviour and any copy that should not exist (port a rule by using it).
- **Changed tokens** in `shared/theme`: `src/theme/colors.ts` reads them; check `__tests__/theme.test.ts`.
- **Changed ADR**: re-read it; update `docs/agents/*.md` and `AGENTS.md` if a rule here depends on it.
- **Mapped web changes**: port them with `port-from-web`, in the same pull request when they belong
  to the same upstream change.

Never "fix" a vendored file to make the app compile. If upstream's change cannot be adapted to,
stop and report it: the fix belongs upstream (or pin an older `--ref`).

## 4. Verify and commit

```bash
npm run lint:all
npm test
npm run upstream:check
```

Commit `upstream.json`, the vendored copies and the app changes together. Title the commit/PR after
the upstream change and name the upstream range, e.g.
`chore(upstream): sync to stefanf81/taskflow-enterprise@<short sha> (reschedule availability)`.
