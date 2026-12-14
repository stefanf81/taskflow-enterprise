# Handoff: Java 25 JVM-configuration benchmark on the production host

## Goal

Run one interleaved benchmark on the **production hardware (AMD Ryzen 5 7430U, Zen 3, native linux/amd64)**
to decide whether two Java 25 JVM changes are worth adopting, and to close ADR-020's open
"native amd64" pre-production gate. Record results; do **not** change production config on your own.

Repository: `stefanf81/taskflow-enterprise`. Read `AGENTS.md` first (repo rules), then:
- `docs/BENCHMARKS.md` §87 ("Java 27's Features, Applied to Java 25") — the candidates and the earlier numbers
- `docs/BENCHMARKS.md` §62 — Java 25 adoption and the pre-production checklist
- `docs/adr/ADR-020-java-25-and-aot-cache.md` — decisions 4 and 6 (compact object headers vs the AOT cache)
- `docs/agents/infrastructure.md` — why JVM sizing lives in `JAVA_TOOL_OPTIONS`, not the image

## Background (already established — don't re-derive)

- Backend: Spring Boot 4.2, Java 25 (Temurin `eclipse-temurin:25-jre-resolute`, digest-pinned in `Dockerfile` `ARG JAVA_IMAGE`),
  G1, virtual threads, AOT cache trained at image build time (`cds-training` stage).
- Already measured and settled, do not re-run: GC choice (ADR-002, §30, §35), CDS vs AOT cache (§56, §62), Java 27 (rejected, ADR-024).
- §87 (on a Granite Rapids Xeon, not production hardware) found on Java 25:
  - **G1 heap-sizing flags** `-XX:MinHeapFreeRatio=0 -XX:MaxHeapFreeRatio=100 -XX:GCTimeRatio=24`:
    +1 to +7% req/s, p99 −4 to −9%, GC pauses −70 to −80%, but **≈ +550 MiB RSS** (heap stays committed).
  - **Compact object headers** `-XX:+UseCompactObjectHeaders`: −7 to −9% allocation per request, throughput/p99 unchanged within noise.
  - Both combined: best `/auth/me` (+5.6%, p99 −11%).
  - Confidence modest: up to 15% spread between rounds. §87 explicitly asks for confirmation on the Ryzen before adopting.
- Production runs a **2 GiB container limit** with `MaxRAMPercentage=50` (1 GiB heap); the heap-sizing flags are
  expected to put RSS at ~1.4–1.5 GiB there. Whether that leaves enough off-heap headroom is the key risk to check.

## Variants to compare (3, interleaved)

| Label | Image | Extra JVM options |
| --- | --- | --- |
| `base` | current `prod` image | none |
| `heap` | current `prod` image | `-XX:MinHeapFreeRatio=0 -XX:MaxHeapFreeRatio=100 -XX:GCTimeRatio=24` |
| `heap-coh` | **compact-headers** `prod` image | the same three heap flags |

Optional 4th: `coh` (compact-headers image, no extra flags), if time allows.

### Hard rule for compact object headers

`-XX:+UseCompactObjectHeaders` changes object layout. It must be in **all four** places of the `Dockerfile` together,
or the AOT cache is silently disabled (and the `-XX:AOTMode=on` validation boots fail):
1. the `cds-training` training `RUN` (`java -XX:+UseG1GC -XX:AOTCacheOutput=...`, ~line 91)
2. the `prod` target validation `RUN` (`-XX:AOTMode=on`, ~line 244)
3. the `local` target validation `RUN` (~line 271)
4. the shared `runtime` stage `CMD` (~line 187)

**Never** pass it only via `JAVA_TOOL_OPTIONS` / the script's extra options. Make this edit on a throwaway local branch
just to build the `heap-coh` image; do not commit it.

## Steps

