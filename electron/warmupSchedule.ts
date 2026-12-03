import type { QuotaEntry } from '../shared/quotaEntry';
import type { WarmupScheduleSettings } from '../shared/types';

const WINDOWS = ['five-hour', 'weekly'] as const;
const RECHECK_MS = 60 * 60_000;
const AFTER_RESET_MS = 60_000;
const MAX_LATE_MS = 10 * 60_000;

interface AccountTimer {
  due: number[];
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
    if (timer.due.some((at) => at <= now && now - at <= MAX_LATE_MS)) return 'warmup';
    // An expired timer after sleep is refreshed rather than replayed.
    if (timer.due.some((at) => at <= now) || now >= timer.readAt) return 'read';
    return undefined;
  }

  observe(accountId: string, identity: string, entries: readonly QuotaEntry[], settings: WarmupScheduleSettings, now: number): void {
    const enabled = WINDOWS.filter((window) => settings[window]);
    const due = enabled.flatMap((window) => {
      const times = entries.filter((entry) => entry.window === window)
        .map((entry) => Date.parse(entry.resetAt ?? '')).filter((timestamp) => timestamp > now);
      return times.length ? [Math.min(...times) + AFTER_RESET_MS] : [];
    });
    this.timers.set(accountId, { due, readAt: due.length === enabled.length && due.length > 0 ? Infinity : now + RECHECK_MS, identity });
  }

  defer(accountId: string, identity: string, now: number): void {
    const previous = this.timers.get(accountId);
    // Preserve the other window if it has not fired. Simultaneous resets are consumed once.
    const due = previous?.identity === identity ? previous.due.filter((at) => at > now) : [];
    this.timers.set(accountId, { due, readAt: now + RECHECK_MS, identity });
  }
}
