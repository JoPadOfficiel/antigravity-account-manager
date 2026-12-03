import type { AccountProfile, QuotaEntry, QuotaStatus } from '../shared/types';

type QuotaStatuses = Partial<Record<string, QuotaStatus>>;
type QuotaSortOption = Pick<QuotaEntry, 'group' | 'window'> & { key: string };

export function getQuotaSortOptions(
  accounts: AccountProfile[],
  statuses: QuotaStatuses,
  locale: string,
): QuotaSortOption[] {
  const options = new Map<string, QuotaSortOption>();
  for (const account of accounts) {
    for (const { group, window } of statuses[account.id]?.entries ?? []) {
      const key = JSON.stringify([group, window]);
      options.set(key, { key, group, window });
    }
  }
  return Array.from(options.values()).sort((a, b) =>
    a.group.localeCompare(b.group, locale) || a.window.localeCompare(b.window),
  );
}

function nearestReset(entries: QuotaEntry[], now: number): number {
  let nearest = Infinity;
  for (const entry of entries) {
    const resetTime = Date.parse(entry.resetAt ?? '');
    if (resetTime > now && resetTime < nearest) nearest = resetTime;
  }
  return nearest;
}

export function sortAccounts(
  accounts: AccountProfile[],
  statuses: QuotaStatuses,
  sort: 'reset' | QuotaSortOption | undefined,
  now: number,
): AccountProfile[] {
  if (!sort) return accounts;

  const ranked = accounts.map((account) => {
    const entries = statuses[account.id]?.entries ?? [];
    if (sort === 'reset') return { account, rank: nearestReset(entries, now) };

    const remaining = entries.find((entry) =>
      entry.group === sort.group && entry.window === sort.window,
    )?.remainingPercent;
    return {
      account,
      rank: typeof remaining === 'number' && Number.isFinite(remaining)
        ? -Math.max(0, Math.min(100, remaining))
        : Infinity,
    };
  });
  return ranked.sort((a, b) => a.rank - b.rank).map(({ account }) => account);
}
