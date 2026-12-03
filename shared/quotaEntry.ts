export interface QuotaEntry {
  group: string;
  window: 'five-hour' | 'weekly';
  remainingPercent: number;
  resetLabel?: string;
  resetAt?: string;
}
