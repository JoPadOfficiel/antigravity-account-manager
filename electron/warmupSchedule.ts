import type { QuotaEntry } from '../shared/quotaEntry';
import type { WarmupScheduleMode } from '../shared/types';

const MISSING_DATE_RECHECK_MS = 60 * 60_000;
const MAX_LATE_MS = 10 * 60_000;

interface AccountTimer {
  dueAt?: number;
  readAt: number;
  identity: string;
}

/** An in-memory schedule. Starting the app never replays resets from when it was closed. */
export class WarmupSchedule {
  private timers = new Map<string, AccountTimer>();

  clear(): void { this.timers.clear(); }

  remove(accountId: string): void { this.timers.delete(accountId); }

  action(accountId: string, identity: string, now: number): 'read' | 'warmup' | undefined {
    const timer = this.timers.get(accountId);
    if (!timer || timer.identity !== identity) return 'read';
    if (timer.dueAt !== undefined) {
      if (now < timer.dueAt) return undefined;
      if (now - timer.dueAt <= MAX_LATE_MS) return 'warmup';
      // A stale timer after sleep is refreshed rather than replayed.
      return 'read';
    }
    return now >= timer.readAt ? 'read' : undefined;
  }

  observe(accountId: string, identity: string, entries: readonly QuotaEntry[], mode: Exclude<WarmupScheduleMode, 'off'>, now: number): void {
    const due = entries
      .filter((entry) => entry.window === mode && entry.resetAt)
      .map((entry) => Date.parse(entry.resetAt ?? ''))
      .filter((timestamp) => timestamp > now);
    this.timers.set(accountId, {
      dueAt: due.length ? Math.min(...due) : undefined,
      readAt: now + MISSING_DATE_RECHECK_MS,
      identity,
    });
  }

  defer(accountId: string, identity: string, now: number): void {
    this.timers.set(accountId, { readAt: now + MISSING_DATE_RECHECK_MS, identity });
  }
}
