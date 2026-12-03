import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getMessages } from '../shared/i18n';
import { QUOTA_REFRESH_INTERVALS } from '../shared/types';
import type { AccountProfile, AccountSaveInput, AppSettings, ResolvedLanguage } from '../shared/types';
import { DEFAULT_ANTIGRAVITY_APP_PATH } from './antigravityApp';
import { getDefaultProfilesRootDir } from './envIsolation';

export interface StoreData {
  version: 1;
  activeAccountId: string | null;
  accounts: AccountProfile[];
  settings: AppSettings;
  migrations?: {
    defaultTerminalLogin?: boolean;
  };
}

export const ACCOUNT_COLOR_PALETTE = [
  '#3b82f6',
  '#10b981',
  '#8b5cf6',
  '#f59e0b',
  '#ec4899',
  '#06b6d4',
  '#ef4444',
];

export function isAutoPlaceholderNickname(nickname: string): boolean {
  const trimmed = nickname.trim();
  return /^账号\s+\d+$/.test(trimmed) || /^Account\s+\d+$/i.test(trimmed);
}

export function generateNextAccountDefaults(
  existingAccounts: AccountProfile[],
  lang: ResolvedLanguage = 'zh-CN',
): {
  nickname: string;
  color: string;
} {
  const prefix = lang === 'en' ? 'Account' : '账号';
  const usedNames = new Set(existingAccounts.map((a) => a.nickname.trim()));
  let index = 1;
  while (usedNames.has(`${prefix} ${index}`)) {
    index++;
  }
  return {
    nickname: `${prefix} ${index}`,
    color: ACCOUNT_COLOR_PALETTE[existingAccounts.length % ACCOUNT_COLOR_PALETTE.length],
  };
}

function normalizeWarmupSchedule(value: unknown): AppSettings['warmupSchedule'] {
  const flags = value && typeof value === 'object' ? value as Partial<AppSettings['warmupSchedule']> : {};
  // Migrate saved settings from the previous single-window selector.
  return { 'five-hour': value === 'five-hour' || flags['five-hour'] === true,
    weekly: value === 'weekly' || flags.weekly === true };
}

export function createDefaultSettings(): AppSettings {
  return {
    agyPathOverride: '',
    antigravityAppPath: DEFAULT_ANTIGRAVITY_APP_PATH,
    profilesRootDir: getDefaultProfilesRootDir(),
    defaultAuthMode: 'terminal-login',
    quotaRefreshMinutes: 0,
    extraLaunchArgs: '',
    postRestartCommand: '',
    postRestartCommands: [],
    shareConversationsAndProjects: true,
    shareGlobalCustomizations: true,
    symlinkShellConfig: true,
    autoRestoreActiveAccount: true,
    showTrayAccount: false,
    warmupSchedule: normalizeWarmupSchedule(undefined),
    theme: 'system',
    language: 'auto',
  };
}

function normalizeQuotaInterval(value: number): number {
  return QUOTA_REFRESH_INTERVALS.some((interval) => interval === value) ? value : 0;
}

function createDefaultStore(): StoreData {
  return {
    version: 1,
    activeAccountId: null,
    accounts: [],
    settings: createDefaultSettings(),
    migrations: {
      defaultTerminalLogin: true,
    },
  };
}

/**
 * Local JSON profile store.
 * Stores strictly user profile metadata, isolation mode, and verification timestamps —
 * NEVER OAuth tokens, Keychain data, cookies, or quota/usage telemetry.
 */
export class ProfileStore {
  private readonly filePath: string;
  private data: StoreData;

  constructor(filePath: string) {
    this.filePath = filePath;
    const loaded = this.loadWithMigrationFlag();
    this.data = loaded.data;
    if (loaded.needsPersist) {
      this.persist();
    }
  }

