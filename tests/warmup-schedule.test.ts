import { describe, expect, it } from 'vitest';
import type { QuotaEntry } from '../shared/quotaEntry';
import { parseQuotaReport } from '../electron/quota';
import { WarmupSchedule } from '../electron/warmupSchedule';

const minute = 60_000;

function entry(window: QuotaEntry['window'], resetAt?: number): QuotaEntry {
  return { group: 'fixture', window, remainingPercent: 80,
    resetAt: resetAt === undefined ? undefined : new Date(resetAt).toISOString() };
}

describe('warm-up uses a published reset time', () => {
  it('uses the earliest reset for the chosen quota window and consumes the pending timer once', () => {
    const schedule = new WarmupSchedule();
    const now = Date.parse('2026-12-03T20:00:00Z');
    const entries = [entry('weekly', now + minute), entry('five-hour', now + 5 * minute), entry('five-hour', now + 3 * minute)];
    expect(schedule.action('slot', 'login', now)).toBe('read');
    schedule.observe('slot', 'login', entries, 'five-hour', now);
    expect(schedule.action('slot', 'login', now + 2 * minute)).toBeUndefined();
    expect(schedule.action('slot', 'login', now + 3 * minute)).toBe('warmup');
    schedule.defer('slot', 'login', now + 3 * minute);
    expect(schedule.action('slot', 'login', now + 4 * minute)).toBeUndefined();
    schedule.observe('slot', 'login', entries, 'weekly', now);
    expect(schedule.action('slot', 'login', now + minute)).toBe('warmup');
  });

  it('does not execute an old reset after sleep or after a slot changes identity', () => {
    const schedule = new WarmupSchedule();
    const now = Date.parse('2026-12-03T20:00:00Z');
    schedule.observe('slot', 'first-login', [entry('weekly', now + minute)], 'weekly', now);
    expect(schedule.action('slot', 'new-login', now + minute)).toBe('read');
    expect(schedule.action('slot', 'first-login', now + 15 * minute)).toBe('read');
    schedule.clear();
    expect(schedule.action('slot', 'first-login', now + minute)).toBe('read');
  });

  it('schedules from the official headless report and skips missing or already passed dates', () => {
    const raw = 'Gemini Models\tWeekly Limit Remaining\t71%\t2026-12-08T12:46:00Z\n' +
      'Gemini Models\tFive Hour Limit Remaining\t100%\t1970-01-01T00:00:00Z';
    const schedule = new WarmupSchedule();
    const reset = Date.parse('2026-12-08T12:46:00Z');
    const entries = parseQuotaReport(raw);
    schedule.observe('slot', 'login', entries, 'five-hour', reset - minute);
    expect(schedule.action('slot', 'login', reset)).toBeUndefined();
    schedule.observe('slot', 'login', entries, 'weekly', reset - minute);
    expect(schedule.action('slot', 'login', reset)).toBe('warmup');
    schedule.observe('slot', 'login', entries, 'weekly', reset + minute);
    expect(schedule.action('slot', 'login', reset + 2 * minute)).toBeUndefined();
  });
});
