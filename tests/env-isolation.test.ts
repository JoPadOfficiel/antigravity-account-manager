import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveAgyBinary } from '../electron/acp/binary';
import { AcpClient } from '../electron/acp/client';
import {
  buildProfileEnv,
  ensureIsolatedProfileReady,
  removeIsolatedProfileDir,
} from '../electron/envIsolation';

describe('Environment isolation & keychain separation', () => {
  it('isolates HOME, CFFIXED_USER_HOME, and Keychain while sharing conversations & projects safely', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-env-iso-'));
    const fakeRealHome = path.join(tmpRoot, 'real-home');
    const profilesRoot = path.join(tmpRoot, 'profiles');
    const probeCwd = path.join(tmpRoot, 'probe-cwd');

    fs.mkdirSync(path.join(fakeRealHome, '.gemini', 'config', 'skills'), { recursive: true });
    fs.mkdirSync(path.join(fakeRealHome, '.gemini', 'config', 'projects'), { recursive: true });
    fs.mkdirSync(path.join(fakeRealHome, '.gemini', 'antigravity', 'conversations'), {
      recursive: true,
    });
    fs.mkdirSync(
      path.join(
        fakeRealHome,
        '.gemini',
        'antigravity',
        'sidecar_data',
        'obsidian-prism',
        'telemetry',
        'history-v1',
        'scope-a',
      ),
      { recursive: true },
    );
    fs.writeFileSync(path.join(fakeRealHome, '.zshrc'), '# mock zshrc\n', 'utf8');
    fs.writeFileSync(
      path.join(fakeRealHome, '.gemini', 'config', 'skills', 'demo.txt'),
      'shared-skill',
      'utf8',
    );
    fs.writeFileSync(
      path.join(fakeRealHome, '.gemini', 'config', 'obsidian-prism-sidebar.json'),
      JSON.stringify({ version: 2, items: ['real'] }),
      'utf8',
    );
    fs.writeFileSync(
      path.join(fakeRealHome, '.gemini', 'config', 'obsidian-prism-wallpaper.json'),
      JSON.stringify({ enabled: false }),
      'utf8',
    );
    fs.writeFileSync(
      path.join(fakeRealHome, '.gemini', 'config', 'obsidian-prism-usage-rollup-cache.json'),
      JSON.stringify({
        version: 2,
        scopes: {
          local: {
            '11111111-1111-4111-8111-111111111111': {
              stepCount: 2,
              lastModifiedSec: 100,
              record: { days: { '2026-11-26': { total: 100 } } },
            },
          },
        },
      }),
      'utf8',
    );
    fs.writeFileSync(
      path.join(fakeRealHome, '.gemini', 'config', 'config.json'),
      JSON.stringify({
        plugins: { 'obsidian-prism': { enabled: true } },
        sidecars: { 'obsidian-prism/daemon': { projectId: 'mock-prism-id', schemaVersion: 1 } },
        userSettings: { accountEmail: 'owner@example.com' },
      }),
      'utf8',
    );
    fs.writeFileSync(
      path.join(
        fakeRealHome,
        '.gemini',
        'antigravity',
        'sidecar_data',
        'obsidian-prism',
        'telemetry',
        'history-v1',
        'scope-a',
        'conv-real.json',
      ),
      '{"total":1}',
      'utf8',
    );
    fs.writeFileSync(
      path.join(fakeRealHome, '.gemini', 'config', 'projects', 'proj-a.json'),
      '{"name":"proj-a"}',
      'utf8',
    );
    fs.writeFileSync(
      path.join(fakeRealHome, '.gemini', 'antigravity', 'conversations', 'real-only.db'),
      'real-convo',
      'utf8',
    );
    fs.mkdirSync(probeCwd, { recursive: true });

    const isDarwin = process.platform === 'darwin';
    const isWin = process.platform === 'win32';
    const hasSqlite3 = isDarwin && fs.existsSync('/usr/bin/sqlite3');

    const hostKeychainsBefore = isDarwin
      ? execFileSync('/usr/bin/security', ['list-keychains'], {
          encoding: 'utf8',
        })
      : '';

    try {
      const account = {
        id: 'slot-alpha',
        nickname: 'Alpha 槽位',
        isolationMode: 'isolated' as const,
      };

      // Simulate a real conversation_summaries.db in fakeRealHome AND a stale unshared one in slot-alpha
      const realAntigravityDir = path.join(fakeRealHome, '.gemini', 'antigravity');
      const realDbPath = path.join(realAntigravityDir, 'conversation_summaries.db');
      const preSlotAntigravityDir = path.join(profilesRoot, 'slot-alpha', '.gemini', 'antigravity');
      const slotDbPath = path.join(preSlotAntigravityDir, 'conversation_summaries.db');
      fs.mkdirSync(path.join(preSlotAntigravityDir, 'conversations'), { recursive: true });
      fs.writeFileSync(
        path.join(preSlotAntigravityDir, 'conversations', 'slot-only.db'),
        'slot-convo',
        'utf8',
      );
      fs.mkdirSync(
        path.join(
          preSlotAntigravityDir,
          'sidecar_data',
          'obsidian-prism',
          'telemetry',
          'history-v1',
          'scope-a',
        ),
        { recursive: true },
      );
      fs.mkdirSync(
        path.join(preSlotAntigravityDir, 'sidecar_data', 'obsidian-prism', 'daemon', 'logs'),
        { recursive: true },
      );
      fs.writeFileSync(
        path.join(
          preSlotAntigravityDir,
          'sidecar_data',
          'obsidian-prism',
          'telemetry',
          'history-v1',
          'scope-a',
          'conv-slot.json',
        ),
        '{"total":2}',
        'utf8',
      );
      fs.mkdirSync(path.join(profilesRoot, 'slot-alpha', '.gemini', 'config'), { recursive: true });
      fs.writeFileSync(
        path.join(
          profilesRoot,
          'slot-alpha',
          '.gemini',
          'config',
          'obsidian-prism-usage-rollup-cache.json',
        ),
        JSON.stringify({
          version: 2,
          scopes: {
            local: {
              '11111111-1111-4111-8111-111111111111': {
                stepCount: 5,
                lastModifiedSec: 200,
                record: { days: { '2026-11-27': { total: 200 } } },
              },
              '22222222-2222-4222-8222-222222222222': {
                stepCount: 3,
                lastModifiedSec: 150,
                record: { days: { '2026-11-27': { total: 150 } } },
              },
            },
          },
        }),
        'utf8',
      );
      if (!isWin) {
        // Pre-existing legacy symlink on obsidian-prism-wallpaper.json should be replaced with a regular file.
        fs.symlinkSync(
          path.join(fakeRealHome, '.gemini', 'config', 'obsidian-prism-wallpaper.json'),
          path.join(profilesRoot, 'slot-alpha', '.gemini', 'config', 'obsidian-prism-wallpaper.json'),
        );
      }
      fs.writeFileSync(path.join(realAntigravityDir, 'agyhub_summaries_proto.pb'), 'proto-v1', 'utf8');

      if (hasSqlite3) {
        const schemaSql = `
          CREATE TABLE conversation_summaries (
            conversation_id TEXT PRIMARY KEY,
            title TEXT NOT NULL DEFAULT "",
            preview TEXT NOT NULL DEFAULT "",
            step_count INTEGER NOT NULL DEFAULT 0,
            last_modified_time DATETIME NOT NULL,
            workspace_uris TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT "",
            source TEXT NOT NULL DEFAULT "",
            project_id TEXT NOT NULL DEFAULT "",
            agent_name TEXT NOT NULL DEFAULT "",
            parent_conversation_id TEXT NOT NULL DEFAULT "",
            nesting_depth INTEGER NOT NULL DEFAULT 0,
            battle_id TEXT NOT NULL DEFAULT "",
            winning_conversation_id TEXT NOT NULL DEFAULT "",
            not_fully_idle NUMERIC NOT NULL DEFAULT false,
            killed NUMERIC NOT NULL DEFAULT false,
            last_user_input_time DATETIME NOT NULL,
            last_user_input_step_index INTEGER NOT NULL DEFAULT -1,
            app_data_dir TEXT NOT NULL DEFAULT "",
            raw_summary BLOB,
            group_id TEXT NOT NULL DEFAULT ""
          );
          CREATE TABLE conversation_parents (
            conversation_id TEXT PRIMARY KEY,
            parent_id TEXT NOT NULL
          ) WITHOUT ROWID;
        `;
        execFileSync('/usr/bin/sqlite3', [
          realDbPath,
          `${schemaSql}
          INSERT INTO conversation_summaries (conversation_id, title, step_count, last_modified_time, workspace_uris, last_user_input_time, app_data_dir)
          VALUES ('c1', 'Old Title', 2, '2026-11-26T10:00:00Z', '[]', '2026-11-26T10:00:00Z', 'antigravity'),
                 ('c2', 'Real Only', 4, '2026-11-26T11:00:00Z', '[]', '2026-11-26T11:00:00Z', 'antigravity');`,
        ]);
        execFileSync('/usr/bin/sqlite3', [
          slotDbPath,
          `${schemaSql}
          INSERT INTO conversation_summaries (conversation_id, title, step_count, last_modified_time, workspace_uris, last_user_input_time, app_data_dir)
          VALUES ('c1', 'Newer Slot Title', 8, '2026-11-27T12:00:00Z', '[]', '2026-11-27T12:00:00Z', 'antigravity'),
                 ('c3', 'Slot Only', 3, '2026-11-27T13:00:00Z', '[]', '2026-11-27T13:00:00Z', 'antigravity');`,
        ]);
      }

      const built = await ensureIsolatedProfileReady(account, {
        profilesRootDir: profilesRoot,
        realHome: fakeRealHome,
        shareConversationsAndProjects: true,
        shareGlobalCustomizations: true,
        symlinkShellConfig: true,
      });

      expect(built.env.HOME).toBe(built.profileHome);
      if (isDarwin) {
        expect(built.env.CFFIXED_USER_HOME).toBe(built.profileHome);
        expect(fs.lstatSync(path.join(built.profileHome, '.zshrc')).isSymbolicLink()).toBe(true);
        expect(fs.lstatSync(path.join(built.profileHome, 'Library')).isSymbolicLink()).toBe(false);
      } else if (isWin) {
        expect(built.env.USERPROFILE).toBe(built.profileHome);
        expect(built.env.APPDATA).toBe(path.join(built.profileHome, 'AppData', 'Roaming'));
        expect(built.env.LOCALAPPDATA).toBe(path.join(built.profileHome, 'AppData', 'Local'));
      } else {
        expect(built.env.CFFIXED_USER_HOME).toBeUndefined();
      }
      expect(built.env.AGY_PROFILE_ID).toBe('slot-alpha');
      expect(built.env.AGY_PROFILE_MODE).toBe('isolated');

      // .gemini and .gemini/antigravity remain real directories while skills/projects/conversations link across
      expect(fs.lstatSync(path.join(built.profileHome, '.gemini')).isSymbolicLink()).toBe(false);
      expect(
        fs.lstatSync(path.join(built.profileHome, '.gemini', 'antigravity')).isSymbolicLink(),
      ).toBe(false);
      expect(
        fs
          .lstatSync(path.join(built.profileHome, '.gemini', 'config', 'skills'))
          .isSymbolicLink(),
      ).toBe(true);
      expect(
        fs
          .lstatSync(path.join(built.profileHome, '.gemini', 'config', 'projects'))
          .isSymbolicLink(),
      ).toBe(true);
      expect(
        fs
          .lstatSync(path.join(built.profileHome, '.gemini', 'antigravity', 'conversations'))
          .isSymbolicLink(),
      ).toBe(true);
      expect(
        fs
          .lstatSync(path.join(built.profileHome, '.gemini', 'antigravity', 'brain'))
          .isSymbolicLink(),
      ).toBe(true);
      expect(
        fs
          .lstatSync(path.join(built.profileHome, '.gemini', 'antigravity', 'annotations'))
          .isSymbolicLink(),
      ).toBe(true);

      // Obsidian Prism telemetry/history-v1 merges nested files & symlinks while daemon/ stays per-slot,
      // and Prism JSON configs stay regular non-symlink files (to satisfy Prism anti-symlink guards).
      const realPrismHistoryDir = path.join(
        fakeRealHome,
        '.gemini',
        'antigravity',
        'sidecar_data',
        'obsidian-prism',
        'telemetry',
        'history-v1',
        'scope-a',
      );
      expect(fs.existsSync(path.join(realPrismHistoryDir, 'conv-real.json'))).toBe(true);
      expect(fs.existsSync(path.join(realPrismHistoryDir, 'conv-slot.json'))).toBe(true);
      expect(
        fs
          .lstatSync(
            path.join(
              built.profileHome,
              '.gemini',
              'antigravity',
              'sidecar_data',
              'obsidian-prism',
              'telemetry',
            ),
          )
          .isSymbolicLink(),
      ).toBe(true);
      expect(
        fs
          .lstatSync(
            path.join(
              built.profileHome,
              '.gemini',
              'antigravity',
              'sidecar_data',
              'obsidian-prism',
              'daemon',
            ),
          )
          .isSymbolicLink(),
      ).toBe(false);

      for (const regularPrismCfg of [
        'obsidian-prism-sidebar.json',
        'obsidian-prism-wallpaper.json',
        'obsidian-prism-usage-rollup-cache.json',
      ]) {
        const cfgStat = fs.lstatSync(
          path.join(built.profileHome, '.gemini', 'config', regularPrismCfg),
        );
        expect(cfgStat.isSymbolicLink()).toBe(false);
        expect(cfgStat.isFile()).toBe(true);
      }

      const mergedRollup = JSON.parse(
        fs.readFileSync(
          path.join(built.profileHome, '.gemini', 'config', 'obsidian-prism-usage-rollup-cache.json'),
          'utf8',
        ),
      );
      expect(mergedRollup.scopes.local['11111111-1111-4111-8111-111111111111'].stepCount).toBe(5);
      expect(mergedRollup.scopes.local['22222222-2222-4222-8222-222222222222'].stepCount).toBe(3);

      const syncedHostCfg = JSON.parse(
        fs.readFileSync(path.join(built.profileHome, '.gemini', 'config', 'config.json'), 'utf8'),
      );
      expect(syncedHostCfg.plugins?.['obsidian-prism']?.enabled).toBe(true);
      expect(syncedHostCfg.sidecars?.['obsidian-prism/daemon']?.projectId).toBe('mock-prism-id');
      expect(syncedHostCfg.userSettings).toBeUndefined();

      // Both real-only.db and migrated slot-only.db exist in fakeRealHome,
      // and conversation_summaries.db + agyhub_summaries_proto.pb are merged and symlinked
      const realConvosDir = path.join(fakeRealHome, '.gemini', 'antigravity', 'conversations');
      expect(fs.existsSync(path.join(realConvosDir, 'real-only.db'))).toBe(true);
      expect(fs.existsSync(path.join(realConvosDir, 'slot-only.db'))).toBe(true);

      if (hasSqlite3) {
        const slotDbLink = path.join(
          built.profileHome,
          '.gemini',
          'antigravity',
          'conversation_summaries.db',
        );
        expect(fs.lstatSync(slotDbLink).isSymbolicLink()).toBe(true);
        expect(
          fs
            .lstatSync(path.join(built.profileHome, '.gemini', 'antigravity', 'agyhub_summaries_proto.pb'))
            .isSymbolicLink(),
        ).toBe(true);

        const mergedRows = execFileSync(
          '/usr/bin/sqlite3',
          [realDbPath, 'SELECT conversation_id, title FROM conversation_summaries ORDER BY conversation_id;'],
          { encoding: 'utf8' },
        );
        expect(mergedRows.trim().split(/\r?\n/)).toEqual([
          'c1|Newer Slot Title',
          'c2|Real Only',
          'c3|Slot Only',
        ]);

        // A brand-new second slot immediately inherits all merged conversations via symlink
        const betaBuilt = await ensureIsolatedProfileReady(
          { id: 'slot-beta', nickname: 'Beta 槽位', isolationMode: 'isolated' },
          {
            profilesRootDir: profilesRoot,
            realHome: fakeRealHome,
            shareConversationsAndProjects: true,
            shareGlobalCustomizations: true,
            symlinkShellConfig: true,
          },
        );
        const betaDbLink = path.join(
          betaBuilt.profileHome,
          '.gemini',
          'antigravity',
          'conversation_summaries.db',
        );
        expect(fs.lstatSync(betaDbLink).isSymbolicLink()).toBe(true);
        const betaRows = execFileSync(
          '/usr/bin/sqlite3',
          [betaDbLink, 'SELECT count(*) FROM conversation_summaries;'],
          { encoding: 'utf8' },
        ).trim();
        expect(betaRows).toBe('3');
      }

      // Toggling shareConversationsAndProjects to false unlinks cleanly without harming fakeRealHome
      await ensureIsolatedProfileReady(account, {
        profilesRootDir: profilesRoot,
        realHome: fakeRealHome,
        shareConversationsAndProjects: false,
        shareGlobalCustomizations: true,
        symlinkShellConfig: true,
      });
      expect(
        fs
          .lstatSync(path.join(built.profileHome, '.gemini', 'antigravity', 'conversations'))
          .isSymbolicLink(),
      ).toBe(false);
      expect(fs.existsSync(path.join(realConvosDir, 'real-only.db'))).toBe(true);
      expect(fs.existsSync(path.join(realConvosDir, 'slot-only.db'))).toBe(true);

      // Re-enable sharing before testing keychain + deletion safety
      await ensureIsolatedProfileReady(account, {
        profilesRootDir: profilesRoot,
        realHome: fakeRealHome,
        shareConversationsAndProjects: true,
        shareGlobalCustomizations: true,
        symlinkShellConfig: true,
      });

      if (isDarwin) {
        const kcPath = path.join(built.profileHome, 'Library', 'Keychains', 'login.keychain-db');
        expect(fs.existsSync(kcPath)).toBe(true);

        const isolatedKeychains = execFileSync('/usr/bin/security', ['list-keychains'], {
          env: built.env,
          encoding: 'utf8',
        });
        expect(isolatedKeychains).toContain(kcPath);

        const hostKeychainsAfter = execFileSync('/usr/bin/security', ['list-keychains'], {
          encoding: 'utf8',
        });
        expect(hostKeychainsAfter).toBe(hostKeychainsBefore);
      }

      // Verify real `agy acp` sees an unauthenticated fresh isolated profile (read-only probe)
      const agyPath = resolveAgyBinary();
      if (agyPath) {
        const client = new AcpClient({ agyPath, env: built.env });
        try {
          const init = await client.initialize();
          expect(init.authMethods?.some((m) => m.id === 'terminal-login')).toBe(true);
          const probe = await client.probeAuthStatus(probeCwd);
          expect(probe.authenticated).toBe(false);
        } finally {
          await client.close();
        }
      }

      // Verify clean removal of isolated directory leaves shared fakeRealHome data completely intact
      removeIsolatedProfileDir(account, profilesRoot, fakeRealHome);
      expect(fs.existsSync(built.profileHome)).toBe(false);
      expect(fs.existsSync(path.join(realConvosDir, 'real-only.db'))).toBe(true);
      expect(fs.existsSync(path.join(realConvosDir, 'slot-only.db'))).toBe(true);
      expect(
        fs.existsSync(path.join(fakeRealHome, '.gemini', 'config', 'projects', 'proj-a.json')),
      ).toBe(true);

      // Verify system mode returns realHome untouched
      const sysBuilt = buildProfileEnv(
        { id: 'sys-slot', isolationMode: 'system' },
        { profilesRootDir: profilesRoot, realHome: fakeRealHome },
      );
      expect(sysBuilt.profileHome).toBe(fs.realpathSync(fakeRealHome));
      expect(sysBuilt.env.AGY_PROFILE_MODE).toBe('system');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  }, 20000);

  it('builds platform-specific isolated env variables for darwin, linux, and win32', () => {
    const slot = { id: 'slot-cross', isolationMode: 'isolated' as const };
    const sysSlot = { id: 'sys-cross', isolationMode: 'system' as const };

    const macBuilt = buildProfileEnv(slot, {
      profilesRootDir: '/Users/dev/.antigravity-accounts/profiles',
      realHome: '/Users/dev',
      platform: 'darwin',
    });
    expect(macBuilt.envPreview.CFFIXED_USER_HOME).toBe(macBuilt.profileHome);
    expect(macBuilt.envPreview.USERPROFILE).toBeUndefined();

    const linuxBuilt = buildProfileEnv(slot, {
      profilesRootDir: '/home/dev/.antigravity-accounts/profiles',
      realHome: '/home/dev',
      platform: 'linux',
    });
    expect(linuxBuilt.envPreview.HOME).toBe(linuxBuilt.profileHome);
    expect(linuxBuilt.envPreview.CFFIXED_USER_HOME).toBeUndefined();
    expect(linuxBuilt.envPreview.XDG_CONFIG_HOME).toBe(path.join(linuxBuilt.profileHome, '.config'));

    const winBuilt = buildProfileEnv(slot, {
      profilesRootDir: 'C:\\Users\\dev\\.antigravity-accounts\\profiles',
      realHome: 'C:\\Users\\dev',
      platform: 'win32',
    });
    expect(winBuilt.envPreview.USERPROFILE).toBe(winBuilt.profileHome);
    expect(winBuilt.envPreview.APPDATA).toBe(path.join(winBuilt.profileHome, 'AppData', 'Roaming'));
    expect(winBuilt.envPreview.LOCALAPPDATA).toBe(
      path.join(winBuilt.profileHome, 'AppData', 'Local'),
    );
    expect(winBuilt.envPreview.CFFIXED_USER_HOME).toBeUndefined();

    const winSysBuilt = buildProfileEnv(sysSlot, {
      profilesRootDir: 'C:\\Users\\dev\\.antigravity-accounts\\profiles',
      realHome: 'C:\\Users\\dev',
      platform: 'win32',
    });
    expect(winSysBuilt.envPreview.USERPROFILE).toBe(winSysBuilt.profileHome);
    expect(winSysBuilt.envPreview.AGY_PROFILE_MODE).toBe('system');
  });
});
