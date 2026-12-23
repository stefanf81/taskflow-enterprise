# ADR-001: Virtual Threads — Enabled Explicitly

**Status:** Accepted; supersedes the original platform-thread decision.

## Context

Spring Boot 4.1 provides built-in support for Virtual Threads (Project Loom). Virtual threads promise lightweight concurrency by allowing applications to spawn thousands of threads without the overhead of traditional OS/platform threads. The TaskFlow application was evaluated for virtual thread usage during its initial architecture design.

The application is database-bound, making heavy use of HikariCP connection pooling, JPA repositories, and transactional service methods. Each request typically involves one or more database queries.

## Original Decision (Now Superseded)

Virtual threads were originally **disabled**. The application used platform threads with a fixed thread pool instead.

The key concern was the interaction between virtual threads and connection pooling. With virtual threads enabled, every incoming request creates a new virtual thread. When that thread tries to acquire a connection from the HikariCP pool, it may be blocked if all connections are in use. However, the servlet container does not bound the number of virtual threads, so the application can accept an unbounded number of requests — all of which pile up waiting for a database connection. This leads to:

- Connection pool saturation under load
- Unbounded memory pressure from queued virtual threads
- Difficulty predicting application behavior under stress

Platform threads, combined with a bounded Tomcat thread pool (`server.tomcat.threads.max`), provide a natural backpressure mechanism: once the thread pool is full, the server stops accepting requests, giving the existing requests a chance to complete and release connections.

## Decision

Based on benchmarks §32 (Virtual Threads vs Platform Threads, I/O-Bound Mixed Workload) and §102 (connection pool size on PostgreSQL). *(Amended 2026-12-23: points 2 and 3 cited §33, which turned out to be invalid.)*

1. Virtual threads are explicitly enabled with `spring.threads.virtual.enabled=true`; this is an application decision, not a Spring Boot default.
2. **Throughput grows with the HikariCP pool size up to about 25 connections**: 32–37% more than with 10. A pool of 50 adds nothing measurable and has a worse p99.
3. **The original connection pool saturation concern is mitigated** by increasing `maximum-pool-size` from 10 to 25 for production PostgreSQL.
4. **The CPU-bound `/login` (BCrypt) regression is absorbed** by the read-heavy workload mix in production (70% reads, 30% writes). *(Amended 2026-11-20, BENCHMARKS §75: that holds for the mix, not for a login flood. A virtual thread keeps its carrier while it hashes, so 64 logins in flight from distinct addresses took the cached catalog to p99 1.0–1.2 s on 4 cores. BCrypt now runs on `BoundedPasswordEncoder`: cores − 1 platform threads, a bounded queue, 503 + Retry-After beyond it; catalog p99 30 ms under the same flood.)*

Because virtual-thread schedulers use daemon threads, `spring.main.keep-alive=true` is configured to keep the application alive when no other non-daemon thread is active.
