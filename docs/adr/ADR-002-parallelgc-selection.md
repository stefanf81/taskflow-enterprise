# ADR-002: ParallelGC vs G1GC

**Status:** Superseded (Superseded by G1GC configuration in production and local runtime)

## Context

The Java Virtual Machine defaults to G1GC (Garbage-First Garbage Collector) since JDK 9. G1GC is a region-based, low-pause collector designed for predictable pause times.

TaskFlow was initially evaluated under ParallelGC. However, as Virtual Threads were enabled in Spring Boot 4.1 / OpenJDK 21, predictable pause times became paramount to prevent carrier thread starvation under high concurrency.

## Decision (Superseded)

**G1GC with `-XX:+UseG1GC -XX:MaxGCPauseMillis=100 -XX:+AlwaysPreTouch`** was adopted across `docker-compose.yml` and GitOps Kubernetes deployment manifests (`JAVA_TOOL_OPTIONS`).

Key factors for selecting G1GC:
1. **Low Pause Time SLA** — `-XX:MaxGCPauseMillis=100` guarantees sub-100ms GC pauses, preventing Virtual Thread carrier thread stalls.
2. **Concurrent Marking** — G1GC handles heap marking concurrently alongside Virtual Thread execution.
3. **Container Heap Sizing** — Memory limits managed via `MaxRAMPercentage=50.0` (1 GiB heap on 2 GiB container) with `AlwaysPreTouch` for eager page allocation.
   *Follow-up (BENCHMARKS.md §65):* `AlwaysPreTouch` touches only the **initial** heap, which ergonomics sets to 1/64 of RAM (40 MiB at 2560M), so the eager allocation this decision intended never happened. `docker-compose.yml` therefore also sets `-XX:InitialRAMPercentage=50.0`; the GitOps manifests must mirror it.
   *Follow-up (2026-12-19):* both `AlwaysPreTouch` and `InitialRAMPercentage=50.0` were removed from compose and the GitOps manifest. With them the production pod stayed resident at ~1.15 GiB (local ~1.4 GiB) around the clock, while the measured heap peak is ~221 MiB; the only gain was fewer GC pauses while booting (§65: 54 → 33). The heap now grows on demand up to the same `MaxRAMPercentage=50.0` ceiling, and `-XX:G1PeriodicGCInterval=300000` uncommits it after 5 idle minutes (JEP 346). The production memory request dropped from 1536Mi to 1Gi.
   *Follow-up (2026-12-21, BENCHMARKS.md §98):* production runs a 1280Mi limit (640 MiB maximum heap at the same 50%) and a 768Mi request. The ~1.15 GiB above was an estimate, not a cluster measurement.

## Consequences

### Positive
- **Predictable carrier thread latency** — sub-100ms pause target prevents tail latency spikes.
- **Concurrent GC cycles** — background collection minimizes stop-the-world pauses.

### Negative
- Higher GC metadata memory footprint (~10-15% of total RAM), accounted for by reserving 50% RAM for off-heap / Metaspace / DirectMemory.
