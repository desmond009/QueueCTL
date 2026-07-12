# QueueCTL Design Decisions

## Question 1

### Which exact lines prevent two workers from claiming the same job, and why is that operation atomic across separate OS processes?

The critical function is `claimNextJob()` in `src/jobService.js`, lines 74–106. Line 75 creates the transaction. Lines 79–85 select one eligible job. Lines 91–96 change that exact job to `processing`, store its lease, and assign its worker. Line 105 runs the transaction with `claimTransaction.immediate()`.

`immediate()` starts a SQLite `BEGIN IMMEDIATE` transaction, taking the database write reservation before the SELECT. SQLite serializes that write transaction across separate database connections and separate OS processes. Therefore another worker cannot enter its own immediate claim transaction and observe the same job as available between this SELECT and UPDATE. The eligibility guard on lines 94–96 and the `changes === 1` check on lines 98–100 are additional defensive checks; the immediate transaction is the cross-process serialization mechanism.

The shell command is deliberately not inside the transaction. The claim commits first, keeping the write lock short.

## Question 2

### A worker is SIGKILLed halfway through a job. Walk step by step through recovery.

1. A worker atomically claims the job in `src/jobService.js:74–105`.
2. The job becomes `processing`.
3. `locked_at` and `worker_id` are persisted by lines 91–96.
4. The worker starts the shell command in `src/worker.js:72–73`.
5. `SIGKILL` terminates the worker immediately; signal handlers and `finally` do not run.
6. The job and stale worker registry row remain in SQLite.
7. Its last `locked_at` value eventually becomes older than the processing lease.
8. Another active worker's periodic recovery scan (`src/worker.js:52–58`) discovers it.
9. `recoverStaleJobs()` changes it to `pending`, clears the lock and owner, and makes it immediately eligible (`src/recovery.js:32–46`).
10. Recovery does not increment `attempts`, because the killed command's final result is unknown.
11. A worker can atomically claim the pending job again.
12. The command executes again and its final result is persisted.

The production constants are directly visible at `src/recovery.js:5–8`: 5-second worker heartbeat, 30-second processing lease, 5-second recovery scan, and 15-second active-worker threshold. A live worker renews its current job lease at `src/worker.js:40–50`, so a healthy long job is not recovered concurrently.

After the lease expires, the next scan adds at most approximately 5 seconds under normal scheduler timing. From the final stored lease timestamp, the practical stale-recovery bound is around 35 seconds and remains below 60 seconds.

The delivery trade-off is at-least-once, not exactly-once. If the command committed an external side effect before `SIGKILL` but QueueCTL did not persist completion, the recovered execution may repeat that side effect. Arbitrary shell-command side effects cannot be atomically committed with QueueCTL's SQLite update.

## Question 3

### Does `dlq retry` reset attempts?

Yes. `retryDeadJob()` resets `attempts` to zero and clears prior error, exit, owner, and lease fields. A manual DLQ retry represents a new operator-authorized retry cycle. Without the reset, the next failure would already satisfy `attempts >= max_retries` and return immediately to the DLQ, making manual retry of little practical value.

## Question 4

### What worker stop designs were considered and rejected?

- PID files were rejected because `SIGKILL` leaves stale files, PIDs can be reused, and coordinating several worker files is awkward.
- A Unix domain socket was rejected because it adds a separate server lifecycle, stale-socket cleanup, and platform/control-protocol complexity that this assignment does not need.
- In-memory state was rejected because `queuectl worker stop` runs in a separate CLI process and cannot see another process's memory.
- SQLite worker rows were chosen because SQLite is already required and persistent. Separate terminals can discover active heartbeats, a single update can request all active workers to stop, and stale rows are safely ignored by timestamp.

The trade-off is polling rather than instant push notification. With a 250 ms idle poll, that delay is small and the control plane stays simple.

## Question 5

### What happens if priorities are added?

SQLite persistence, the worker registry, command execution, retry logic, DLQ, heartbeats, crash recovery, leases, and job state transitions remain unchanged.

The `jobs` table gains a `priority` column, enqueue accepts and validates it, and the availability query ordering in `claimNextJob()` changes. Its current ordering at `src/jobService.js:83` is:

```sql
ORDER BY created_at ASC
```

It would become:

```sql
ORDER BY priority DESC, created_at ASC
```

The immediate transaction containing selection and the transition to `processing` remains exactly the same, so cross-process atomicity is unchanged. A supporting index including state, eligibility time, priority, and creation time may be added for queue-size performance.

## Additional configuration decisions

`max-retries` is snapshotted into each row at enqueue time. Existing jobs retain the failure limit they were accepted with. `backoff-base` is intentionally read when each failure is persisted, so changing it affects later retry schedules even for jobs already in the queue.

The extra job fields have narrow responsibilities: `next_run_at` gates retry eligibility, `locked_at` is the renewable processing lease, `worker_id` records ownership, `last_error` explains the most recent failure, and `exit_code` preserves the command result.
