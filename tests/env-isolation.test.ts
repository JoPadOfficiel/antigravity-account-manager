import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveAgyBinary } from '../electron/acp/binary';
import { AcpClient } from '../electron/acp/client';
import {
  buildProfileEnv,
  cleanupStaleProfileTrash,
  ensureIsolatedProfileReady,
  mergeAntigravityStatePbtxt,
  pruneDeletedConversationsFromSummaryProto,
  pruneHostDeletedConversationCaches,
  removeIsolatedProfileDir,
  stageAndRemoveIsolatedProfileDirAsync,
  syncProfileConfigToHost,
} from '../electron/envIsolation';
import { resolveAntigravityUserDataDir } from '../electron/antigravityApp';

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

  it('preserves previous account software configuration across isolated-to-isolated and isolated-to-system switches without leaking identity or auth data', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-cfg-sync-'));
    const fakeRealHome = path.join(tmpRoot, 'real-home');
    const profilesRoot = path.join(tmpRoot, 'profiles');
    const platform = process.platform;

    try {
      const realGeminiDir = path.join(fakeRealHome, '.gemini');
      const realConfigDir = path.join(realGeminiDir, 'config');
      const realAntigravityDir = path.join(realGeminiDir, 'antigravity');
      const realUserDataDir = resolveAntigravityUserDataDir(fakeRealHome, platform);

      fs.mkdirSync(realConfigDir, { recursive: true });
      fs.mkdirSync(realAntigravityDir, { recursive: true });
      fs.mkdirSync(path.join(realUserDataDir, 'User'), { recursive: true });

      // Seed canonical host software settings + sensitive/account fields
      fs.writeFileSync(
        path.join(realConfigDir, 'config.json'),
        JSON.stringify({
          plugins: {
            'obsidian-prism': { enabled: true },
            swarm: { enabled: true },
          },
          sidecars: {
            'obsidian-prism/daemon': { projectId: 'host-prism', schemaVersion: 1 },
          },
          userSettings: {
            themeMode: 'THEME_MODE_DARK',
            enableSoundsForSpecialEvents: true,
            verboseConversationSteps: true,
            permissionPreset: 'AGENT_PERMISSION_PRESET_BALANCED',
            accountEmail: 'owner@example.com',
            oauthToken: 'host-secret-token',
          },
          auth: { refreshToken: 'host-refresh' },
        }),
        'utf8',
      );
      fs.writeFileSync(
        path.join(realConfigDir, 'mcp_config.json'),
        JSON.stringify({ mcpServers: { initial: { command: 'node' } } }),
        'utf8',
      );
      fs.writeFileSync(
        path.join(realConfigDir, 'obsidian-prism-thought.json'),
        JSON.stringify({ mode: 'compact' }),
        'utf8',
      );
      fs.writeFileSync(path.join(realGeminiDir, 'GEMINI.md'), '# Initial global rules\n', 'utf8');
      fs.writeFileSync(
        path.join(realGeminiDir, 'settings.json'),
        JSON.stringify({
          mcpServers: { pencil: { command: '/usr/local/bin/pencil' } },
          hooks: { SessionStart: [{ matcher: '*' }] },
          security: { auth: { selectedType: 'oauth-personal' } },
        }),
        'utf8',
      );
      fs.writeFileSync(
        path.join(realAntigravityDir, 'antigravity_state.pbtxt'),
        [
          'post_onboarding: {',
          '  completed_steps: POST_ONBOARDING_STEP_TYPE_MANAGER_WELCOME',
          '}',
          'seen_nuxs: {',
          '  uids: 24',
          '  uids: 27',
          '}',
          'agent_onboarding_completed: AGENT_ONBOARDING_STATE_COMPLETED',
          'last_selected_agent_model: MODEL_PLACEHOLDER_M500',
          'installation_uuid: "real-host-uuid"',
        ].join('\n') + '\n',
        'utf8',
      );
      fs.writeFileSync(
        path.join(realAntigravityDir, 'agyhub_summaries_proto.pb'),
        'proto-initial',
        'utf8',
      );
      fs.writeFileSync(
        path.join(realUserDataDir, 'app_storage.json'),
        JSON.stringify({
          sendMessageShortcut: 'modEnter',
          keepComputerAwake: 'true',
          sidebarWidth: '357',
          projectsOrder: '["p1"]',
          'agy.onboarding.lastLoginUsername': 'owner@example.com',
          'agy.onboarding.lastLoginIsGcpTos': 'false',
          'jetski.browser.history.persist:hub': 'secret-history',
          'antigravity-multi-conversation-layout-v3-old': '{"focusedPaneId":"pane-1"}',
        }),
        'utf8',
      );
      fs.writeFileSync(
        path.join(realUserDataDir, 'window_state.json'),
        JSON.stringify({ x: 100, y: 100, width: 1600, height: 1000, isMaximized: false }),
        'utf8',
      );
      fs.writeFileSync(
        path.join(realUserDataDir, 'User', 'settings.json'),
        JSON.stringify({ 'editor.fontSize': 14 }),
        'utf8',
      );

      const slotA = { id: 'slot-a', nickname: 'Account A', isolationMode: 'isolated' as const };
      const slotB = { id: 'slot-b', nickname: 'Account B', isolationMode: 'isolated' as const };

      // 1) First initialize Slot A: inherits all non-secret settings from realHome
      const builtA = await ensureIsolatedProfileReady(slotA, {
        profilesRootDir: profilesRoot,
        realHome: fakeRealHome,
        shareConversationsAndProjects: true,
        shareGlobalCustomizations: true,
        symlinkShellConfig: false,
        platform,
      });

      const slotACfgPath = path.join(builtA.profileHome, '.gemini', 'config', 'config.json');
      const slotAUserDataDir = resolveAntigravityUserDataDir(builtA.profileHome, platform);
      const slotAAppStoragePath = path.join(slotAUserDataDir, 'app_storage.json');
      const slotAStatePath = path.join(
        builtA.profileHome,
        '.gemini',
        'antigravity',
        'antigravity_state.pbtxt',
      );

      const initialSlotACfg = JSON.parse(fs.readFileSync(slotACfgPath, 'utf8'));
      expect(initialSlotACfg.userSettings.themeMode).toBe('THEME_MODE_DARK');
      expect(initialSlotACfg.userSettings.enableSoundsForSpecialEvents).toBe(true);
      expect(initialSlotACfg.userSettings.accountEmail).toBeUndefined();
      expect(initialSlotACfg.userSettings.oauthToken).toBeUndefined();
      expect(initialSlotACfg.auth).toBeUndefined();

      const initialSlotAStorage = JSON.parse(fs.readFileSync(slotAAppStoragePath, 'utf8'));
      expect(initialSlotAStorage.sendMessageShortcut).toBe('modEnter');
      expect(initialSlotAStorage['agy.onboarding.lastLoginUsername']).toBeUndefined();
      expect(initialSlotAStorage['jetski.browser.history.persist:hub']).toBeUndefined();

      const initialSlotAState = fs.readFileSync(slotAStatePath, 'utf8');
      expect(initialSlotAState).not.toContain('real-host-uuid');
      expect(initialSlotAState).toContain('MODEL_PLACEHOLDER_M500');

      const initialSlotAGeminiSettings = JSON.parse(
        fs.readFileSync(path.join(builtA.profileHome, '.gemini', 'settings.json'), 'utf8'),
      );
      expect(initialSlotAGeminiSettings.mcpServers.pencil.command).toBe('/usr/local/bin/pencil');
      expect(initialSlotAGeminiSettings.security).toBeUndefined();

      // 2) Pre-populate Slot B with its own account identity & local auth keys
      const builtB = await ensureIsolatedProfileReady(slotB, {
        profilesRootDir: profilesRoot,
        realHome: fakeRealHome,
        shareConversationsAndProjects: true,
        shareGlobalCustomizations: true,
        symlinkShellConfig: false,
        platform,
      });
      const slotBUserDataDir = resolveAntigravityUserDataDir(builtB.profileHome, platform);
      const slotBAppStoragePath = path.join(slotBUserDataDir, 'app_storage.json');
      const slotBCfgPath = path.join(builtB.profileHome, '.gemini', 'config', 'config.json');
      const slotBStatePath = path.join(
        builtB.profileHome,
        '.gemini',
        'antigravity',
        'antigravity_state.pbtxt',
      );
      fs.writeFileSync(
        slotBAppStoragePath,
        JSON.stringify({
          sendMessageShortcut: 'modEnter',
          'agy.onboarding.lastLoginUsername': 'beta@gmail.com',
          'agy.onboarding.lastLoginIsGcpTos': 'true',
        }),
        'utf8',
      );
      fs.writeFileSync(
        slotBCfgPath,
        JSON.stringify({
          ...JSON.parse(fs.readFileSync(slotBCfgPath, 'utf8')),
          auth: { refreshToken: 'beta-local-secret' },
        }),
        'utf8',
      );
      fs.writeFileSync(
        slotBStatePath,
        `${fs.readFileSync(slotBStatePath, 'utf8')}installation_uuid: "slot-b-uuid"\n`,
        'utf8',
      );

      // 3) Simulate user editing software configuration while running Account A
      fs.writeFileSync(
        slotACfgPath,
        JSON.stringify({
          plugins: {
            'obsidian-prism': { enabled: false },
            swarm: { enabled: true },
            'chrome-devtools-plugin': { enabled: true },
          },
          sidecars: {
            'obsidian-prism/daemon': { projectId: 'host-prism', schemaVersion: 1 },
          },
          userSettings: {
            themeMode: 'THEME_MODE_LIGHT',
            enableSoundsForSpecialEvents: false,
            permissionPreset: 'AGENT_PERMISSION_PRESET_TURBO',
            // verboseConversationSteps intentionally deleted/reset in Slot A
          },
        }),
        'utf8',
      );
      fs.writeFileSync(
        slotAAppStoragePath,
        JSON.stringify({
          sendMessageShortcut: 'enter',
          keepComputerAwake: 'false',
          defaultLinkOpenTarget: 'external',
          sidebarWidth: '412',
          projectsOrder: '["p2","p1"]',
          'agy.onboarding.lastLoginUsername': 'alpha@gmail.com',
          'agy.onboarding.lastLoginIsGcpTos': 'true',
          'antigravity-multi-conversation-layout-v3-new': '{"focusedPaneId":"pane-2"}',
        }),
        'utf8',
      );
      fs.writeFileSync(
        path.join(slotAUserDataDir, 'window_state.json'),
        JSON.stringify({ x: 10, y: 20, width: 1920, height: 1080, isMaximized: true }),
        'utf8',
      );
      fs.writeFileSync(
        slotAStatePath,
        [
          'post_onboarding: {',
          '  completed_steps: POST_ONBOARDING_STEP_TYPE_ADD_WORKSPACE',
          '}',
          'seen_nuxs: {',
          '  uids: 99',
          '}',
          'agent_onboarding_completed: AGENT_ONBOARDING_STATE_COMPLETED',
          'last_selected_agent_model: MODEL_PLACEHOLDER_M999',
          'installation_uuid: "slot-a-uuid"',
          'product_skin: PRODUCT_SKIN_DEVELOPER',
        ].join('\n') + '\n',
        'utf8',
      );
      fs.writeFileSync(
        path.join(builtA.profileHome, '.gemini', 'config', 'obsidian-prism-thought.json'),
        JSON.stringify({ mode: 'expanded' }),
        'utf8',
      );
      fs.writeFileSync(
        path.join(slotAUserDataDir, 'User', 'settings.json'),
        JSON.stringify({ 'editor.fontSize': 16 }),
        'utf8',
      );
      // Simulate atomic write replacing symlinks with regular files in Slot A
      const slotAMcp = path.join(builtA.profileHome, '.gemini', 'config', 'mcp_config.json');
      fs.unlinkSync(slotAMcp);
      fs.writeFileSync(
        slotAMcp,
        JSON.stringify({ mcpServers: { updatedInA: { command: 'npx' } } }),
        'utf8',
      );
      const slotAGeminiMd = path.join(builtA.profileHome, '.gemini', 'GEMINI.md');
      fs.unlinkSync(slotAGeminiMd);
      fs.writeFileSync(slotAGeminiMd, '# Updated rules from Slot A\n', 'utf8');
      const slotAProto = path.join(
        builtA.profileHome,
        '.gemini',
        'antigravity',
        'agyhub_summaries_proto.pb',
      );
      fs.unlinkSync(slotAProto);
      fs.writeFileSync(slotAProto, 'proto-updated-in-slot-a', 'utf8');
      // Add a new rule inside shared rules dir
      fs.writeFileSync(
        path.join(builtA.profileHome, '.gemini', 'config', 'rules', 'custom-rule.md'),
        '# Custom rule\n',
        'utf8',
      );

      // 4) Switch Account A -> Account B: flush A -> realHome, then pull realHome -> B
      await syncProfileConfigToHost(builtA.profileHome, {
        realHome: fakeRealHome,
        shareConversationsAndProjects: true,
        shareGlobalCustomizations: true,
        authoritative: true,
        platform,
      });

      await ensureIsolatedProfileReady(slotB, {
        profilesRootDir: profilesRoot,
        realHome: fakeRealHome,
        shareConversationsAndProjects: true,
        shareGlobalCustomizations: true,
        symlinkShellConfig: false,
        isProfileInUse: false,
        configSyncMode: 'pull-from-host',
        platform,
      });

      // Verify both realHome (System) and Slot B received every software setting from Slot A
      const hostCfgAfter = JSON.parse(fs.readFileSync(path.join(realConfigDir, 'config.json'), 'utf8'));
      const slotBCfgAfter = JSON.parse(fs.readFileSync(slotBCfgPath, 'utf8'));
      for (const cfg of [hostCfgAfter, slotBCfgAfter]) {
        expect(cfg.userSettings.themeMode).toBe('THEME_MODE_LIGHT');
        expect(cfg.userSettings.enableSoundsForSpecialEvents).toBe(false);
        expect(cfg.userSettings.permissionPreset).toBe('AGENT_PERMISSION_PRESET_TURBO');
        expect(cfg.userSettings.verboseConversationSteps).toBeUndefined();
        expect(cfg.plugins['obsidian-prism'].enabled).toBe(false);
        expect(cfg.plugins['chrome-devtools-plugin'].enabled).toBe(true);
      }
      // Verify host & Slot B preserved their own sensitive/auth keys
      expect(hostCfgAfter.userSettings.accountEmail).toBe('owner@example.com');
      expect(hostCfgAfter.userSettings.oauthToken).toBe('host-secret-token');
      expect(hostCfgAfter.auth.refreshToken).toBe('host-refresh');
      expect(slotBCfgAfter.userSettings.accountEmail).toBeUndefined();
      expect(slotBCfgAfter.auth.refreshToken).toBe('beta-local-secret');

      // Verify app_storage.json synced UI preferences while preserving per-account login identity
      const hostStorageAfter = JSON.parse(
        fs.readFileSync(path.join(realUserDataDir, 'app_storage.json'), 'utf8'),
      );
      const slotBStorageAfter = JSON.parse(fs.readFileSync(slotBAppStoragePath, 'utf8'));
      for (const storage of [hostStorageAfter, slotBStorageAfter]) {
        expect(storage.sendMessageShortcut).toBe('enter');
        expect(storage.keepComputerAwake).toBe('false');
        expect(storage.defaultLinkOpenTarget).toBe('external');
        expect(storage.sidebarWidth).toBe('412');
        expect(storage.projectsOrder).toBe('["p2","p1"]');
        expect(storage['antigravity-multi-conversation-layout-v3-old']).toBeTruthy();
        expect(storage['antigravity-multi-conversation-layout-v3-new']).toBeTruthy();
      }
      expect(hostStorageAfter['agy.onboarding.lastLoginUsername']).toBe('owner@example.com');
      expect(slotBStorageAfter['agy.onboarding.lastLoginUsername']).toBe('beta@gmail.com');
      expect(slotBStorageAfter['agy.onboarding.lastLoginIsGcpTos']).toBe('true');

      // Verify window_state.json, antigravity_state.pbtxt, Obsidian Prism, IDE User/settings.json
      expect(
        JSON.parse(fs.readFileSync(path.join(slotBUserDataDir, 'window_state.json'), 'utf8')).width,
      ).toBe(1920);
      expect(
        JSON.parse(fs.readFileSync(path.join(slotBUserDataDir, 'User', 'settings.json'), 'utf8'))[
          'editor.fontSize'
        ],
      ).toBe(16);
      expect(
        JSON.parse(
          fs.readFileSync(
            path.join(builtB.profileHome, '.gemini', 'config', 'obsidian-prism-thought.json'),
            'utf8',
          ),
        ).mode,
      ).toBe('expanded');

      const hostStateAfter = fs.readFileSync(
        path.join(realAntigravityDir, 'antigravity_state.pbtxt'),
        'utf8',
      );
      const slotBStateAfter = fs.readFileSync(slotBStatePath, 'utf8');
      expect(hostStateAfter).toContain('installation_uuid: "real-host-uuid"');
      expect(slotBStateAfter).toContain('installation_uuid: "slot-b-uuid"');
      for (const stateTxt of [hostStateAfter, slotBStateAfter]) {
        expect(stateTxt).toContain('MODEL_PLACEHOLDER_M999');
        expect(stateTxt).toContain('PRODUCT_SKIN_DEVELOPER');
        expect(stateTxt).toContain('uids: 24');
        expect(stateTxt).toContain('uids: 99');
        expect(stateTxt).toContain('POST_ONBOARDING_STEP_TYPE_MANAGER_WELCOME');
        expect(stateTxt).toContain('POST_ONBOARDING_STEP_TYPE_ADD_WORKSPACE');
      }

      // Verify atomic-write recovery for mcp_config.json, GEMINI.md, agyhub_summaries_proto.pb, rules
      expect(
        JSON.parse(
          fs.readFileSync(
            path.join(builtB.profileHome, '.gemini', 'config', 'mcp_config.json'),
            'utf8',
          ),
        ).mcpServers.updatedInA.command,
      ).toBe('npx');
      expect(fs.readFileSync(path.join(builtB.profileHome, '.gemini', 'GEMINI.md'), 'utf8')).toBe(
        '# Updated rules from Slot A\n',
      );
      expect(
        fs.readFileSync(
          path.join(builtB.profileHome, '.gemini', 'antigravity', 'agyhub_summaries_proto.pb'),
          'utf8',
        ),
      ).toBe('proto-updated-in-slot-a');
      expect(
        fs.existsSync(
          path.join(builtB.profileHome, '.gemini', 'config', 'rules', 'custom-rule.md'),
        ),
      ).toBe(true);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  }, 20000);

  it('overlays legacy pre-upgrade isolated slot config onto host without wiping existing host settings', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-legacy-overlay-'));
    const fakeRealHome = path.join(tmpRoot, 'real-home');
    const legacySlotHome = path.join(tmpRoot, 'profiles', 'legacy-slot');
    const platform = 'linux';

    try {
      fs.mkdirSync(path.join(fakeRealHome, '.gemini', 'config'), { recursive: true });
      fs.mkdirSync(path.join(legacySlotHome, '.gemini', 'config'), { recursive: true });
      // Also test mixed casing on Linux: host uses `Antigravity`, slot uses `antigravity`
      const hostAppDir = path.join(fakeRealHome, '.config', 'Antigravity');
      const slotAppDir = path.join(legacySlotHome, '.config', 'antigravity');
      fs.mkdirSync(hostAppDir, { recursive: true });
      fs.mkdirSync(slotAppDir, { recursive: true });

      fs.writeFileSync(
        path.join(fakeRealHome, '.gemini', 'config', 'config.json'),
        JSON.stringify({
          userSettings: {
            themeMode: 'THEME_MODE_DARK',
            enableSoundsForSpecialEvents: true,
            orchestratorModel: 'MODEL_OLD',
          },
        }),
        'utf8',
      );
      fs.writeFileSync(
        path.join(hostAppDir, 'app_storage.json'),
        JSON.stringify({
          sendMessageShortcut: 'modEnter',
          sidebarWidth: '357',
        }),
        'utf8',
      );

      // Legacy slot (no .agy-manager-config-synced marker) only has partial settings
      fs.writeFileSync(
        path.join(legacySlotHome, '.gemini', 'config', 'config.json'),
        JSON.stringify({
          userSettings: {
            orchestratorModel: 'MODEL_NEW',
          },
        }),
        'utf8',
      );
      fs.writeFileSync(
        path.join(slotAppDir, 'app_storage.json'),
        JSON.stringify({
          defaultLinkOpenTarget: 'external',
        }),
        'utf8',
      );

      await syncProfileConfigToHost(legacySlotHome, {
        realHome: fakeRealHome,
        shareConversationsAndProjects: true,
        shareGlobalCustomizations: true,
        authoritative: true,
        platform,
      });

      const mergedHostCfg = JSON.parse(
        fs.readFileSync(path.join(fakeRealHome, '.gemini', 'config', 'config.json'), 'utf8'),
      );
      expect(mergedHostCfg.userSettings.orchestratorModel).toBe('MODEL_NEW');
      expect(mergedHostCfg.userSettings.themeMode).toBe('THEME_MODE_DARK');
      expect(mergedHostCfg.userSettings.enableSoundsForSpecialEvents).toBe(true);

      const mergedHostStorage = JSON.parse(
        fs.readFileSync(path.join(hostAppDir, 'app_storage.json'), 'utf8'),
      );
      expect(mergedHostStorage.defaultLinkOpenTarget).toBe('external');
      expect(mergedHostStorage.sendMessageShortcut).toBe('modEnter');
      expect(mergedHostStorage.sidebarWidth).toBe('357');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('merges antigravity_state.pbtxt preserving destination installation_uuid and unioning NUX sets', () => {
    const src = [
      'post_onboarding: {',
      '  completed_steps: STEP_B',
      '}',
      'seen_nuxs: {',
      '  uids: 10',
      '  uids: 20',
      '}',
      'last_selected_agent_model: MODEL_NEW',
      'installation_uuid: "src-uuid"',
      'auth_token: "should-strip"',
    ].join('\n');
    const dst = [
      'post_onboarding: {',
      '  completed_steps: STEP_A',
      '}',
      'seen_nuxs: {',
      '  uids: 5',
      '  uids: 10',
      '}',
      'installation_uuid: "dst-uuid"',
      'product_skin: PRODUCT_SKIN_DEVELOPER',
    ].join('\n');

    const merged = mergeAntigravityStatePbtxt(src, dst);
    expect(merged).toContain('installation_uuid: "dst-uuid"');
    expect(merged).not.toContain('src-uuid');
    expect(merged).not.toContain('should-strip');
    expect(merged).toContain('MODEL_NEW');
    expect(merged).toContain('PRODUCT_SKIN_DEVELOPER');
    expect(merged).toContain('uids: 10');
    expect(merged).toContain('uids: 20');
    expect(merged).toContain('uids: 5');
    expect(merged).toContain('completed_steps: STEP_A');
    expect(merged).toContain('completed_steps: STEP_B');
  });

  it('stages and deletes isolated profiles asynchronously without blocking or harming shared caches, and cleans stale trash', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-async-rm-'));
    const fakeRealHome = path.join(tmpRoot, 'real-home');
    const profilesRoot = path.join(tmpRoot, 'profiles');

    try {
      fs.mkdirSync(path.join(fakeRealHome, '.cache', 'uv', 'wheels'), { recursive: true });
      fs.mkdirSync(path.join(fakeRealHome, '.npm', '_cacache'), { recursive: true });
      fs.mkdirSync(path.join(fakeRealHome, '.gemini', 'antigravity', 'conversations'), {
        recursive: true,
      });
      fs.writeFileSync(path.join(fakeRealHome, '.cache', 'uv', 'wheels', 'pkg.whl'), 'wheel-data');
      fs.writeFileSync(path.join(fakeRealHome, '.npm', '_cacache', 'index.json'), '{"ok":true}');
      fs.writeFileSync(
        path.join(fakeRealHome, '.gemini', 'antigravity', 'conversations', 'shared.pb'),
        'convo-data',
      );

      const slot = { id: 'async-slot', nickname: 'Async Slot', isolationMode: 'isolated' as const };
      const built = await ensureIsolatedProfileReady(slot, {
        profilesRootDir: profilesRoot,
        realHome: fakeRealHome,
        shareConversationsAndProjects: true,
        shareGlobalCustomizations: true,
        symlinkShellConfig: true,
      });

      // Verify shared .cache/uv and .npm symlinks are established
      expect(fs.lstatSync(path.join(built.profileHome, '.cache', 'uv')).isSymbolicLink()).toBe(true);
      expect(fs.lstatSync(path.join(built.profileHome, '.npm')).isSymbolicLink()).toBe(true);

      // Populate nested real files inside the slot to simulate runtime artifacts
      const nestedDir = path.join(built.profileHome, 'Library', 'Application Support', 'Antigravity', 'Cache');
      fs.mkdirSync(nestedDir, { recursive: true });
      fs.writeFileSync(path.join(nestedDir, 'blob.bin'), 'cached-bytes');

      const audits: string[] = [];
      const { stagedPath, cleanupPromise } = await stageAndRemoveIsolatedProfileDirAsync(
        slot,
        profilesRoot,
        {
          realHome: fakeRealHome,
          onAudit: (entry) => audits.push(`${entry.operation}:${entry.status}`),
        },
      );

      // Immediately after staging resolves, profileHome is gone and stagedPath exists in .trash
      expect(fs.existsSync(built.profileHome)).toBe(false);
      expect(stagedPath).toBeTruthy();
      expect(stagedPath!).toContain(path.join(fs.realpathSync(profilesRoot), '.trash'));

      await cleanupPromise;

      expect(fs.existsSync(stagedPath!)).toBe(false);
      expect(audits).toContain('remove isolated profile dir:ok');

      // Shared caches and conversations in fakeRealHome remain completely intact
      expect(
        fs.readFileSync(path.join(fakeRealHome, '.cache', 'uv', 'wheels', 'pkg.whl'), 'utf8'),
      ).toBe('wheel-data');
      expect(
        fs.readFileSync(path.join(fakeRealHome, '.npm', '_cacache', 'index.json'), 'utf8'),
      ).toBe('{"ok":true}');
      expect(
        fs.readFileSync(
          path.join(fakeRealHome, '.gemini', 'antigravity', 'conversations', 'shared.pb'),
          'utf8',
        ),
      ).toBe('convo-data');

      // Verify startup trash cleanup removes leftover directories under <profilesRoot>/.trash/
      const staleDir = path.join(profilesRoot, '.trash', 'stale-slot-123');
      fs.mkdirSync(path.join(staleDir, 'nested'), { recursive: true });
      fs.writeFileSync(path.join(staleDir, 'nested', 'old.dat'), 'old');

      await cleanupStaleProfileTrash(profilesRoot);
      expect(fs.existsSync(staleDir)).toBe(false);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  }, 20000);

  it('losslessly prunes deleted GUI conversations from agyhub_summaries_proto.pb while keeping active and CLI entries', () => {
    const encodeVarint = (n: number): Buffer => {
      const bytes: number[] = [];
      let v = n >>> 0;
      while (v >= 0x80) {
        bytes.push((v & 0x7f) | 0x80);
        v >>>= 7;
      }
      bytes.push(v);
      return Buffer.from(bytes);
    };
    const encodeBytesField = (fieldNum: number, payload: Buffer | string): Buffer => {
      const buf = typeof payload === 'string' ? Buffer.from(payload, 'utf8') : payload;
      return Buffer.concat([encodeVarint((fieldNum << 3) | 2), encodeVarint(buf.length), buf]);
    };
    const encodeVarintField = (fieldNum: number, value: number): Buffer =>
      Buffer.concat([encodeVarint((fieldNum << 3) | 0), encodeVarint(value)]);
    const encodeMapEntry = (id: string, summaryFields: Buffer[]): Buffer => {
      const valBuf = Buffer.concat(summaryFields);
      const entryBuf = Buffer.concat([encodeBytesField(1, id), encodeBytesField(2, valBuf)]);
      return encodeBytesField(1, entryBuf);
    };

    const activeId = '11111111-1111-4111-8111-111111111111';
    const deletedGuiId = '22222222-2222-4222-8222-222222222222';
    const cliSourceId = '33333333-3333-4333-8333-333333333333';
    const cliField2Id = '44444444-4444-4444-8444-444444444444';

    const field2CliIndex = encodeBytesField(
      2,
      Buffer.concat([encodeBytesField(1, cliField2Id), encodeVarintField(2, 1795748620)]),
    );
    const unknownField = encodeBytesField(7, 'preserve-me');

    const rawProto = Buffer.concat([
      encodeMapEntry(activeId, [encodeBytesField(1, 'Active Conversation')]),
      encodeMapEntry(deletedGuiId, [encodeBytesField(1, 'Deleted Conversation')]),
      encodeMapEntry(cliSourceId, [encodeVarintField(20, 17)]),
      encodeMapEntry(cliField2Id, [encodeBytesField(4, 'cli-step-uuid')]),
      field2CliIndex,
      unknownField,
    ]);

    const pruned = pruneDeletedConversationsFromSummaryProto(rawProto, new Set([activeId]));
    expect(pruned.removedIds).toEqual([deletedGuiId]);
    expect(pruned.buffer.includes(activeId)).toBe(true);
    expect(pruned.buffer.includes(deletedGuiId)).toBe(false);
    expect(pruned.buffer.includes(cliSourceId)).toBe(true);
    expect(pruned.buffer.includes(cliField2Id)).toBe(true);
    expect(pruned.buffer.includes('preserve-me')).toBe(true);

    // Non-protobuf fixtures must fail-safe and remain untouched
    const textFixture = Buffer.from('proto-v1', 'utf8');
    const safeRes = pruneDeletedConversationsFromSummaryProto(textFixture, new Set([activeId]));
    expect(safeRes.removedIds).toEqual([]);
    expect(safeRes.buffer.equals(textFixture)).toBe(true);
  });

  it('prevents deleted conversations from resurrecting across probes and account switches', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-del-convo-'));
    const fakeRealHome = path.join(tmpRoot, 'real-home');
    const profilesRoot = path.join(tmpRoot, 'profiles');
    const platform = process.platform;

    const encodeVarint = (n: number): Buffer => {
      const bytes: number[] = [];
      let v = n >>> 0;
      while (v >= 0x80) {
        bytes.push((v & 0x7f) | 0x80);
        v >>>= 7;
      }
      bytes.push(v);
      return Buffer.from(bytes);
    };
    const encodeBytesField = (fieldNum: number, payload: Buffer | string): Buffer => {
      const buf = typeof payload === 'string' ? Buffer.from(payload, 'utf8') : payload;
      return Buffer.concat([encodeVarint((fieldNum << 3) | 2), encodeVarint(buf.length), buf]);
    };
    const encodeVarintField = (fieldNum: number, value: number): Buffer =>
      Buffer.concat([encodeVarint((fieldNum << 3) | 0), encodeVarint(value)]);
    const encodeMapEntry = (id: string, summaryFields: Buffer[]): Buffer =>
      encodeBytesField(
        1,
        Buffer.concat([encodeBytesField(1, id), encodeBytesField(2, Buffer.concat(summaryFields))]),
      );

    try {
      const realAntigravityDir = path.join(fakeRealHome, '.gemini', 'antigravity');
      const realConvosDir = path.join(realAntigravityDir, 'conversations');
      const realUserDataDir = resolveAntigravityUserDataDir(fakeRealHome, platform);
      fs.mkdirSync(realConvosDir, { recursive: true });
      fs.mkdirSync(path.join(fakeRealHome, '.gemini', 'config'), { recursive: true });
      fs.mkdirSync(realUserDataDir, { recursive: true });

      const activeId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
      const deletedId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
      const cliId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

      // Only activeId exists as a physical conversation trajectory file
      fs.writeFileSync(path.join(realConvosDir, `${activeId}.db`), 'active-db', 'utf8');

      const protoBeforeDelete = Buffer.concat([
        encodeMapEntry(activeId, [encodeBytesField(1, 'Active Chat')]),
        encodeMapEntry(deletedId, [encodeBytesField(1, 'Deleted Chat')]),
        encodeMapEntry(cliId, [encodeVarintField(20, 17)]),
      ]);
      const protoAfterDeleteInSlotA = Buffer.concat([
        encodeMapEntry(activeId, [encodeBytesField(1, 'Active Chat')]),
        encodeMapEntry(cliId, [encodeVarintField(20, 17)]),
      ]);

      // Host still has stale deletedId in proto and app_storage
      fs.writeFileSync(path.join(realAntigravityDir, 'agyhub_summaries_proto.pb'), protoBeforeDelete);
      fs.writeFileSync(
        path.join(realUserDataDir, 'app_storage.json'),
        JSON.stringify({
          sendMessageShortcut: 'enter',
          [`antigravity-multi-conversation-layout-v3-${activeId}`]: '{"focusedPaneId":"p1"}',
          [`antigravity-multi-conversation-layout-v3-${deletedId}`]: '{"focusedPaneId":"p2"}',
          'aux-pane-session': JSON.stringify({
            conversationPanes: {
              [activeId]: { tabs: [] },
              [deletedId]: { tabs: [] },
            },
          }),
        }),
        'utf8',
      );

      const hasSqlite3 = process.platform === 'darwin' && fs.existsSync('/usr/bin/sqlite3');
      const realDbPath = path.join(realAntigravityDir, 'conversation_summaries.db');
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
      if (hasSqlite3) {
        execFileSync('/usr/bin/sqlite3', [
          realDbPath,
          `${schemaSql}
          INSERT INTO conversation_summaries (conversation_id, title, step_count, last_modified_time, workspace_uris, source, last_user_input_time, app_data_dir)
          VALUES ('${activeId}', 'Active Chat', 5, '2026-12-01T10:00:00Z', '[]', '', '2026-12-01T10:00:00Z', 'antigravity'),
                 ('${deletedId}', 'Deleted Chat', 9, '2026-12-01T11:00:00Z', '[]', '', '2026-12-01T11:00:00Z', 'antigravity'),
                 ('${cliId}', '', 0, '0001-01-01 00:00:00+00:00', '[]', 'CORTEX_TRAJECTORY_SOURCE_CLI', '0001-01-01 00:00:00+00:00', 'antigravity');`,
        ]);
      }

      const slotA = { id: 'slot-a', nickname: 'Slot A', isolationMode: 'isolated' as const };
      const slotB = { id: 'slot-b', nickname: 'Slot B', isolationMode: 'isolated' as const };

      const builtA = await ensureIsolatedProfileReady(slotA, {
        profilesRootDir: profilesRoot,
        realHome: fakeRealHome,
        shareConversationsAndProjects: true,
        shareGlobalCustomizations: true,
        symlinkShellConfig: false,
        platform,
      });
      const builtB = await ensureIsolatedProfileReady(slotB, {
        profilesRootDir: profilesRoot,
        realHome: fakeRealHome,
        shareConversationsAndProjects: true,
        shareGlobalCustomizations: true,
        symlinkShellConfig: false,
        platform,
      });

      // Slot A deletes deletedId cleanly (atomic rewrite breaks proto symlink)
      const slotAProto = path.join(builtA.profileHome, '.gemini', 'antigravity', 'agyhub_summaries_proto.pb');
      fs.unlinkSync(slotAProto);
      fs.writeFileSync(slotAProto, protoAfterDeleteInSlotA);
      const slotAUserDataDir = resolveAntigravityUserDataDir(builtA.profileHome, platform);
      fs.writeFileSync(
        path.join(slotAUserDataDir, 'app_storage.json'),
        JSON.stringify({
          sendMessageShortcut: 'enter',
          [`antigravity-multi-conversation-layout-v3-${activeId}`]: '{"focusedPaneId":"p1"}',
          'aux-pane-session': JSON.stringify({ conversationPanes: { [activeId]: { tabs: [] } } }),
        }),
        'utf8',
      );

      // Meanwhile Slot B has a NEWER stale regular proto & stale DB & deleted layout key
      const slotBProto = path.join(builtB.profileHome, '.gemini', 'antigravity', 'agyhub_summaries_proto.pb');
      fs.unlinkSync(slotBProto);
      fs.writeFileSync(slotBProto, protoBeforeDelete);
      const slotBDb = path.join(builtB.profileHome, '.gemini', 'antigravity', 'conversation_summaries.db');
      if (hasSqlite3) {
        fs.unlinkSync(slotBDb);
        execFileSync('/usr/bin/sqlite3', [
          slotBDb,
          `${schemaSql}
          INSERT INTO conversation_summaries (conversation_id, title, step_count, last_modified_time, workspace_uris, source, last_user_input_time, app_data_dir)
          VALUES ('${activeId}', 'Active Chat', 5, '2026-12-01T10:00:00Z', '[]', '', '2026-12-01T10:00:00Z', 'antigravity'),
                 ('${deletedId}', 'Deleted Chat', 9, '2026-12-01T12:00:00Z', '[]', '', '2026-12-01T12:00:00Z', 'antigravity'),
                 ('${cliId}', '', 0, '0001-01-01 00:00:00+00:00', '[]', 'CORTEX_TRAJECTORY_SOURCE_CLI', '0001-01-01 00:00:00+00:00', 'antigravity');`,
        ]);
      }
      const future = new Date(Date.now() + 30_000);
      fs.utimesSync(slotBProto, future, future);
      const slotBUserDataDir = resolveAntigravityUserDataDir(builtB.profileHome, platform);
      fs.writeFileSync(
        path.join(slotBUserDataDir, 'app_storage.json'),
        JSON.stringify({
          sendMessageShortcut: 'enter',
          [`antigravity-multi-conversation-layout-v3-${deletedId}`]: '{"focusedPaneId":"p2"}',
          'aux-pane-session': JSON.stringify({ conversationPanes: { [deletedId]: { tabs: [] } } }),
        }),
        'utf8',
      );

      // 1) Pre-quit probe on Slot B (skipPushSummariesToHost: true) must NOT taint Slot B's un-symlinked state onto host
      await ensureIsolatedProfileReady(slotB, {
        profilesRootDir: profilesRoot,
        realHome: fakeRealHome,
        shareConversationsAndProjects: true,
        shareGlobalCustomizations: true,
        symlinkShellConfig: false,
        skipPushSummariesToHost: true,
        platform,
      });

      // 2) Switch flow: Flush Slot A -> host authoritatively, then pull-from-host -> Slot B
      await syncProfileConfigToHost(builtA.profileHome, {
        realHome: fakeRealHome,
        shareConversationsAndProjects: true,
        shareGlobalCustomizations: true,
        authoritative: true,
        platform,
      });
      await ensureIsolatedProfileReady(slotB, {
        profilesRootDir: profilesRoot,
        realHome: fakeRealHome,
        shareConversationsAndProjects: true,
        shareGlobalCustomizations: true,
        symlinkShellConfig: false,
        isProfileInUse: false,
        configSyncMode: 'pull-from-host',
        platform,
      });

      // Assert host & Slot B both point to clean caches free of deletedId
      const hostProtoBuf = fs.readFileSync(path.join(realAntigravityDir, 'agyhub_summaries_proto.pb'));
      expect(hostProtoBuf.includes(activeId)).toBe(true);
      expect(hostProtoBuf.includes(cliId)).toBe(true);
      expect(hostProtoBuf.includes(deletedId)).toBe(false);
      expect(fs.lstatSync(slotBProto).isSymbolicLink()).toBe(true);

      if (hasSqlite3) {
        const dbIds = execFileSync(
          '/usr/bin/sqlite3',
          ['-batch', '-noheader', '-cmd', '.mode list', realDbPath, 'SELECT conversation_id FROM conversation_summaries ORDER BY conversation_id;'],
          { encoding: 'utf8' },
        )
          .trim()
          .split(/\r?\n/);
        expect(dbIds).toEqual([activeId, cliId]);
        expect(fs.lstatSync(slotBDb).isSymbolicLink()).toBe(true);
      }

      const hostAppStorage = JSON.parse(
        fs.readFileSync(path.join(realUserDataDir, 'app_storage.json'), 'utf8'),
      );
      const slotBAppStorage = JSON.parse(
        fs.readFileSync(path.join(slotBUserDataDir, 'app_storage.json'), 'utf8'),
      );
      for (const st of [hostAppStorage, slotBAppStorage]) {
        expect(st[`antigravity-multi-conversation-layout-v3-${deletedId}`]).toBeUndefined();
        expect(st[`antigravity-multi-conversation-layout-v3-${activeId}`]).toBeTruthy();
        const auxPanes = JSON.parse(st['aux-pane-session']).conversationPanes;
        expect(auxPanes[deletedId]).toBeUndefined();
        expect(auxPanes[activeId]).toBeDefined();
      }

      // 3) Host-level pruning helper also cleans orphaned GUI rows if system mode deleted a file
      fs.writeFileSync(path.join(realAntigravityDir, 'agyhub_summaries_proto.pb'), protoBeforeDelete);
      await pruneHostDeletedConversationCaches({ realHome: fakeRealHome, platform });
      const prunedHostProto = fs.readFileSync(path.join(realAntigravityDir, 'agyhub_summaries_proto.pb'));
      expect(prunedHostProto.includes(deletedId)).toBe(false);
      expect(prunedHostProto.includes(activeId)).toBe(true);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  }, 20000);
});
