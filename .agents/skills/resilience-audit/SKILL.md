---
name: resilience-audit
description: Use when building or reviewing networking, offline sync, local databases, caching, background jobs, or cross-platform state persistence.
---

# Resilience & Data Integrity Audit

Review the target code against these failure modes and fix gaps:

1. **Timeouts & Cancellation:** Every HTTP/IPC/DB call has an explicit timeout and respects abort/unmount signals.
2. **Retry Safety:** Retries are bounded, use exponential backoff + jitter, and only retry idempotent operations.
3. **Backpressure & Limits:** Queues, caches, and batch payloads have explicit size caps (no unbounded in-memory arrays).
4. **Schema Evolution:** Local storage / SQLite / IndexedDB schemas are versioned with forward-safe migrations and graceful fallback on corrupt local state.
5. **Concurrency & Sync:** Protect shared writes against race conditions (optimistic locking, last-write-wins with monotonic timestamps, or explicit conflict resolution).
6. **Observability:** Log structured errors at boundaries with enough context to reproduce (operation, platform, sanitized input) without leaking secrets or PII.
