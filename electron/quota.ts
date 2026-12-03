import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import type { QuotaEntry } from '../shared/quotaEntry';

const run = promisify(execFile);
const ROW = /^(.+?)(?:\t+| {2,})(Weekly|Five Hour) Limit Remaining\s+(\d{1,3})%(?:\s+(.+))?$/;
const ISO_RESET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const RESET = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})(?::(\d{2}))? (CET|CEST|UTC|GMT|[+-]\d{2}:?\d{2})$/;
const zoneOffset = new Map([
  ['CET', '+01:00'], ['CEST', '+02:00'], ['UTC', '+00:00'], ['GMT', '+00:00'],
]);

export class QuotaReadError extends Error {
  constructor(readonly kind: 'unavailable' | 'restricted') {
    super(kind);
  }
}

export function isServiceRestriction(text: string): boolean {
  return /\bTOS_VIOLATION\b/i.test(text) ||
    /this service has been disabled in this account for violation of terms of service/i.test(text);
}

function parseReset(label: string): string | undefined {
  if (ISO_RESET.test(label)) {
    const instant = Date.parse(label);
    return Number.isNaN(instant) || instant === 0 ? undefined : new Date(instant).toISOString();
  }
  const match = RESET.exec(label);
  if (!match) return undefined;
  const [, date, minutes, seconds, zone] = match;
  const offset = zoneOffset.get(zone) ?? zone;
  const instant = Date.parse(`${date}T${minutes}:${seconds ?? '00'}${offset}`);
  return Number.isNaN(instant) ? undefined : new Date(instant).toISOString();
}

export function parseQuotaReport(output: string): QuotaEntry[] {
  if (isServiceRestriction(output)) throw new QuotaReadError('restricted');
  const lines = output.replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '').trim().split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === 'Quota:');
  // The headless CLI can emit TSV rows without the human-readable heading.
  // Require the entire report body to consist of recognized quota rows.
  const entries: QuotaEntry[] = [];
  const seen = new Set<string>();
  for (const raw of lines.slice(start + 1)) {
    const line = raw.trim();
    if (!line) continue;
    const match = ROW.exec(line);
    if (!match) throw new QuotaReadError('unavailable');
    const [, group, interval, percent, resetLabel] = match;
    const hasReset = resetLabel && resetLabel !== 'N/A' &&
      !(ISO_RESET.test(resetLabel) && Date.parse(resetLabel) === 0);
    const window = interval === 'Weekly' ? 'weekly' : 'five-hour';
    const remainingPercent = Number(percent);
    const key = `${group}\n${window}`;
    if (group.length > 120 || remainingPercent > 100 || seen.has(key)) {
      throw new QuotaReadError('unavailable');
    }
    seen.add(key);
    entries.push({
      group,
      window,
      remainingPercent,
      ...(hasReset ? { resetLabel, resetAt: parseReset(resetLabel) } : {}),
    });
  }
  if (entries.length === 0) throw new QuotaReadError('unavailable');
  return entries;
}

// External overrides must not replace the identity of the selected slot.
export function quotaBaseEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(base).filter(([key]) =>
    !/^(?:GEMINI_|GOOGLE_|GCLOUD_|AGY_|ANTIGRAVITY_|ANTHROPIC_|CPA_|CLIPROXYAPI_|SSH_)/i.test(key),
  ));
}

export function quotaCommand(executable: string, platform = process.platform) {
  if (platform !== 'win32' || !/\.(?:cmd|bat)$/i.test(executable)) {
    return { executable, args: ['-p', '/usage'], windowsVerbatimArguments: false };
  }
  // cmd.exe is needed for Windows package-manager shims. The report command
  // is fixed and paths containing shell expansion or delimiters are refused.
  if (!path.win32.isAbsolute(executable) || /["%!^&|<>\r\n]/.test(executable)) {
    throw new QuotaReadError('unavailable');
  }
  return {
    executable: path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe'),
    args: ['/d', '/s', '/v:off', '/c', `""${executable}" -p /usage"`],
    windowsVerbatimArguments: true,
  };
}

export async function readAccountQuotas(
  executable: string,
  env: NodeJS.ProcessEnv,
  cwd: string,
  signal?: AbortSignal,
): Promise<QuotaEntry[]> {
  let output: { stdout: string; stderr: string };
  try {
    const command = quotaCommand(executable);
    output = await run(command.executable, command.args, {
      windowsVerbatimArguments: command.windowsVerbatimArguments,
      cwd,
      env: { ...env, LC_ALL: 'C' },
      windowsHide: true,
      encoding: 'utf8',
      timeout: 20_000,
      signal,
      maxBuffer: 128 * 1024,
    });
  } catch (error) {
    const result = error as { stdout?: string; stderr?: string };
    const restricted = isServiceRestriction(`${result.stdout ?? ''}\n${result.stderr ?? ''}`);
    throw new QuotaReadError(restricted ? 'restricted' : 'unavailable');
  }
  if (isServiceRestriction(output.stderr)) throw new QuotaReadError('restricted');
  return parseQuotaReport(output.stdout);
}
