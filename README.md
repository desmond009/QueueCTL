# QueueCTL

## Overview

QueueCTL is a small, persistent background-job queue controlled entirely through a CLI. Jobs are shell commands stored in SQLite. A foreground manager starts one or more separate worker processes that claim and execute jobs.

## Features

- Persistent `pending`, `processing`, `completed`, `failed`, and `dead` job states
- Multiple real OS worker processes
- Atomic cross-process job claiming
- Configurable retries with exponential backoff
- Dead Letter Queue (DLQ) and manual retry
- Graceful cross-terminal stop, `SIGINT`, and `SIGTERM`
- Lease renewal and recovery after uncatchable crashes such as `SIGKILL`
- SQLite WAL mode and a persistent worker registry

## Requirements

- Node.js 20 or newer
- npm
- A platform on which Node.js can build or install `better-sqlite3`

## Installation

```sh
npm install
npm link
```

`npm link` makes the `queuectl` executable available on the current machine. Every command can also be run as `node src/cli.js ...` from the project directory.

## Quick Start

Terminal 1:

```sh
queuectl enqueue '{"id":"job1","command":"echo Hello"}'
queuectl worker start --count 2
```

Terminal 2:

```sh
queuectl status
queuectl list --state completed
queuectl worker stop
```

`worker start` stays in the foreground until all child workers have stopped.

## CLI Commands

```sh
queuectl enqueue '{"id":"job1","command":"sleep 2"}'
queuectl worker start --count 3
queuectl worker stop
queuectl status
queuectl list --state pending
queuectl list --state pending --json
queuectl dlq list
queuectl dlq retry job1
queuectl config set max-retries 3
queuectl config set backoff-base 2
```

`list --json` writes only a JSON array to stdout. Errors are written to stderr.

## Job Lifecycle

An enqueued job starts as `pending`. A worker atomically moves an eligible job to `processing`. Exit code zero moves it to `completed`. A non-zero exit moves it to `failed` with a future `next_run_at`, or to `dead` when its failed-attempt limit is reached. An operator can move a dead job back to `pending` with `dlq retry`.

Each job contains the required model fields and these internal fields:

- `next_run_at`: earliest time a pending or failed job is eligible
- `locked_at`: timestamp of the renewable processing lease
- `worker_id`: worker that currently owns a processing job
- `last_error`: captured stderr or execution failure summary
- `exit_code`: most recently observed command exit code

## Architecture

The CLI opens `.queuectl/queuectl.db` for short commands. The worker manager forks the requested number of `worker.js` processes and waits for them. Each worker has its own SQLite connection, registry row, heartbeat, recovery timer, and simple claim/execute/persist loop. SQLite is both the durable job store and the cross-terminal worker control plane.

## Atomic Job Claiming

`claimNextJob()` opens an immediate SQLite write transaction, selects the oldest eligible job, and changes that same job to `processing` before committing. SQLite allows only one writer to hold that transaction lock, even when connections belong to different OS processes. An in-memory mutex is neither used nor needed.

The transaction is intentionally short: it contains only the availability query and state transition. Shell execution happens after the transaction commits.

## Retry and Exponential Backoff

`attempts` counts completed failed executions; a crash with an unknown result is not counted. For base `b`, failed attempt `n` waits `b^n` seconds. With the defaults, attempt 1 waits 2 seconds and attempt 2 waits 4 seconds. When `attempts >= max_retries`, the job becomes `dead` without another scheduled retry.

Worker output is captured up to 1 MiB per stdout/stderr stream so an unexpectedly noisy command cannot grow the worker's memory without a bound.

## Dead Letter Queue

`queuectl dlq list` displays dead jobs. `queuectl dlq retry <id>` accepts only a dead job and resets it to `pending`, with `attempts = 0` and cleared lock/error/exit fields. This starts a new operator-authorized retry cycle.

## Worker Management

Workers register their ID, PID, start time, heartbeat, and stop flag in SQLite. `worker stop` marks currently active rows from another CLI process. A worker checks its flag between jobs: an idle worker exits promptly, while a busy worker persists the current result before unregistering and exiting.

The manager handles `SIGINT` and `SIGTERM` by signaling its workers and then waiting. Worker signal handlers only set a shutdown flag; they do not call `process.exit()` during a command.

## Crash Recovery

A processing job holds a 30-second lease in `locked_at`. A live worker renews its current job lease with its 5-second heartbeat. Every worker also scans every 5 seconds, including while it is executing a command. A lease older than 30 seconds is considered abandoned and is atomically returned to `pending` without incrementing `attempts`.

With the default 30-second lease and 5-second scan, recovery normally occurs no later than roughly 35 seconds after the last stored lease timestamp, below the 60-second requirement. `SIGKILL` does not need or run cleanup code.

## Delivery Semantics

QueueCTL provides at-least-once delivery after crash recovery. Atomic claiming prevents two live workers from simultaneously claiming the same valid lease. It cannot guarantee exactly-once execution for an arbitrary shell command: a command might create an external side effect just before its worker dies, but before QueueCTL stores completion. Retried commands should therefore be idempotent when external side effects matter.

## Configuration Semantics

Defaults are persisted on first database initialization:

- `max-retries = 3`, a positive integer
- `backoff-base = 2`, a number greater than 1

`max-retries` is copied into `jobs.max_retries` at enqueue time, so a change affects only future jobs. This makes the retry contract of an existing job stable. `backoff-base` is read when a failure is persisted, so a change affects future retry calculations, including an already-enqueued job's later failures.

## Persistence

The default database is `<current working directory>/.queuectl/queuectl.db`. The directory is created automatically. SQLite uses WAL mode, a 5-second busy timeout, short synchronous transactions, and indexes for availability and stale-lease scans. Jobs and config survive CLI and worker restarts.

For isolated development or tests, `QUEUECTL_HOME=/some/directory` changes the database directory. This is an internal helper, not a required user-facing setting.

## Testing

```sh
npm test
```

The integration tests drive the real CLI and cover a successful job, retries/DLQ, four-worker contention, an actual `SIGKILL` followed by stale-lease recovery, persistence, DLQ reset, and graceful cross-terminal stop. Crash tests use shorter lease values through internal environment overrides so the production defaults remain 30 and 5 seconds.

## Project Structure

```text
.
├── package.json
├── README.md
├── DECISIONS.md
├── REVIEW_GUIDE.md
├── src/
│   ├── cli.js
│   ├── config.js
│   ├── db.js
│   ├── jobService.js
│   ├── recovery.js
│   ├── utils.js
│   ├── worker.js
│   ├── workerManager.js
│   └── workerRegistry.js
└── test/
    ├── helpers.js
    ├── basic.test.js
    ├── retry.test.js
    ├── concurrency.test.js
    ├── crashRecovery.test.js
    └── persistence.test.js
```

## Demo Recording

Demo: `<ADD_DEMO_RECORDING_LINK>`
