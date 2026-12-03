import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isServiceRestriction, parseQuotaReport, quotaBaseEnv, quotaCommand, readAccountQuotas } from '../electron/quota';
import { buildProfileEnv } from '../electron/envIsolation';

const report = `Quota:
Gemini Models          Weekly Limit Remaining     71%   2026-12-08 13:46 CET
Gemini Models          Five Hour Limit Remaining  100%  2026-12-04 02:47 CET
Claude and GPT models  Weekly Limit Remaining     100%  2026-12-10 20:19 CET
Claude and GPT models  Five Hour Limit Remaining  99%   2026-12-04 01:19 CET`;

const restriction = 'This service has been disabled in this account for violation of Terms of Service.';

describe('official CLI quota report', () => {
  it('separates model groups, windows, remaining levels and reset instants', () => {
    const entries = parseQuotaReport(report.replace(/\n/g, '\r\n'));
    expect(entries).toHaveLength(4);
    expect(entries[0]).toEqual({ group: 'Gemini Models', window: 'weekly', remainingPercent: 71,
      resetLabel: '2026-12-08 13:46 CET', resetAt: '2026-12-08T12:46:00.000Z' });
    expect(entries.at(-1)).toMatchObject({ group: 'Claude and GPT models', window: 'five-hour', remainingPercent: 99 });
  });

  it('parses the headless TSV response without a heading and skips the no-reset sentinel', () => {
    const headless = [
      'Gemini Models\tWeekly Limit Remaining\t70%\t2026-12-08T12:46:04Z',
      'Gemini Models\tFive Hour Limit Remaining\t100%\t2026-12-04T01:51:48Z',
      'Claude and GPT models\tWeekly Limit Remaining\t100%\t2026-12-08T12:47:10Z',
      'Claude and GPT models\tFive Hour Limit Remaining\t100%\t1970-01-01T00:00:00Z',
    ].join('\n');
    const entries = parseQuotaReport(headless);
    expect(entries).toHaveLength(4);
    expect(entries[0]).toMatchObject({ remainingPercent: 70, resetAt: '2026-12-08T12:46:04.000Z' });
    expect(entries.at(-1)).toEqual({ group: 'Claude and GPT models', window: 'five-hour', remainingPercent: 100 });
  });

  it('keeps an unknown timezone as a display label and handles absent resets', () => {
    const body = 'Quota:\nCustom Models  Weekly Limit Remaining  0%  2026-12-08 13:46 XYZ\nCustom Models  Five Hour Limit Remaining  100%  N/A';
    expect(parseQuotaReport(body)).toEqual([
      { group: 'Custom Models', window: 'weekly', remainingPercent: 0, resetLabel: '2026-12-08 13:46 XYZ', resetAt: undefined },
      { group: 'Custom Models', window: 'five-hour', remainingPercent: 100 },
    ]);
  });

  it('rejects unexpected and partial reports rather than showing false values', () => {
    for (const bad of [report.replace('71%', '101%'), report.replace('71%', 'unavailable'), `${report}\n${report.split('\n')[1]}`, 'Hello', 'Quota:']) {
      expect(() => parseQuotaReport(bad)).toThrow('unavailable');
    }
  });

  it('distinguishes explicit restrictions from generic permission and rate errors', () => {
    expect(() => parseQuotaReport(restriction)).toThrow('restricted');
    expect(isServiceRestriction('{"reason":"TOS_VIOLATION"}')).toBe(true);
    expect(isServiceRestriction('403 PERMISSION_DENIED')).toBe(false);
    expect(isServiceRestriction('429 RESOURCE_EXHAUSTED')).toBe(false);
  });

  it('uses fixed arguments on native binaries and quotes Windows shims safely', () => {
    expect(quotaCommand('/opt/homebrew/bin/agy', 'darwin').args).toEqual(['-p', '/usage']);
    expect(quotaCommand('/home/example/.local/bin/agy', 'linux').args).toEqual(['-p', '/usage']);
    expect(quotaCommand('C:\\Program Files\\agy.exe', 'win32').args).toEqual(['-p', '/usage']);
    expect(quotaCommand('C:\\Program Files\\agy.cmd', 'win32').args.at(-1)).toBe('""C:\\Program Files\\agy.cmd" -p /usage"');
    expect(() => quotaCommand('C:\\%temp%\\agy.cmd', 'win32')).toThrow('unavailable');
  });

  it('prepares the requested profile on all platforms without inherited provider overrides', () => {
    const baseEnv = quotaBaseEnv({ PATH: 'fixture', GEMINI_API_KEY: 'superseded', gemini_cli_home: '/wrong', SSH_CONNECTION: 'inherited' });
    expect(baseEnv).toEqual({ PATH: 'fixture' });
    const account = { id: 'target', isolationMode: 'isolated' } as const;
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      const built = buildProfileEnv(account, { profilesRootDir: '/fixture/profiles', realHome: '/fixture', platform, baseEnv });
      expect(platform === 'win32' ? built.env.USERPROFILE : built.env.HOME).toBe(built.profileHome);
      if (platform === 'darwin') expect(built.env.CFFIXED_USER_HOME).toBe(built.profileHome);
      expect(built.env.GEMINI_API_KEY).toBeUndefined();
    }
  });

  it.skipIf(process.platform === 'win32')('submits only the report command; notices in stderr take precedence', async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'agy-quota-'));
    const binary = path.join(cwd, 'fake agy');
    try {
      await writeFile(binary, `#!/bin/sh\n[ "$1" = -p ] && [ "$2" = /usage ] && [ "$#" = 2 ] || exit 1\nprintf '%s\\n' '${report}'\n`, { mode: 0o700 });
      await expect(readAccountQuotas(binary, process.env, cwd)).resolves.toHaveLength(4);
      await writeFile(binary, `#!/bin/sh\nprintf '%s\\n' '${restriction}' >&2\nexit 1\n`);
      await expect(readAccountQuotas(binary, process.env, cwd)).rejects.toMatchObject({ kind: 'restricted' });
    } finally {
      await rm(cwd, { force: true, recursive: true });
    }
  });
});
