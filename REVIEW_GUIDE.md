# QueueCTL Live Review Guide

## A 10-minute architecture explanation

**Minute 0–1: goal and data model.** QueueCTL is a CLI queue for shell commands. SQLite persists jobs through five states. `next_run_at` schedules retries, while `locked_at` and `worker_id` represent processing ownership.

**Minute 1–2: process model.** `queuectl worker start --count N` stays in the foreground. `workerManager.js` forks N real Node.js processes and waits for them. Each worker opens its own SQLite connection, which is why the concurrency design must work between processes rather than rely on JavaScript memory.

**Minute 2–4: atomic claim.** Open `claimNextJob()` in `jobService.js`. The SELECT and UPDATE are inside a better-sqlite3 transaction invoked with `.immediate()`. `BEGIN IMMEDIATE` obtains SQLite's write reservation before selecting. Competing worker connections serialize here, so they cannot both claim the same available row. The transaction ends before command execution.

**Minute 4–5: execution and results.** A worker spawns the command with `shell: true`, captures bounded stdout/stderr, awaits `close`, and immediately persists success or failure. Success clears ownership and is terminal. A failure increments `attempts` exactly once.

**Minute 5–6: retries and DLQ.** A retryable failure schedules `next_run_at = now + backoff_base^attempts`. The claim query ignores it until due. At `attempts >= max_retries`, it becomes `dead`. Manual DLQ retry resets attempts because an operator is authorizing a new cycle.

**Minute 6–8: crash recovery.** A live worker renews both its registry heartbeat and current job lease every 5 seconds. Recovery scans every 5 seconds, including while commands run. After `SIGKILL`, no cleanup occurs; once the last lease is older than 30 seconds, another worker returns the job to pending without incrementing attempts. It may execute twice around a crash, so delivery is at-least-once.

**Minute 8–9: shutdown.** Workers store heartbeat and stop state in SQLite. A CLI in another terminal sets `stop_requested`. A worker checks between jobs, finishes any current command, persists its result, unregisters, and exits. The manager's signal handlers request the same graceful behavior and wait for children.

**Minute 9–10: persistence and tests.** WAL mode permits readers alongside the short writer transaction, and `busy_timeout` handles brief contention. Integration tests drive the actual CLI, fork multiple workers, send a real `SIGKILL`, verify recovery, and use a separate home directory per test.

## 15 likely questions and short answers

1. **Why SQLite?** It gives durable state, transactions across processes, and a control plane without operating another service.
2. **What stops duplicate live claims?** The eligible SELECT and processing UPDATE execute inside one `BEGIN IMMEDIATE` transaction.
3. **Why not keep the transaction open while the command runs?** That would block every other writer for the whole command duration.
4. **Is execution exactly once?** No. Claims are exclusive while leases are live, but crash recovery is at-least-once for external side effects.
5. **Why renew `locked_at`?** A healthy command can run longer than 30 seconds; renewal prevents another worker from treating it as abandoned.
6. **Why does crash recovery not increment attempts?** The process died before QueueCTL learned a final exit result.
7. **When does a job enter the DLQ?** On the failed execution that makes `attempts >= max_retries`.
8. **Why is the first delay `base^1`?** Attempts is incremented first, so the documented default sequence is 2, then 4 seconds.
9. **Why snapshot max retries?** A job keeps the retry contract in effect when it was accepted.
10. **Why is backoff base not snapshotted?** It is an operational tuning value applied when future failures are scheduled.
11. **Why SQLite rows for stop requests?** Separate terminals share SQLite; memory does not, and PID/socket approaches add stale-resource problems.
12. **What if a worker is killed after the side effect but before completion?** Recovery runs the command again, so side-effecting commands should be idempotent.
13. **Why WAL mode?** Readers can continue while a writer commits short state transitions, improving CLI/worker coexistence.
14. **What does `busy_timeout` do?** A process waits briefly for SQLite contention instead of immediately failing with `SQLITE_BUSY`.
15. **How was cross-process safety tested?** The tests start four forked worker processes, enqueue 20 jobs, and require every exclusive marker and completed row exactly once.

## Three realistic live changes

### 1. Add priorities

Modify the schema in `src/db.js` to add `priority`, validate/store it in `enqueueJob()` in `src/jobService.js`, and change the claim ordering to `priority DESC, created_at ASC`. Add a test in `test/concurrency.test.js` or a small new priority test. The immediate transaction does not change.

### 2. Add a `config get` command

Reuse `getConfig()` from `src/config.js`. Add `config get <key>` beside the existing config command in `src/cli.js`, validate the same allowed keys, and print only the stored value. Add CLI assertions to a test file.

### 3. Add a per-job timeout

Accept an optional positive timeout at enqueue in `src/jobService.js` and add a column in `src/db.js`. In `executeCommand()`, start a timer, send `SIGTERM` to the command when expired, and persist a clear timeout error. Thread the value from `worker.js` into execution and test both a timely command and a timed-out command. Explain how child-process trees should be signaled on the target platform.
