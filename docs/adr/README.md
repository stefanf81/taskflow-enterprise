# Architecture Decision Records (ADRs)

This directory records architectural decisions made during the development of TaskFlow. Each ADR describes a significant decision, the context in which it was made, and the consequences.

## Index

| ID | Title | Status |
|----|-------|--------|
| [ADR-001](ADR-001-virtual-threads-enabled.md) | Virtual Threads — Enabled Explicitly | Accepted |
| [ADR-002](ADR-002-parallelgc-selection.md) | ParallelGC vs G1GC | Superseded (by G1GC in production) |
| [ADR-003](ADR-003-denormalized-customer-name.md) | Denormalized Customer Name | Accepted |
| [ADR-004](ADR-004-redis-for-caching.md) | Redis for Distributed Caching | Accepted |
| [ADR-005](ADR-005-jwt-httponly-cookie.md) | JWT in HttpOnly Cookie | Accepted |
| [ADR-006](ADR-006-react-native-expo-mobile-migration.md) | Migration to React Native & Expo Mobile (the app now lives in its own repository) | Accepted |
| [ADR-007](ADR-007-mobile-bearer-authentication.md) | Dedicated Mobile Bearer Authentication | Accepted |
| [ADR-008](ADR-008-openapi-contract-baseline.md) | Reviewed OpenAPI Contract Baseline | Accepted |
| [ADR-009](ADR-009-admin-appointment-sse.md) | Admin Appointment Updates via Server-Sent Events | Accepted |
| [ADR-010](ADR-010-bounded-async-executor.md) | Bounded Async Executor | Accepted |
| [ADR-011](ADR-011-reference-data-caching.md) | Reference Data Caching (Barbers & Services) | Accepted |
| [ADR-012](ADR-012-lua-rate-limiter.md) | Lua-Atomic Rate Limiter | Accepted |
| [ADR-013](ADR-013-partial-slot-index.md) | Partial Unique Slot Index (Anti Double-Booking) | Accepted |
| [ADR-014](ADR-014-resolve-no-preference-at-booking.md) | Resolve "No Preference" Bookings to a Concrete Barber | Accepted |
| [ADR-015](ADR-015-bind-idempotency-replay.md) | Bind Idempotency-Key Replays to the Original Request | Accepted |
| [ADR-016](ADR-016-glibc-ubuntu-base-and-malloc-arena.md) | glibc Allocator Tuning on Ubuntu Base (MALLOC_ARENA_MAX) | Accepted |
| [ADR-017](ADR-017-full-app-cds-training-and-image-slimming.md) | Full-App CDS Training and Production Image Slimming | Accepted |
| [ADR-018](ADR-018-redis-fail-open.md) | Fail Open When Redis Is Slow or Down | Accepted |
| [ADR-019](ADR-019-zod-mini-shared-schemas.md) | `zod/mini` for the Shared Schemas | Accepted |
| [ADR-020](ADR-020-java-25-and-aot-cache.md) | Java 25 LTS with an AOT Cache Instead of the CDS Archive | Candidate accepted; production risk approval pending |
| [ADR-021](ADR-021-service-worker-scope.md) | Service Worker for the Web App — Scope and Recommendation | Proposed (recommendation: do not adopt yet) |
| [ADR-022](ADR-022-enforced-module-boundaries.md) | Enforced Module Boundaries (Spring Modulith) | Accepted |
| [ADR-023](ADR-023-rotating-refresh-sessions.md) | Rotating Refresh Sessions for Web and Mobile | Accepted |
| [ADR-024](ADR-024-java-27-evaluation.md) | Java 27 Evaluated, Not Adopted | Not adopted (virtual-thread scheduling regression; BENCHMARKS.md §86–§87) |
| [ADR-025](ADR-025-email-verification-for-customer-accounts.md) | Email Verification Before a Customer Account Sees Its Bookings | Accepted (issue #215) |