  private loadWithMigrationFlag(): { data: StoreData; needsPersist: boolean } {
    const defaults = createDefaultSettings();
    try {
      if (!fs.existsSync(this.filePath)) {
        return { data: createDefaultStore(), needsPersist: false };
      }
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<StoreData>;
      const mergedSettings: AppSettings = {
        ...defaults,
        ...(parsed.settings ?? {}),
      };
      mergedSettings.quotaRefreshMinutes = normalizeQuotaInterval(mergedSettings.quotaRefreshMinutes);
      let needsPersist = false;
      const migrations = {
        ...(parsed.migrations ?? {}),
      };

      // One-time upgrade migration: switch legacy default 'oauth-personal' to 'terminal-login' (`agy acp --login`),
      // while preserving any future manual override back to browser OAuth.
      if (migrations.defaultTerminalLogin !== true) {
        if (mergedSettings.defaultAuthMode === 'oauth-personal') {
          mergedSettings.defaultAuthMode = 'terminal-login';
        }
        migrations.defaultTerminalLogin = true;
        needsPersist = true;
      }

      if (
        (!Array.isArray(mergedSettings.postRestartCommands) ||
          mergedSettings.postRestartCommands.length === 0) &&
        typeof mergedSettings.postRestartCommand === 'string' &&
        mergedSettings.postRestartCommand.trim().length > 0
      ) {
        mergedSettings.postRestartCommands = [
          {
            id: crypto.randomUUID(),
            name: '重启后命令',
            command: mergedSettings.postRestartCommand.trim(),
            enabled: true,
          },
        ];
        needsPersist = true;
      }
      if (!Array.isArray(mergedSettings.postRestartCommands)) {
        mergedSettings.postRestartCommands = [];
      }
      mergedSettings.warmupSchedule = normalizeWarmupSchedule(mergedSettings.warmupSchedule);
      return {
        data: {
          version: 1,
          activeAccountId:
            typeof parsed.activeAccountId === 'string' ? parsed.activeAccountId : null,
          accounts: Array.isArray(parsed.accounts) ? parsed.accounts : [],
          settings: mergedSettings,
          migrations,
        },
        needsPersist,
      };
    } catch {
      return { data: createDefaultStore(), needsPersist: false };
    }
  }

  private persist(): void {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(this.data, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.filePath);
  }

  getState(): StoreData {
    return {
      version: 1,
      activeAccountId: this.data.activeAccountId,
      accounts: this.data.accounts.map((a) => ({ ...a })),
      settings: { ...this.data.settings },
      ...(this.data.migrations ? { migrations: { ...this.data.migrations } } : {}),
    };
  }

  listAccounts(): AccountProfile[] {
    return this.data.accounts.map((a) => ({ ...a }));
  }

  getAccount(id: string): AccountProfile | undefined {
    return this.data.accounts.find((a) => a.id === id);
  }

  getActiveAccountId(): string | null {
    return this.data.activeAccountId;
  }

  getSettings(): AppSettings {
    return { ...this.data.settings };
  }

  upsertAccount(input: AccountSaveInput, lang: ResolvedLanguage = 'zh-CN'): AccountProfile {
    const msgs = getMessages(lang).store;
    const nickname = input.nickname.trim();
    if (!nickname) {
      throw new Error(msgs.emptyNicknameError);
    }

    if (input.plan !== undefined && !['unknown', 'free', 'pro', 'ultra'].includes(input.plan)) {
      throw new Error('Unsupported account plan');
    }

    // Only one account can be bound to the shared system default environment
    if (input.isolationMode === 'system') {
      const existingSystem = this.data.accounts.find(
        (a) => a.isolationMode === 'system' && a.id !== input.id,
      );
      if (existingSystem) {
        throw new Error(msgs.systemSlotExistsError(existingSystem.nickname));
      }
    }

    if (input.id) {
      const idx = this.data.accounts.findIndex((a) => a.id === input.id);
      if (idx !== -1) {
        const existing = this.data.accounts[idx];
        const updated: AccountProfile = {
          ...existing,
          nickname,
          emailHint: input.emailHint?.trim() || undefined,
          note: input.note?.trim() || undefined,
          color: input.color || existing.color,
          isolationMode: existing.isolationMode, // keep isolation mode immutable once created
          preferredAuthMode: input.preferredAuthMode,
          plan: input.plan ?? existing.plan,
        };
        this.data.accounts[idx] = updated;
        this.persist();
        return { ...updated };
      }
    }

    const created: AccountProfile = {
      id: input.id || crypto.randomUUID(),
      nickname,
      emailHint: input.emailHint?.trim() || undefined,
      note: input.note?.trim() || undefined,
      color: input.color || '#3b82f6',
      isolationMode: input.isolationMode,
      preferredAuthMode: input.preferredAuthMode,
      plan: input.plan,
      createdAt: new Date().toISOString(),
    };
    this.data.accounts.push(created);
    this.persist();
    return { ...created };
  }

