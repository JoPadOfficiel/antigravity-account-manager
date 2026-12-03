import { Loader2, RefreshCw } from 'lucide-react';
import { useId, type CSSProperties } from 'react';
import type { QuotaEntry, QuotaStatus, ResolvedLanguage } from '../../shared/types';
import { getQuotaMessages } from '../quotaMessages';

const MINUTE_MS = 60_000;
const DEFAULT_STALE_MINUTES = 60;
const dateOptions = { dateStyle: 'medium', timeStyle: 'short' } as const;

interface AccountQuotasProps {
  lang: ResolvedLanguage;
  nickname: string;
  status?: QuotaStatus;
  now: number;
  refreshMinutes: number;
  isAuthenticated: boolean;
  refreshing: boolean;
  refreshDisabled: boolean;
  refreshFailed: boolean;
  onRefresh: () => void;
}

function QuotaGauge({ entry, now, lang }: { entry: QuotaEntry; now: number; lang: ResolvedLanguage }) {
  const q = getQuotaMessages(lang);
  const windowLabel = q.windows[entry.window];
  const percent = Math.max(0, Math.min(100, entry.remainingPercent));
  const percentLabel = new Intl.NumberFormat(lang, {
    style: 'percent',
    maximumFractionDigits: 1,
  }).format(percent / 100);
  const resetAt = entry.resetAt ?? '';
  const resetTime = Date.parse(resetAt);
  const minutesUntilReset = Math.floor((resetTime - now) / MINUTE_MS);

  let resetText = entry.resetLabel;
  if (Number.isFinite(resetTime)) {
    if (resetTime <= now) {
      resetText = q.resetDue;
    } else if (minutesUntilReset === 0) {
      resetText = q.resetsIn(q.lessThanMinute);
    } else {
      const units = [
        [Math.floor(minutesUntilReset / 1440), 'day'],
        [Math.floor((minutesUntilReset % 1440) / 60), 'hour'],
        [minutesUntilReset % 60, 'minute'],
      ] as const;
      const duration = units
        .filter(([value]) => value > 0)
        .slice(0, 2)
        .map(([value, unit]) =>
          new Intl.NumberFormat(lang, { style: 'unit', unit, unitDisplay: 'short' }).format(value),
        )
        .join(' ');
      resetText = q.resetsIn(duration);
    }
  }

  return (
    <div className="quota-gauge" style={{ '--quota-hue': percent * 1.4 } as CSSProperties}>
      <div className="quota-gauge-label" aria-hidden="true">
        <span>{windowLabel}</span>
        <strong>{percentLabel}</strong>
      </div>
      <meter
        min={0}
        max={100}
        value={percent}
        aria-label={q.remaining(entry.group, windowLabel)}
        aria-valuetext={percentLabel}
      />
      {Number.isFinite(resetTime) ? (
        <time dateTime={resetAt} title={new Date(resetTime).toLocaleString(lang, dateOptions)}>
          {resetText}
        </time>
      ) : resetText && <span>{resetText}</span>}
    </div>
  );
}

export function AccountQuotas({
  lang,
  nickname,
  status,
  now,
  refreshMinutes,
  isAuthenticated,
  refreshing,
  refreshDisabled,
  refreshFailed,
  onRefresh,
}: AccountQuotasProps) {
  const titleId = useId();
  const q = getQuotaMessages(lang);
  const groups = new Map<string, QuotaEntry[]>();
  const entries = status?.entries ?? [];
  for (const entry of entries) {
    const group = groups.get(entry.group);
    if (group) group.push(entry);
    else groups.set(entry.group, [entry]);
  }

  const updatedAt = status?.updatedAt ?? '';
  const updatedTime = Date.parse(updatedAt);
  const hasUpdatedTime = Number.isFinite(updatedTime);
  const staleAfter = (refreshMinutes || DEFAULT_STALE_MINUTES) * MINUTE_MS;
  const isStale = entries.length > 0 && (
    Boolean(status?.error) ||
    (hasUpdatedTime && now - updatedTime >= staleAfter) ||
    entries.some((entry) => Date.parse(entry.resetAt ?? '') <= now)
  );

  return (
    <section className="account-quotas" aria-labelledby={titleId}>
      <div className="quota-section-header">
        <h3 id={titleId}>{q.title}</h3>
        <button
          type="button"
          className="btn btn-sm"
          disabled={refreshDisabled || !isAuthenticated}
          aria-label={refreshing ? `${q.refreshing} ${nickname}` : q.refreshAccount(nickname)}
          onClick={onRefresh}
        >
          {refreshing ? <Loader2 className="spin" size={12} /> : <RefreshCw size={12} />}
          {refreshing ? q.refreshing : q.refresh}
        </button>
      </div>

      {Array.from(groups, ([group, windows]) => (
        <div className="quota-group" key={group}>
          <div className="quota-group-name">{group}</div>
          <div className="quota-windows">
            {windows.sort((a, b) => a.window.localeCompare(b.window)).map((entry) => (
              <QuotaGauge key={entry.window} entry={entry} now={now} lang={lang} />
            ))}
          </div>
        </div>
      ))}

      <div className="quota-status" role="status">
        {status?.error && <span className="chip warn">{q[status.error]}</span>}
        {isStale && <span className="chip warn">{q.stale}</span>}
        {hasUpdatedTime ? (
          <time dateTime={updatedAt}>
            {q.updated(new Date(updatedTime).toLocaleString(lang, dateOptions))}
          </time>
        ) : entries.length > 0 ? (
          <span>{q.updateTimeUnknown}</span>
        ) : !status?.error && <span>{isAuthenticated ? q.noData : q.signInToRefresh}</span>}
      </div>
      {status?.error === 'restricted' && (
        <details className="quota-restriction">
          <summary>{q.restrictionDetails}</summary>
          <p>{q.restrictionNotice}</p>
        </details>
      )}
      {refreshFailed && <div className="quota-error" role="alert">{q.refreshFailed}</div>}
    </section>
  );
}