1. Clone, and get the harness (it is **not** on `main`; it lives on branch `claude/java27-runtime-only`):
   ```bash
   git fetch origin claude/java27-runtime-only
   git show FETCH_HEAD:scripts/benchmark-jdk-runtime.sh > scripts/benchmark-jdk-runtime.sh
   chmod +x scripts/benchmark-jdk-runtime.sh
   ```
   Read its header: it needs Docker, `jq`, `openssl`, `curl`, and a **static** `hey`
   (`CGO_ENABLED=0 go install github.com/rakyll/hey@v0.1.5`). It boots one PostgreSQL + Redis from the
   `docker-compose.yml` images, a fresh backend container per sample, pins the backend to `APP_CPUS`, reads the base
   `JAVA_TOOL_OPTIONS` from `docker-compose.yml`, and appends each variant's extra options.
2. Sanity check the build first: `./gradlew build` (JDK 25; Docker needed for the PostgreSQL tests).
3. Build the images natively on the Ryzen (no emulation):
   ```bash
   docker build --target prod -t taskflow-backend:base .
   # then, on a throwaway branch with the 4 compact-header edits:
   docker build --target prod -t taskflow-backend:coh .
   ```
   Confirm the AOT cache works in both: the build's `-XX:AOTMode=on` step must pass, and at runtime
   `-Xlog:aot=info` / `-Xshare` output should show the cache in use.
4. Match production as closely as possible. Production uses a 2 GiB limit (compose uses 2560m) and
   2 active processors. Ask the user for the production `JAVA_TOOL_OPTIONS` (in the separate GitOps repo
   `homelab/TF/gitops/apps/taskflow/backend.yaml`) and note any difference from `docker-compose.yml`.
   The Ryzen 5 7430U has 6 cores / 12 threads: give the backend 2 cores, keep load generator / DB / Redis on others.
5. Run (stop other workloads on the host first; if this host also serves production, ask before running):
   ```bash
   VARIANTS="base|taskflow-backend:base|;heap|taskflow-backend:base|-XX:MinHeapFreeRatio=0 -XX:MaxHeapFreeRatio=100 -XX:GCTimeRatio=24;heap-coh|taskflow-backend:coh|-XX:MinHeapFreeRatio=0 -XX:MaxHeapFreeRatio=100 -XX:GCTimeRatio=24" \
   ROUNDS=5 MEMORY=2g APP_CPUS=0,1 SIDE_CPUS=2,3,4,5 \
     scripts/benchmark-jdk-runtime.sh
   ```
   Check that `APP_CPUS` / `SIDE_CPUS` don't put SMT siblings of the same physical core in both groups (`lscpu -e`).
6. Also run the **§62 gate** on this hardware: the authenticated path from §58 (see §58/§62 in BENCHMARKS.md)
   with `base`, so the Java 25 decision finally has a native amd64 throughput result.

## What to report

Per variant (mean of rounds, plus min–max spread): req/s and p50/p95/p99 for `/api/v1/catalog`,
`/api/v1/barbers`, `/api/v1/auth/me`; GC pause count and total pause time per 1,000 requests; allocation per request;
**process RSS (VmRSS/VmHWM) vs the 2 GiB limit**; heap committed under load; startup time.

Decision criteria:
- Adopt the heap flags only if the gain holds across most rounds **and** peak RSS leaves clear headroom under 2 GiB
  (direct memory 256m + metaspace 256m + code cache + thread stacks). If headroom is tight, say so; the alternative is
  raising the limit, which is the user's call.
- Adopt compact headers only if `heap-coh` beats `heap` beyond the round-to-round spread.
- A difference smaller than the spread is "no difference", not a win.

## If results justify a change (only with the user's go-ahead)

- Heap flags → append to `JAVA_TOOL_OPTIONS` in `docker-compose.yml`; the production change goes in the GitOps repo
  (not this one). Never put sizing/GC behaviour in the image `CMD`.
- Compact headers → the 4 Dockerfile places above, plus `ContainerImageBenchmarkTest` / container guards
  (`./gradlew containerConfigTest`) and an ADR-020 update (decision 4).
- Write the results as a new `docs/BENCHMARKS.md` section (next free §, with date, host, method, tables, confidence)
  following §87's format, and update ADR-020's status for the amd64 gate.
- Repo rules: `./gradlew spotlessApply` before committing Java; pin GitHub actions to SHAs; keep `AGENTS.md` short.