  deleteAccount(id: string): void {
    this.data.accounts = this.data.accounts.filter((a) => a.id !== id);
    if (this.data.activeAccountId === id) {
      this.data.activeAccountId = null;
    }
    this.persist();
  }

  setActiveAccount(id: string | null): void {
    if (id !== null && !this.data.accounts.some((a) => a.id === id)) {
      throw new Error(`Account "${id}" not found`);
    }
    this.data.activeAccountId = id;
    if (id !== null) {
      const idx = this.data.accounts.findIndex((a) => a.id === id);
      if (idx !== -1) {
        this.data.accounts[idx] = {
          ...this.data.accounts[idx],
          lastSwitchedAt: new Date().toISOString(),
        };
      }
    }
    this.persist();
  }

  setAccountDisabled(id: string, disabled: boolean): void {
    const account = this.getAccount(id);
    if (!account || Boolean(account.disabled) === disabled) return;
    account.disabled = disabled || undefined;
    this.persist();
  }

  markQuotaRestriction(id: string, restricted: boolean): void {
    const account = this.getAccount(id);
    if (!account || Boolean(account.quotaRestricted) === restricted) return;
    account.quotaRestricted = restricted || undefined;
    this.persist();
  }

  markVerified(id: string): void {
    const idx = this.data.accounts.findIndex((a) => a.id === id);
    if (idx === -1) return;
    this.data.accounts[idx] = {
      ...this.data.accounts[idx],
      lastVerifiedAt: new Date().toISOString(),
    };
    this.persist();
  }

  syncDetectedIdentity(id: string, email: string): AccountProfile | undefined {
    const trimmedEmail = email.trim();
    if (!trimmedEmail) return this.getAccount(id);
    const idx = this.data.accounts.findIndex((a) => a.id === id);
    if (idx === -1) return undefined;

    const existing = this.data.accounts[idx];
    let nextNickname = existing.nickname;

    if (isAutoPlaceholderNickname(existing.nickname)) {
      const localPart = trimmedEmail.split('@')[0]?.trim();
      if (localPart) {
        const localUsedElsewhere = this.data.accounts.some(
          (a) => a.id !== id && a.nickname.trim() === localPart,
        );
        nextNickname = localUsedElsewhere ? trimmedEmail : localPart;
      } else {
        nextNickname = trimmedEmail;
      }
    }

    const updated: AccountProfile = {
      ...existing,
      nickname: nextNickname,
      emailHint: trimmedEmail,
    };
    this.data.accounts[idx] = updated;
    this.persist();
    return { ...updated };
  }

  updateSettings(partial: Partial<AppSettings>): AppSettings {
    this.data.settings = {
      ...this.data.settings,
      ...partial,
      warmupSchedule: normalizeWarmupSchedule(partial.warmupSchedule ?? this.data.settings.warmupSchedule),
    };
    this.data.settings.quotaRefreshMinutes = normalizeQuotaInterval(this.data.settings.quotaRefreshMinutes);
    this.persist();
    return { ...this.data.settings };
  }
}
