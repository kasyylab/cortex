import { asNumber, asString, type Database, type Row } from './database';

export type JobKind = 'index' | 'remove';
export type JobStatus = 'pending' | 'running' | 'completed' | 'failed';

export interface JobRecord {
  id: number;
  kind: JobKind;
  path: string;
  rootId: string;
  force: boolean;
  status: JobStatus;
  attempts: number;
  maxAttempts: number;
  nextRunAt: number;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
}

function toJob(r: Row): JobRecord {
  return {
    id: asNumber(r['id']),
    kind: asString(r['kind']) as JobKind,
    path: asString(r['path']),
    rootId: asString(r['root_id']),
    force: asNumber(r['force']) === 1,
    status: asString(r['status']) as JobStatus,
    attempts: asNumber(r['attempts']),
    maxAttempts: asNumber(r['max_attempts']),
    nextRunAt: asNumber(r['next_run_at']),
    lastError: r['last_error'] === null || r['last_error'] === undefined ? null : asString(r['last_error']),
    createdAt: asNumber(r['created_at']),
    updatedAt: asNumber(r['updated_at']),
  };
}

/** Persistence for the crash-safe job queue. At most one pending job exists per path. */
export class JobsRepo {
  constructor(private readonly db: Database) {}

  /**
   * Enqueues or updates the pending job for a path. A newer event for the same path replaces the
   * kind of the pending job (e.g. index → remove) and resets its schedule.
   */
  enqueue(job: { kind: JobKind; path: string; rootId: string; force: boolean; maxAttempts: number; now: number }): number {
    return this.db.transaction(() => {
      const existing = this.db.get<{ id: number; force: number }>("SELECT id, force FROM jobs WHERE path = ? AND status = 'pending'", [job.path]);
      if (existing) {
        this.db.run('UPDATE jobs SET kind = ?, root_id = ?, force = ?, attempts = 0, next_run_at = ?, last_error = NULL, updated_at = ? WHERE id = ?', [
          job.kind, job.rootId, job.force || existing.force === 1 ? 1 : 0, job.now, job.now, existing.id,
        ]);
        return asNumber(existing.id);
      }
      return this.db.run("INSERT INTO jobs(kind, path, root_id, force, status, attempts, max_attempts, next_run_at, created_at, updated_at) VALUES (?, ?, ?, ?, 'pending', 0, ?, ?, ?, ?)", [
        job.kind, job.path, job.rootId, job.force ? 1 : 0, job.maxAttempts, job.now, job.now, job.now,
      ]).lastInsertRowid;
    });
  }

  /** Due pending jobs, oldest first, excluding paths that currently have a running job. */
  due(now: number, limit: number, excludePaths: ReadonlySet<string>): JobRecord[] {
    const rows = this.db.all("SELECT * FROM jobs WHERE status = 'pending' AND next_run_at <= ? ORDER BY next_run_at, id LIMIT ?", [now, limit + excludePaths.size]).map(toJob);
    return rows.filter((j) => !excludePaths.has(j.path)).slice(0, limit);
  }

  nextDueAt(): number | null {
    const r = this.db.get("SELECT MIN(next_run_at) AS t FROM jobs WHERE status = 'pending'");
    return r?.['t'] === null || r?.['t'] === undefined ? null : asNumber(r['t']);
  }

  /** Atomically claims a pending job. Returns false if it was changed concurrently. */
  claim(id: number, now: number): boolean {
    return this.db.run("UPDATE jobs SET status = 'running', attempts = attempts + 1, updated_at = ? WHERE id = ? AND status = 'pending'", [now, id]).changes === 1;
  }

  complete(id: number, now: number): void {
    this.db.run("UPDATE jobs SET status = 'completed', last_error = NULL, updated_at = ? WHERE id = ?", [now, id]);
  }

  /**
   * Records a failure: reschedules with backoff, or marks failed after max attempts. If a newer pending
   * job for the same path exists, this job is simply marked failed/completed without rescheduling.
   */
  fail(id: number, error: string, nextRunAt: number | null, now: number): void {
    this.db.transaction(() => {
      const job = this.get(id);
      if (!job) return;
      const newer = this.db.get("SELECT 1 FROM jobs WHERE path = ? AND status = 'pending' AND id <> ?", [job.path, id]);
      if (newer) {
        // A newer event for this path is already queued; this attempt is obsolete.
        this.db.run('DELETE FROM jobs WHERE id = ?', [id]);
      } else if (nextRunAt === null) {
        this.db.run("UPDATE jobs SET status = 'failed', last_error = ?, updated_at = ? WHERE id = ?", [error, now, id]);
      } else {
        this.db.run("UPDATE jobs SET status = 'pending', last_error = ?, next_run_at = ?, updated_at = ? WHERE id = ?", [error, nextRunAt, now, id]);
      }
    });
  }

  get(id: number): JobRecord | null {
    const r = this.db.get('SELECT * FROM jobs WHERE id = ?', [id]);
    return r ? toJob(r) : null;
  }

  /** Crash recovery: jobs left `running` by a previous process go back to `pending`. */
  recoverInterrupted(now: number): number {
    return this.db.transaction(() => {
      // A newer pending job for the same path supersedes the interrupted one.
      this.db.run("DELETE FROM jobs WHERE status = 'running' AND EXISTS (SELECT 1 FROM jobs p WHERE p.path = jobs.path AND p.status = 'pending')");
      return this.db.run("UPDATE jobs SET status = 'pending', next_run_at = ?, updated_at = ? WHERE status = 'running'", [now, now]).changes;
    });
  }

  retryFailed(jobId: number | undefined, now: number): number {
    return this.db.transaction(() => {
      const failed = jobId === undefined ? this.list('failed', 10_000) : [this.get(jobId)].filter((j): j is JobRecord => j !== null && j.status === 'failed');
      let n = 0;
      for (const j of failed) {
        const pending = this.db.get("SELECT 1 FROM jobs WHERE path = ? AND status = 'pending'", [j.path]);
        if (pending) {
          this.db.run('DELETE FROM jobs WHERE id = ?', [j.id]);
        } else {
          this.db.run("UPDATE jobs SET status = 'pending', attempts = 0, next_run_at = ?, last_error = NULL, updated_at = ? WHERE id = ?", [now, now, j.id]);
          n++;
        }
      }
      return n;
    });
  }

  counts(): Record<JobStatus, number> {
    const out: Record<JobStatus, number> = { pending: 0, running: 0, completed: 0, failed: 0 };
    for (const r of this.db.all('SELECT status, COUNT(*) AS n FROM jobs GROUP BY status')) out[asString(r['status']) as JobStatus] = asNumber(r['n']);
    return out;
  }

  list(status: JobStatus, limit: number): JobRecord[] {
    return this.db.all('SELECT * FROM jobs WHERE status = ? ORDER BY updated_at DESC, id DESC LIMIT ?', [status, limit]).map(toJob);
  }

  recent(limit: number): JobRecord[] {
    return this.db.all('SELECT * FROM jobs ORDER BY updated_at DESC, id DESC LIMIT ?', [limit]).map(toJob);
  }

  /** Keeps the completed history bounded. */
  purgeCompleted(olderThan: number, keep: number): void {
    this.db.run("DELETE FROM jobs WHERE status = 'completed' AND (updated_at < ? OR id NOT IN (SELECT id FROM jobs WHERE status = 'completed' ORDER BY id DESC LIMIT ?))", [olderThan, keep]);
  }

  deleteForRoot(rootId: string): void {
    this.db.run("DELETE FROM jobs WHERE root_id = ? AND status IN ('pending','failed')", [rootId]);
  }
}
