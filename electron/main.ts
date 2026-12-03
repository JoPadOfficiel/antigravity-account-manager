import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  app,
  BrowserWindow,
  clipboard,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  shell,
  Tray,
} from 'electron';
import {
  detectLanguageFromLocale,
  getLanguageDisplayLabel,
  getMessages,
  resolveLanguage,
} from '../shared/i18n';
import type {
  AccountProfile,
  AccountSaveInput,
  AntigravityAppStatus,
  AppSettings,
  AppStateSnapshot,
  AuditEntry,
  AuthMode,
  LoginStartInput,
  PostRestartCommandItem,
  PostRestartHooksResult,
  ProfileSessionStatus,
  QuotaStatus,
  ResolvedLanguage,
  RuntimeInfo,
  SwitchStartInput,
  UpdateState,
  WorkflowState,
  WarmupStatus,
} from '../shared/types';
import { buildBaseEnv, getAgyVersion, resolveAgyBinary } from './acp/binary';
import { isServiceRestriction, quotaBaseEnv, QuotaReadError, readAccountQuotas } from './quota';
import { AcpClient, TerminalLoginSession } from './acp/client';
import {
  extractPreservedLaunchArgs,
  extractRemoteDebuggingPort,
  findAppProcessPids,
  getAntigravityAppStatus,
  hasRemoteDebuggingPortFlag,
  launchAppWithEnv,
  mergeLaunchArgs,
  parseLaunchArgs,
  quitAppGracefully,
  runPostRestartCommands,
} from './antigravityApp';
import {
  buildProfileEnv,
  type BuiltProfileEnv,
  cleanupStaleProfileTrash,
  ensureIsolatedProfileReady,
  getProfileHomeDir,
  pruneHostDeletedConversationCaches,
  stageAndRemoveIsolatedProfileDirAsync,
  syncProfileConfigToHost,
} from './envIsolation';
import * as agyBinary from './acp/binary';
import { WarmupSchedule } from './warmupSchedule';
import { generateNextAccountDefaults, ProfileStore } from './store';
import { formatTrayMenuAccountLabel, formatTraySlotBadge } from './trayLabel';
import {
  checkGitHubLatestRelease,
  launchDetachedApplyScript,
  prepareAndStageMacUpdate,
  RELEASES_PAGE_URL,
  resolveCurrentAppBundlePath,
} from './updater';

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let store: ProfileStore;
let runtimeInfo: RuntimeInfo | null = null;
let appStatus: AntigravityAppStatus | null = null;
let sessionStatuses: Record<string, ProfileSessionStatus> = {};
const quotaStatuses = new Map<string, QuotaStatus>();
let quotaRefreshRunning = false;
let quotaTimer: ReturnType<typeof setInterval> | undefined;
let quitting = false;
let auditLog: AuditEntry[] = [];
let isRefreshing = false;

let workflowState: WorkflowState = {
  kind: 'idle',
  phase: 'idle',
  message: '',
};
const warmupStatuses = new Map<string, WarmupStatus>();
let isWarmingUp = false;
const warmupSchedule = new WarmupSchedule();
let warmupScheduleTimer: ReturnType<typeof setInterval> | undefined;
let warmupScheduleRevision = 0;
let warmupScheduleKey = '';
let isReadingWarmupSchedule = false;
let updateState: UpdateState = {
  phase: 'idle',
  currentVersion: '1.0.2',
  releaseUrl: RELEASES_PAGE_URL,
  message: '',
};
let activeWorkflowAbort: AbortController | null = null;
let activeTerminalSession: TerminalLoginSession | null = null;

const MAX_AUDIT_ENTRIES = 250;
let pendingBroadcastTimer: NodeJS.Timeout | null = null;
let lastTraySignature: string | null = null;

function createTrayTemplateIcon(): Electron.NativeImage {
  const isMac = process.platform === 'darwin';

  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf: Buffer): number => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
      c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, 'ascii');
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([len, typeBuf, data, crcBuf]);
  };

  const sdSegment = (px: number, py: number, ax: number, ay: number, bx: number, by: number) => {
    const pax = px - ax;
    const pay = py - ay;
    const bax = bx - ax;
    const bay = by - ay;
    const denom = bax * bax + bay * bay || 1;
    const h = Math.max(0, Math.min(1, (pax * bax + pay * bay) / denom));
    return Math.hypot(pax - bax * h, pay - bay * h);
  };

  const sdEllipseRing = (px: number, py: number, a: number, b: number, angleRad: number, halfStroke: number) => {
    const cos = Math.cos(angleRad);
    const sin = Math.sin(angleRad);
    const rx = px * cos + py * sin;
    const ry = -px * sin + py * cos;
    const k0 = Math.hypot(rx / a, ry / b);
    const k1 = Math.hypot(rx / (a * a), ry / (b * b));
    const d = k0 * (k0 - 1) / (k1 || 1e-6);
    return Math.abs(d) - halfStroke;
  };

  const renderTrayPng = (size: number): Buffer => {
    const raw = Buffer.alloc(size * (1 + size * 4), 0);
    const half = size / 2;
    const s = size / 36;

    for (let y = 0; y < size; y += 1) {
      const rowOffset = y * (1 + size * 4);
      const py = (y - half + 0.5) / s;
      for (let x = 0; x < size; x += 1) {
        const px = (x - half + 0.5) / s;

        // Tilted orbital ring + 2 account nodes + crisp center delta chevron
        const ringDist = sdEllipseRing(px, py, 14.5, 6.2, -0.58, 1.35);
        const dLeft = sdSegment(px, py, 0, -10.5, -7.2, 8.2) - 1.75;
        const dRight = sdSegment(px, py, 0, -10.5, 7.2, 8.2) - 1.75;
        const dCut = Math.min(dLeft, dRight);

        const dot1 = Math.hypot(px - 10.6, py + 7.2) - 2.35;
        const dot2 = Math.hypot(px + 10.6, py - 7.2) - 2.35;

        const fgDist = Math.min(ringDist, dCut, dot1, dot2);
        const fgAlpha = Math.max(0, Math.min(1, 0.65 - fgDist));

        const pxOffset = rowOffset + 1 + x * 4;
        if (isMac) {
          if (fgAlpha > 0) {
            raw[pxOffset] = 0;
            raw[pxOffset + 1] = 0;
            raw[pxOffset + 2] = 0;
            raw[pxOffset + 3] = Math.round(fgAlpha * 245);
          }
        } else {
          const bgDist = Math.hypot(px, py) - 16.2;
          const bgAlpha = Math.max(0, Math.min(1, 0.7 - bgDist));
          if (bgAlpha <= 0 && fgAlpha <= 0) continue;

          let r = 15;
          let g = 28;
          let b = 56;
          if (ringDist < 0.7) {
            const ra = Math.max(0, Math.min(1, 0.65 - ringDist));
            r = r * (1 - ra) + 96 * ra;
            g = g * (1 - ra) + 195 * ra;
            b = b * (1 - ra) + 250 * ra;
          }
          const coreDist = Math.min(dCut, dot1, dot2);
          if (coreDist < 0.7) {
            const ca = Math.max(0, Math.min(1, 0.65 - coreDist));
            r = r * (1 - ca) + 240 * ca;
            g = g * (1 - ca) + 248 * ca;
            b = b * (1 - ca) + 255 * ca;
          }
          const finalAlpha = Math.max(bgAlpha, fgAlpha);
          raw[pxOffset] = Math.round(r);
          raw[pxOffset + 1] = Math.round(g);
          raw[pxOffset + 2] = Math.round(b);
          raw[pxOffset + 3] = Math.round(finalAlpha * 255);
        }
      }
    }

    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(size, 0);
    ihdr.writeUInt32BE(size, 4);
    ihdr[8] = 8;
    ihdr[9] = 6;
    const idat = zlib.deflateSync(raw);
    return Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk('IHDR', ihdr),
      chunk('IDAT', idat),
      chunk('IEND', Buffer.alloc(0)),
    ]);
  };

  if (isMac) {
    const img = nativeImage.createEmpty();
    img.addRepresentation({ scaleFactor: 1.0, width: 18, height: 18, buffer: renderTrayPng(18) });
    img.addRepresentation({ scaleFactor: 2.0, width: 18, height: 18, buffer: renderTrayPng(36) });
    img.setTemplateImage(true);
    return img;
  }

  return nativeImage.createFromBuffer(renderTrayPng(32));
}

function recordAudit(entry: AuditEntry): void {
  const idx = auditLog.findIndex((item) => item.id === entry.id);
  if (idx !== -1) {
    auditLog[idx] = entry;
  } else {
    auditLog.unshift(entry);
    if (auditLog.length > MAX_AUDIT_ENTRIES) {
      auditLog = auditLog.slice(0, MAX_AUDIT_ENTRIES);
    }
  }
  scheduleBroadcastState();
}

function getSystemLocale(): string {
  try {
    if (typeof app.getPreferredSystemLanguages === 'function') {
      const preferred = app.getPreferredSystemLanguages();
      if (Array.isArray(preferred) && preferred[0]) {
        return preferred[0];
      }
    }
    const appLocale = app.getLocale?.();
    if (appLocale) return appLocale;
  } catch {
    // fallback below
  }
  return Intl.DateTimeFormat().resolvedOptions().locale || 'en-US';
}

function getResolvedLanguage(): ResolvedLanguage {
  const sysLocale = getSystemLocale();
  if (!store) {
    return detectLanguageFromLocale(sysLocale);
  }
  return resolveLanguage(store.getSettings().language, sysLocale);
}

function getProbeCwd(): string {
  return path.join(app.getPath('userData'), 'probe-workspace');
}

function getSnapshotState(): AppStateSnapshot {
  const data = store.getState();
  const systemLocale = getSystemLocale();
  const resolvedLanguage = resolveLanguage(data.settings.language, systemLocale);
  return {
    accounts: data.accounts,
    activeAccountId: data.activeAccountId,
    settings: data.settings,
    runtimeInfo,
    appStatus,
    sessionStatuses: { ...sessionStatuses },
    isRefreshingQuotas: quotaRefreshRunning,
    quotaStatuses: Object.fromEntries(data.accounts.flatMap((account) => {
      const status = quotaStatuses.get(account.id);
      if (account.quotaRestricted) {
        return [[account.id, { entries: [], ...status, error: 'restricted' } as QuotaStatus]];
      }
      return status ? [[account.id, status]] : [];
    })),
    auditLog: [...auditLog],
    workflowState: { ...workflowState },
    updateState: { ...updateState },
    isRefreshing,
    resolvedLanguage,
    systemLocale,
    warmupStatuses: Object.fromEntries(warmupStatuses),
    isWarmingUp,
  };
}

function isUpdateBusy(): boolean {
  return (
    updateState.phase === 'checking' ||
    updateState.phase === 'downloading' ||
    updateState.phase === 'verifying' ||
    updateState.phase === 'installing'
  );
}

function scheduleBroadcastState(delayMs = 40): void {
  if (pendingBroadcastTimer) return;
  pendingBroadcastTimer = setTimeout(() => {
    pendingBroadcastTimer = null;
    broadcastState();
  }, delayMs);
}

function broadcastState(): void {
  if (pendingBroadcastTimer) {
    clearTimeout(pendingBroadcastTimer);
    pendingBroadcastTimer = null;
  }
  const snapshot = getSnapshotState();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('state:updated', snapshot);
  }
  updateTray();
}

function isWorkflowRunning(): boolean {
  return (
    workflowState.phase !== 'idle' &&
    workflowState.phase !== 'done' &&
    workflowState.phase !== 'error' &&
    workflowState.phase !== 'cancelled'
  );
}

const accountRequests = new Map<string, Set<() => void>>();

function accountCanRun(id: string): boolean {
  const account = store.getAccount(id);
  return Boolean(account && !account.disabled);
}

function trackAccountRequest(id: string, cancel: () => void): () => void {
  const pending = accountRequests.get(id) ?? new Set();
  pending.add(cancel);
  accountRequests.set(id, pending);
  return () => {
    pending.delete(cancel);
    if (!pending.size && accountRequests.get(id) === pending) accountRequests.delete(id);
  };
}

async function readProfileQuotas(accountId: string, executable: string, env: NodeJS.ProcessEnv) {
  if (!accountCanRun(accountId)) throw new QuotaReadError('unavailable');
  const controller = new AbortController();
  const detach = trackAccountRequest(accountId, () => controller.abort());
  try {
    return await readAccountQuotas(executable, env, getProbeCwd(), controller.signal);
  } finally {
    detach();
  }
}

async function refreshQuotas(accountId?: string): Promise<AppStateSnapshot> {
  if (quitting || quotaRefreshRunning || isWarmingUp || isWorkflowRunning() || isRefreshing) return getSnapshotState();
  const settings = store.getSettings();
  const accounts = store.listAccounts().filter((account) =>
    !account.disabled && (accountId === undefined ? !account.quotaRestricted : account.id === accountId) &&
    sessionStatuses[account.id]?.authenticated === true,
  );
  if (!accounts.length) return getSnapshotState();

  quotaRefreshRunning = true;
  broadcastState();
  try {
    const agyPath = resolveAgyBinary(settings.agyPathOverride);
    // Query one account at a time and never retry a failed report on another profile.
    for (const account of accounts) {
      if (quitting || isWorkflowRunning() || isRefreshing ||
          store.getSettings().profilesRootDir !== settings.profilesRootDir) break;
      const session = sessionStatuses[account.id];
      if (!session?.authenticated || !accountCanRun(account.id)) continue;
      const stillCurrent = () => !quitting && !isWorkflowRunning() &&
        accountCanRun(account.id) && sessionStatuses[account.id] === session &&
        store.getSettings().profilesRootDir === settings.profilesRootDir;
      const startedAt = Date.now();
      const audit = (status: 'ok' | 'error', detail: string) => recordAudit({
        id: crypto.randomUUID(), timestamp: new Date().toISOString(), source: 'CLI_QUOTA',
        operation: `Read model quotas (${account.nickname})`, status, detail,
        durationMs: Date.now() - startedAt,
      });
      try {
        const built = buildProfileEnv(account, {
          profilesRootDir: settings.profilesRootDir,
          baseEnv: quotaBaseEnv(buildBaseEnv()),
        });
        if (!agyPath || session.profileHome !== built.profileHome) throw new QuotaReadError('unavailable');
        const entries = await readProfileQuotas(account.id, agyPath, built.env);
        if (stillCurrent()) {
          store.markQuotaRestriction(account.id, false);
          quotaStatuses.set(account.id, { entries, updatedAt: new Date().toISOString() });
          audit('ok', `${entries.length} quota windows`);
        }
      } catch (error) {
        if (stillCurrent()) {
          const previous = quotaStatuses.get(account.id);
          const restricted = error instanceof QuotaReadError && error.kind === 'restricted';
          if (restricted) store.markQuotaRestriction(account.id, true);
          quotaStatuses.set(account.id, { entries: [], ...previous, error: restricted ? 'restricted' : 'unavailable' });
          audit('error', restricted ? 'Antigravity reported a service restriction' : 'No valid quota report');
        }
      }
      scheduleBroadcastState();
    }
  } finally {
    quotaRefreshRunning = false;
    broadcastState();
  }
  return getSnapshotState();
}

function scheduleQuotaRefresh(): void {
  clearInterval(quotaTimer);
  quotaTimer = undefined;
  const minutes = store.getSettings().quotaRefreshMinutes;
  if (minutes > 0) {
    quotaTimer = setInterval(() => { void refreshQuotas().catch(() => undefined); }, minutes * 60_000);
  }
}

function enrichAppStatusWithAccount(status: AntigravityAppStatus): AntigravityAppStatus {
  if (!status.running || !status.runningProfileHome) {
    return { ...status, runningAccountId: null };
  }
  const settings = store.getSettings();
  const matched = store.listAccounts().find(
    (acc) => getProfileHomeDir(acc, settings.profilesRootDir) === status.runningProfileHome,
  );
  return {
    ...status,
    runningAccountId: matched?.id ?? null,
  };
}

function isAccountCurrentlyRunning(
  account: Pick<AccountProfile, 'id' | 'isolationMode'>,
  profilesRootDir: string,
): boolean {
  if (!appStatus?.running || !appStatus.runningProfileHome) {
    return false;
  }
  return getProfileHomeDir(account, profilesRootDir) === appStatus.runningProfileHome;
}

function updateTray(): void {
  if (!tray) return;
  const data = store.getState();
  const sysLocale = getSystemLocale();
  const lang = resolveLanguage(data.settings.language, sysLocale);
  const detectedLangLabel = getLanguageDisplayLabel(detectLanguageFromLocale(sysLocale));
  const trayMsgs = getMessages(lang).tray;

  const signature = JSON.stringify({
    activeAccountId: data.activeAccountId,
    accounts: data.accounts.map((a) => ({
      id: a.id,
      nickname: a.nickname,
      emailHint: a.emailHint ?? '',
      disabled: a.disabled === true,
      auth: sessionStatuses[a.id]?.authenticated === true,
    })),
    quotaRefreshRunning,
    isWarmingUp,
    restrictedAccounts: data.accounts.filter((account) => account.quotaRestricted || warmupStatuses.get(account.id)?.state === 'restricted').map((account) => account.id),
    running: Boolean(appStatus?.running),
    isRefreshing,
    workflowBusy: isWorkflowRunning(),
    updateBusy: isUpdateBusy(),
    showTrayAccount: data.settings.showTrayAccount,
    language: data.settings.language,
    lang,
    detectedLangLabel,
  });
  if (signature === lastTraySignature) {
    return;
  }
  lastTraySignature = signature;

  const activeIdx = data.activeAccountId
    ? data.accounts.findIndex((a) => a.id === data.activeAccountId)
    : -1;
  const active = activeIdx >= 0 ? data.accounts[activeIdx] : undefined;
  const activeSlotIndex = activeIdx >= 0 ? activeIdx + 1 : null;

  tray.setToolTip(
    active
      ? `Antigravity Account Manager · ${active.nickname}${active.emailHint && active.emailHint !== active.nickname ? ` (${active.emailHint})` : ''}`
      : 'Antigravity Account Manager',
  );

  if (process.platform === 'darwin') {
    if (data.settings.showTrayAccount) {
      tray.setTitle(formatTraySlotBadge(activeSlotIndex), { fontType: 'monospaced' });
    } else {
      tray.setTitle('');
    }
  }

  const menuItems: Electron.MenuItemConstructorOptions[] = [
    {
      label:
        active && activeSlotIndex
          ? trayMsgs.currentPrefix(
              formatTrayMenuAccountLabel(
                active.nickname,
                activeSlotIndex,
                active.emailHint,
                trayMsgs.unnamedAccount,
              ),
            )
          : trayMsgs.noActive,
      enabled: false,
    },
    {
      label: appStatus?.running ? trayMsgs.appRunning : trayMsgs.appStopped,
      enabled: false,
    },
    { type: 'separator' },
  ];

  const switchable = data.accounts.map((account, idx) => ({ account, idx }))
    .filter(({ account }) => !account.disabled);
  if (switchable.length > 0) {
    menuItems.push({
      label: trayMsgs.switchAccount,
      submenu: switchable.map(({ account: acc, idx }) => {
        const status = sessionStatuses[acc.id];
        const readyTag = status?.authenticated ? '✓' : '○';
        return {
          label: `${acc.id === data.activeAccountId ? '● ' : '   '}#${idx + 1} ${acc.nickname}  ${readyTag}`,
          enabled: !isWorkflowRunning(),
          click: () => {
            showMainWindow();
            void startSwitchAndRestart({ accountId: acc.id });
          },
        };
      }),
    });
  } else {
    menuItems.push({
      label: trayMsgs.noAccounts,
      enabled: false,
    });
  }

  const quotaAccounts = data.accounts.filter((account) => !account.disabled && !account.quotaRestricted && sessionStatuses[account.id]?.authenticated === true);
  const canRunFromTray = !isRefreshing && !quotaRefreshRunning && !isWarmingUp && !isWorkflowRunning();
  menuItems.push(
    {
      label: trayMsgs.addAccount,
      enabled: !isWorkflowRunning(),
      click: () => {
        showMainWindow();
        void startQuickAddAccount({ restartAfterLogin: false });
      },
    },
    {
      label: quotaRefreshRunning ? trayMsgs.refreshingQuotas : trayMsgs.refreshQuotas,
      enabled: canRunFromTray && quotaAccounts.length > 0,
      click: () => { void refreshQuotas().catch(() => undefined); },
    },
    {
      label: isWarmingUp ? trayMsgs.warmingUp : trayMsgs.warmUpAll,
      enabled: canRunFromTray && quotaAccounts.some(isWarmupEligible),
      click: () => { void runWarmups().catch(() => undefined); },
    },
    {
      label: isRefreshing ? trayMsgs.refreshing : trayMsgs.refresh,
      enabled: canRunFromTray,
      click: () => {
        void refreshAll();
      },
    },
    {
      label: isUpdateBusy() ? trayMsgs.updating : trayMsgs.checkUpdate,
      enabled: !isUpdateBusy(),
      click: () => {
        showMainWindow();
        void checkAndAutoUpdate({ autoInstall: true });
      },
    },
    { type: 'separator' },
    ...(process.platform === 'darwin'
      ? [
          {
            label: trayMsgs.showTraySlot,
            type: 'checkbox' as const,
            checked: data.settings.showTrayAccount,
            click: (item: Electron.MenuItem) => {
              store.updateSettings({ showTrayAccount: item.checked });
              broadcastState();
            },
          },
        ]
      : []),
    {
      label: trayMsgs.languageMenu,
      submenu: [
        {
          label: trayMsgs.languageFollowSystem(detectedLangLabel),
          type: 'radio',
          checked: data.settings.language === 'auto',
          click: () => {
            store.updateSettings({ language: 'auto' });
            broadcastState();
          },
        },
        {
          label: '简体中文',
          type: 'radio',
          checked: data.settings.language === 'zh-CN',
          click: () => {
            store.updateSettings({ language: 'zh-CN' });
            broadcastState();
          },
        },
        {
          label: 'English',
          type: 'radio',
          checked: data.settings.language === 'en',
          click: () => {
            store.updateSettings({ language: 'en' });
            broadcastState();
          },
        },
      ],
    },
    {
      label: trayMsgs.openPanel,
      click: () => showMainWindow(),
    },
    {
      label: trayMsgs.quit,
      click: () => app.quit(),
    },
  );

  tray.setContextMenu(Menu.buildFromTemplate(menuItems));
}

async function runWithConcurrency<T>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  const workerCount = Math.max(1, Math.min(limit, items.length));
  let nextIndex = 0;
  const workers = Array.from({ length: workerCount }, async () => {
    while (nextIndex < items.length) {
      const idx = nextIndex++;
      await fn(items[idx]);
    }
  });
  await Promise.all(workers);
}

async function probeAccountInternal(
  account: AccountProfile,
  agyPath: string,
  settings: AppSettings,
  options?: { builtEnv?: BuiltProfileEnv },
): Promise<ProfileSessionStatus> {
  if (!accountCanRun(account.id)) {
    const fallbackBuilt = buildProfileEnv(account, { profilesRootDir: settings.profilesRootDir });
    return {
      accountId: account.id,
      authenticated: false,
      supportsLogout: false,
      checkedAt: new Date().toISOString(),
      profileHome: fallbackBuilt.profileHome,
      envPreview: fallbackBuilt.envPreview,
    };
  }

  const built =
    options?.builtEnv ??
    (account.isolationMode === 'isolated'
      ? await ensureIsolatedProfileReady(account, {
          profilesRootDir: settings.profilesRootDir,
          shareConversationsAndProjects: settings.shareConversationsAndProjects,
          shareGlobalCustomizations: settings.shareGlobalCustomizations,
          symlinkShellConfig: settings.symlinkShellConfig,
          isProfileInUse: isAccountCurrentlyRunning(account, settings.profilesRootDir),
          skipPushSummariesToHost: true,
          onAudit: recordAudit,
        })
      : buildProfileEnv(account, { profilesRootDir: settings.profilesRootDir }));

  if (!accountCanRun(account.id)) {
    return { accountId: account.id, authenticated: false, supportsLogout: false,
      checkedAt: new Date().toISOString(), profileHome: built.profileHome, envPreview: built.envPreview };
  }

  const client = new AcpClient({
    agyPath,
    env: built.env,
    onAudit: recordAudit,
  });

  const detachProbe = trackAccountRequest(account.id, () => { void client.close(); });
  try {
    const initRes = await client.initialize();
    const probe = await client.probeAuthStatus(getProbeCwd());

    // Account may have been deleted while ACP subprocess was running
    if (!accountCanRun(account.id)) {
      return {
        accountId: account.id,
        authenticated: false,
        supportsLogout: false,
        checkedAt: new Date().toISOString(),
        profileHome: built.profileHome,
        envPreview: built.envPreview,
      };
    }

    if (probe.authenticated) {
      store.markVerified(account.id);
      if (probe.email) {
        store.syncDetectedIdentity(account.id, probe.email);
      }
    }

    if (runtimeInfo && !runtimeInfo.acpServerVersion && initRes.agentInfo?.version) {
      runtimeInfo = {
        ...runtimeInfo,
        acpServerVersion: initRes.agentInfo.version,
      };
    }

    const status: ProfileSessionStatus = {
      accountId: account.id,
      authenticated: probe.authenticated,
      detectedEmail: probe.email,
      supportsLogout: initRes.agentCapabilities?.auth?.logout !== undefined,
      checkedAt: new Date().toISOString(),
      profileHome: built.profileHome,
      envPreview: built.envPreview,
    };
    if (accountCanRun(account.id)) {
      sessionStatuses[account.id] = status;
    }
    return status;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (accountCanRun(account.id) && isServiceRestriction(msg)) store.markQuotaRestriction(account.id, true);
    const status: ProfileSessionStatus = {
      accountId: account.id,
      authenticated: false,
      supportsLogout: false,
      checkedAt: new Date().toISOString(),
      profileHome: built.profileHome,
      envPreview: built.envPreview,
      error: msg,
    };
    if (accountCanRun(account.id)) {
      sessionStatuses[account.id] = status;
    }
    return status;
  } finally {
    detachProbe();
    await client.close();
  }
}

async function refreshAll(): Promise<AppStateSnapshot> {
  if (isRefreshing) {
    return getSnapshotState();
  }
  isRefreshing = true;
  broadcastState();

  try {
    const settings = store.getSettings();
    const agyPath = resolveAgyBinary(settings.agyPathOverride);
    const [agyVersion, rawAppStatus] = await Promise.all([
      agyPath ? getAgyVersion(agyPath) : Promise.resolve(null),
      getAntigravityAppStatus(settings.antigravityAppPath),
    ]);
    appStatus = enrichAppStatusWithAccount(rawAppStatus);

    runtimeInfo = {
      platform: process.platform,
      agyPath,
      agyVersion,
      acpServerVersion: runtimeInfo?.acpServerVersion ?? null,
      realHome: os.homedir(),
      profilesRootDir: settings.profilesRootDir,
      checkedAt: new Date().toISOString(),
      error: agyPath ? undefined : getMessages(getResolvedLanguage()).main.agyNotFoundDetail,
    };
    scheduleBroadcastState();

    if (agyPath) {
      const accounts = store.listAccounts().filter((account) => !account.disabled);
      await runWithConcurrency(accounts, 3, async (acc) => {
        await probeAccountInternal(acc, agyPath, settings);
        scheduleBroadcastState();
      });
    }

    return getSnapshotState();
  } finally {
    isRefreshing = false;
    broadcastState();
  }
}

async function probeSingleAccount(accountId: string): Promise<AppStateSnapshot> {
  const m = getMessages(getResolvedLanguage()).main;
  const settings = store.getSettings();
  const agyPath = resolveAgyBinary(settings.agyPathOverride);
  const account = store.getAccount(accountId);
  if (!account) {
    throw new Error(m.accountNotFound);
  }
  appStatus = enrichAppStatusWithAccount(await getAntigravityAppStatus(settings.antigravityAppPath));
  if (!agyPath) {
    throw new Error(m.agyCliNotFound);
  }
  await probeAccountInternal(account, agyPath, settings);
  broadcastState();
  return getSnapshotState();
}

async function executeAcpLoginInProfile(
  target: AccountProfile,
  authMode: AuthMode,
  agyPath: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
): Promise<void> {
  const m = getMessages(getResolvedLanguage()).main;
  if (authMode === 'terminal-login') {
    let terminalArgs = ['acp', '--login'];
    const probeClient = new AcpClient({ agyPath, env, onAudit: recordAudit });
    try {
      const initRes = await probeClient.initialize();
      const termMethod = initRes.authMethods?.find((m) => m.id === 'terminal-login');
      if (termMethod?.args?.length) {
        terminalArgs = ['acp', ...termMethod.args];
      }
    } catch {
      // keep default ['acp', '--login']
    } finally {
      await probeClient.close();
    }

    workflowState = {
      ...workflowState,
      phase: 'awaiting_auth',
      authMode,
      message: m.terminalLoginMsg(target.nickname, target.emailHint),
      terminalOutput: m.terminalLoginOutputInit,
    };
    broadcastState();

    const termSession = new TerminalLoginSession({
      agyPath,
      args: terminalArgs,
      env,
      onAudit: recordAudit,
    });
    activeTerminalSession = termSession;
    try {
      await termSession.start({
        onOutput: (fullOutput, detectedUrl) => {
          workflowState = {
            ...workflowState,
            terminalOutput: fullOutput,
            detectedUrl: detectedUrl ?? workflowState.detectedUrl,
          };
          scheduleBroadcastState();
        },
      });
    } finally {
      activeTerminalSession = null;
    }
    return;
  }

  workflowState = {
    ...workflowState,
    phase: 'awaiting_auth',
    authMode,
    message: m.browserLoginMsg(target.nickname, target.emailHint),
  };
  broadcastState();

  const authClient = new AcpClient({
    agyPath,
    env,
    onAudit: recordAudit,
    onAuthUrl: (url) => {
      if (workflowState.detectedUrl !== url) {
        workflowState = {
          ...workflowState,
          detectedUrl: url,
        };
        broadcastState();
      }
    },
  });
  try {
    await authClient.initialize();
    await authClient.authenticate(authMode, signal);
  } finally {
    await authClient.close();
  }
}

function getEffectivePostRestartCommands(settings: AppSettings): PostRestartCommandItem[] {
  if (settings.postRestartCommands && settings.postRestartCommands.length > 0) {
    return settings.postRestartCommands;
  }
  if (settings.postRestartCommand.trim()) {
    return [
      {
        id: 'legacy-post-cmd',
        name: getMessages(getResolvedLanguage()).main.defaultCommandName,
        command: settings.postRestartCommand.trim(),
        enabled: true,
      },
    ];
  }
  return [];
}

function formatHookWarningSuffix(hooksResult?: PostRestartHooksResult): string {
  if (!hooksResult || hooksResult.failed.length === 0) return '';
  const lang = getResolvedLanguage();
  const failedNames = hooksResult.failed.map((f) => f.name).join(lang === 'zh-CN' ? '、' : ', ');
  return getMessages(lang).main.hookFailureNote(hooksResult.failed.length, failedNames);
}

async function restartAntigravityForAccount(
  target: AccountProfile,
  settings: AppSettings,
  envPreview: Record<string, string>,
  options?: { preserveTargetConfig?: boolean },
): Promise<PostRestartHooksResult> {
  const m = getMessages(getResolvedLanguage()).main;
  if (!fs.existsSync(settings.antigravityAppPath)) {
    throw new Error(m.appNotFound(settings.antigravityAppPath));
  }

  let preservedArgs: string[] = [];
  let runningProfileHomeBeforeQuit: string | null = null;
  try {
    const runningProcs = await findAppProcessPids(settings.antigravityAppPath);
    preservedArgs = extractPreservedLaunchArgs(runningProcs);
    if (runningProcs.length > 0) {
      const statusBeforeQuit = await getAntigravityAppStatus(settings.antigravityAppPath);
      runningProfileHomeBeforeQuit = statusBeforeQuit.runningProfileHome ?? null;
    }
  } catch {
    preservedArgs = [];
    runningProfileHomeBeforeQuit = null;
  }
  const launchArgs = mergeLaunchArgs(parseLaunchArgs(settings.extraLaunchArgs), preservedArgs);

  const previousActiveAccount = store.getAccount(store.getActiveAccountId() ?? '');
  const previousActiveHome = previousActiveAccount
    ? getProfileHomeDir(previousActiveAccount, settings.profilesRootDir)
    : null;

  workflowState = {
    ...workflowState,
    phase: 'quitting_app',
    message: m.quittingApp(target.nickname),
  };
  broadcastState();

  await quitAppGracefully(settings.antigravityAppPath, { onAudit: recordAudit });
  appStatus = enrichAppStatusWithAccount(await getAntigravityAppStatus(settings.antigravityAppPath));

  // Flush the previous account's software configuration back to the canonical host store
  // after Antigravity has exited cleanly and persisted all in-memory settings to disk.
  try {
    if (options?.preserveTargetConfig) {
      if (target.isolationMode === 'isolated') {
        const targetHome = getProfileHomeDir(target, settings.profilesRootDir);
        await syncProfileConfigToHost(targetHome, {
          shareConversationsAndProjects: settings.shareConversationsAndProjects,
          shareGlobalCustomizations: settings.shareGlobalCustomizations,
          authoritative: true,
          onAudit: recordAudit,
        });
      }
    } else {
      const sourceProfileHome = runningProfileHomeBeforeQuit ?? previousActiveHome;
      const isAuthoritativeSource = Boolean(runningProfileHomeBeforeQuit);
      if (sourceProfileHome) {
        await syncProfileConfigToHost(sourceProfileHome, {
          shareConversationsAndProjects: settings.shareConversationsAndProjects,
          shareGlobalCustomizations: settings.shareGlobalCustomizations,
          authoritative: isAuthoritativeSource,
          onAudit: recordAudit,
        });
      }
      if (!sourceProfileHome || sourceProfileHome === os.homedir() || target.isolationMode === 'system') {
        await pruneHostDeletedConversationCaches({
          shareConversationsAndProjects: settings.shareConversationsAndProjects,
        });
      }
    }
  } catch {
    // Error details are already captured in the audit log; continue restarting the app.
  }

  if (target.isolationMode === 'isolated') {
    await ensureIsolatedProfileReady(target, {
      profilesRootDir: settings.profilesRootDir,
      shareConversationsAndProjects: settings.shareConversationsAndProjects,
      shareGlobalCustomizations: settings.shareGlobalCustomizations,
      symlinkShellConfig: settings.symlinkShellConfig,
      isProfileInUse: false,
      configSyncMode: 'pull-from-host',
      onAudit: recordAudit,
    });
  }

  workflowState = {
    ...workflowState,
    phase: 'launching_app',
    message: m.launchingApp(envPreview.HOME, launchArgs),
  };
  broadcastState();

  const launchedAtMs = Date.now();
  await launchAppWithEnv(settings.antigravityAppPath, envPreview, {
    launchArgs,
    onAudit: recordAudit,
  });

  store.setActiveAccount(target.id);
  appStatus = enrichAppStatusWithAccount(await getAntigravityAppStatus(settings.antigravityAppPath));

  const hasCdpFlag = hasRemoteDebuggingPortFlag(launchArgs);
  const effectiveCommands = getEffectivePostRestartCommands(settings);

  if (hasCdpFlag || effectiveCommands.some((c) => c.enabled && c.command.trim())) {
    workflowState = {
      ...workflowState,
      message: m.attachingHooks,
    };
    broadcastState();
    return await runPostRestartCommands(effectiveCommands, {
      waitForPort: extractRemoteDebuggingPort(launchArgs),
      hasCdpFlag,
      profileHome: envPreview.HOME,
      launchedAtMs,
      onAudit: recordAudit,
    });
  }

  return { total: 0, succeeded: 0, failed: [] };
}

async function startLoginFlow(input: LoginStartInput): Promise<void> {
  const m = getMessages(getResolvedLanguage()).main;
  if (isWorkflowRunning()) {
    throw new Error(m.operationInProgress);
  }

  const target = store.getAccount(input.accountId);
  if (!target) {
    throw new Error(m.accountNotFound);
  }

  if (target.disabled) return;

  const settings = store.getSettings();
  const agyPath = resolveAgyBinary(settings.agyPathOverride);
  if (!agyPath) {
    workflowState = {
      kind: 'login',
      phase: 'error',
      targetAccountId: target.id,
      authMode: input.authMode,
      message: m.loginFailedTitle,
      error: m.agyCliNotFound,
    };
    broadcastState();
    return;
  }

  const abortController = new AbortController();
  activeWorkflowAbort = abortController;

  try {
    workflowState = {
      kind: 'login',
      phase: 'preparing_env',
      targetAccountId: target.id,
      authMode: input.authMode,
      restartAfterLogin: input.restartAfterLogin,
      message: m.preparingEnvWithKeychain(target.nickname),
    };
    broadcastState();

    const built = await ensureIsolatedProfileReady(target, {
      profilesRootDir: settings.profilesRootDir,
      shareConversationsAndProjects: settings.shareConversationsAndProjects,
      shareGlobalCustomizations: settings.shareGlobalCustomizations,
      symlinkShellConfig: settings.symlinkShellConfig,
      isProfileInUse: isAccountCurrentlyRunning(target, settings.profilesRootDir),
      skipPushSummariesToHost: true,
      onAudit: recordAudit,
    });

    if (abortController.signal.aborted) {
      throw new Error('Cancelled by user');
    }

    await executeAcpLoginInProfile(target, input.authMode, agyPath, built.env, abortController.signal);

    if (abortController.signal.aborted) {
      throw new Error('Cancelled by user');
    }

    workflowState = {
      ...workflowState,
      phase: 'probing',
      message: m.probingSession(target.nickname),
    };
    broadcastState();

    const status = await probeAccountInternal(target, agyPath, settings);
    if (!status.authenticated) {
      throw new Error(m.sessionStillUnauthenticated);
    }

    const latestTarget = store.getAccount(target.id) ?? target;

    let hooksResult: PostRestartHooksResult | undefined;
    if (input.restartAfterLogin) {
      hooksResult = await restartAntigravityForAccount(latestTarget, settings, built.envPreview);
    }

    const hookWarning = formatHookWarningSuffix(hooksResult);
    workflowState = {
      kind: 'login',
      phase: 'done',
      targetAccountId: latestTarget.id,
      authMode: input.authMode,
      restartAfterLogin: input.restartAfterLogin,
      message: input.restartAfterLogin
        ? m.loginSuccessRestarted(latestTarget.nickname, latestTarget.emailHint, hookWarning)
        : m.loginSuccessCached(latestTarget.nickname, latestTarget.emailHint),
    };
    broadcastState();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (abortController.signal.aborted || /cancelled by user/i.test(msg)) {
      workflowState = {
        kind: 'login',
        phase: 'cancelled',
        targetAccountId: target.id,
        authMode: input.authMode,
        message: m.loginCancelled,
      };
    } else {
      workflowState = {
        kind: 'login',
        phase: 'error',
        targetAccountId: target.id,
        authMode: input.authMode,
        message: m.loginErrorTitle,
        error: msg,
      };
    }
    broadcastState();
  } finally {
    activeWorkflowAbort = null;
    activeTerminalSession = null;
  }
}

async function startQuickAddAccount(options?: {
  restartAfterLogin?: boolean;
  authMode?: AuthMode;
}): Promise<void> {
  const lang = getResolvedLanguage();
  const m = getMessages(lang).main;
  if (isWorkflowRunning()) {
    throw new Error(m.operationInProgress);
  }

  const settings = store.getSettings();
  const authMode: AuthMode = options?.authMode ?? settings.defaultAuthMode ?? 'terminal-login';
  const agyPath = resolveAgyBinary(settings.agyPathOverride);
  if (!agyPath) {
    workflowState = {
      kind: 'quick_add',
      phase: 'error',
      authMode,
      autoCreatedAccount: true,
      message: m.quickAddFailedTitle,
      error: m.agyNotFoundDetail,
    };
    broadcastState();
    return;
  }

  const defaults = generateNextAccountDefaults(store.listAccounts(), lang);
  const created = store.upsertAccount(
    {
      nickname: defaults.nickname,
      color: defaults.color,
      isolationMode: 'isolated',
      preferredAuthMode: authMode,
    },
    lang,
  );

  const previewBuilt = buildProfileEnv(created, { profilesRootDir: settings.profilesRootDir });
  sessionStatuses[created.id] = {
    accountId: created.id,
    authenticated: false,
    supportsLogout: true,
    checkedAt: new Date().toISOString(),
    profileHome: previewBuilt.profileHome,
    envPreview: previewBuilt.envPreview,
  };

  const abortController = new AbortController();
  activeWorkflowAbort = abortController;

  try {
    workflowState = {
      kind: 'quick_add',
      phase: 'preparing_env',
      targetAccountId: created.id,
      authMode,
      restartAfterLogin: Boolean(options?.restartAfterLogin),
      autoCreatedAccount: true,
      message: m.quickAddPreparing(created.nickname),
    };
    broadcastState();

    const built = await ensureIsolatedProfileReady(created, {
      profilesRootDir: settings.profilesRootDir,
      shareConversationsAndProjects: settings.shareConversationsAndProjects,
      shareGlobalCustomizations: settings.shareGlobalCustomizations,
      symlinkShellConfig: settings.symlinkShellConfig,
      onAudit: recordAudit,
    });

    if (abortController.signal.aborted) {
      throw new Error('Cancelled by user');
    }

    await executeAcpLoginInProfile(
      created,
      authMode,
      agyPath,
      built.env,
      abortController.signal,
    );

    if (abortController.signal.aborted) {
      throw new Error('Cancelled by user');
    }

    workflowState = {
      ...workflowState,
      phase: 'probing',
      message: m.probingSession(created.nickname),
    };
    broadcastState();

    const status = await probeAccountInternal(created, agyPath, settings);
    if (!status.authenticated) {
      throw new Error(m.sessionStillUnauthenticated);
    }

    const latestCreated = store.getAccount(created.id) ?? created;

    let hooksResult: PostRestartHooksResult | undefined;
    if (options?.restartAfterLogin) {
      hooksResult = await restartAntigravityForAccount(latestCreated, settings, built.envPreview);
    }

    const hookWarning = formatHookWarningSuffix(hooksResult);
    workflowState = {
      kind: 'quick_add',
      phase: 'done',
      targetAccountId: latestCreated.id,
      authMode,
      restartAfterLogin: Boolean(options?.restartAfterLogin),
      autoCreatedAccount: true,
      message: options?.restartAfterLogin
        ? m.quickAddSuccessRestarted(latestCreated.nickname, latestCreated.emailHint, hookWarning)
        : latestCreated.emailHint
          ? m.quickAddSuccessEmail(latestCreated.emailHint, latestCreated.nickname)
          : m.quickAddSuccessGeneric(latestCreated.nickname),
    };
    broadcastState();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isAuthenticated = sessionStatuses[created.id]?.authenticated === true;
    if (!isAuthenticated) {
      try {
        store.deleteAccount(created.id);
      } catch {
        // ignore rollback error
      }
      delete sessionStatuses[created.id];
      void stageAndRemoveIsolatedProfileDirAsync(created, settings.profilesRootDir, {
        onAudit: recordAudit,
      });
    }

    if (abortController.signal.aborted || /cancelled by user/i.test(msg)) {
      workflowState = {
        kind: 'quick_add',
        phase: 'cancelled',
        authMode,
        autoCreatedAccount: true,
        message: m.quickAddCancelled,
      };
    } else {
      workflowState = {
        kind: 'quick_add',
        phase: 'error',
        authMode,
        autoCreatedAccount: true,
        message: m.quickAddErrorTitle,
        error: msg,
      };
    }
    broadcastState();
  } finally {
    activeWorkflowAbort = null;
    activeTerminalSession = null;
  }
}

async function startSwitchAndRestart(
  input: SwitchStartInput,
  internalOptions?: { preserveTargetConfig?: boolean },
): Promise<void> {
  const m = getMessages(getResolvedLanguage()).main;
  if (isWorkflowRunning()) {
    throw new Error(m.operationInProgress);
  }

  const target = store.getAccount(input.accountId);
  if (!target) {
    throw new Error(m.accountNotFound);
  }

  if (target.disabled) return;

  const settings = store.getSettings();
  const agyPath = resolveAgyBinary(settings.agyPathOverride);
  if (!agyPath) {
    workflowState = {
      kind: 'switch',
      phase: 'error',
      targetAccountId: target.id,
      message: m.switchFailedTitle,
      error: m.agyCliNotFound,
    };
    broadcastState();
    return;
  }

  const authMode = input.authModeOverride ?? target.preferredAuthMode;
  const abortController = new AbortController();
  activeWorkflowAbort = abortController;

  try {
    workflowState = {
      kind: 'switch',
      phase: 'preparing_env',
      targetAccountId: target.id,
      authMode,
      restartAfterLogin: true,
      message: m.preparingSwitchEnv(target.nickname),
    };
    broadcastState();

    const built = await ensureIsolatedProfileReady(target, {
      profilesRootDir: settings.profilesRootDir,
      shareConversationsAndProjects: settings.shareConversationsAndProjects,
      shareGlobalCustomizations: settings.shareGlobalCustomizations,
      symlinkShellConfig: settings.symlinkShellConfig,
      isProfileInUse: isAccountCurrentlyRunning(target, settings.profilesRootDir),
      skipPushSummariesToHost: true,
      onAudit: recordAudit,
    });

    workflowState = {
      ...workflowState,
      phase: 'probing',
      message: m.checkingExistingSession(target.nickname),
    };
    broadcastState();

    let status = await probeAccountInternal(target, agyPath, settings, { builtEnv: built });

    if (!status.authenticated) {
      // First time for this slot (or expired session): authenticate via `agy acp`, then restart app.
      await executeAcpLoginInProfile(target, authMode, agyPath, built.env, abortController.signal);
      if (abortController.signal.aborted) {
        throw new Error('Cancelled by user');
      }
      workflowState = {
        ...workflowState,
        phase: 'probing',
        message: m.verifyingFreshSession(target.nickname),
      };
      broadcastState();
      status = await probeAccountInternal(target, agyPath, settings, { builtEnv: built });
      if (!status.authenticated) {
        throw new Error(m.freshSessionUnauthenticated);
      }
    }

    if (abortController.signal.aborted) {
      throw new Error('Cancelled by user');
    }

    const latestTarget = store.getAccount(target.id) ?? target;

    const hooksResult = await restartAntigravityForAccount(latestTarget, settings, built.envPreview, {
      preserveTargetConfig: internalOptions?.preserveTargetConfig,
    });
    const hookWarning = formatHookWarningSuffix(hooksResult);

    workflowState = {
      kind: 'switch',
      phase: 'done',
      targetAccountId: latestTarget.id,
      authMode,
      message: m.switchSuccess(latestTarget.nickname, latestTarget.emailHint, hookWarning),
    };
    broadcastState();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (abortController.signal.aborted || /cancelled by user/i.test(msg)) {
      workflowState = {
        kind: 'switch',
        phase: 'cancelled',
        targetAccountId: target.id,
        message: m.switchCancelled,
      };
    } else {
      workflowState = {
        kind: 'switch',
        phase: 'error',
        targetAccountId: target.id,
        message: m.switchErrorTitle,
        error: msg,
      };
    }
    broadcastState();
  } finally {
    activeWorkflowAbort = null;
    activeTerminalSession = null;
  }
}

function isWarmupEligible(account: AccountProfile): boolean {
  return !account.disabled && sessionStatuses[account.id]?.authenticated === true &&
    !isServiceRestriction(sessionStatuses[account.id]?.error ?? '') &&
    !('quotaRestricted' in account && account.quotaRestricted === true) &&
    warmupStatuses.get(account.id)?.state !== 'restricted';
}

async function runWarmups(accountId?: string): Promise<AppStateSnapshot> {
  if (isWarmingUp || quotaRefreshRunning || isRefreshing || isWorkflowRunning()) return getSnapshotState();
  const settings = store.getSettings();
  const agyPath = resolveAgyBinary(settings.agyPathOverride);
  if (!agyPath) return getSnapshotState();
  const accounts = store.listAccounts().filter((account) =>
    (accountId === undefined || account.id === accountId) && isWarmupEligible(account),
  );
  if (!accounts.length) return getSnapshotState();
  isWarmingUp = true;
  broadcastState();
  try {
    for (const account of accounts) {
      if (isWorkflowRunning() || isRefreshing || store.getSettings().profilesRootDir !== settings.profilesRootDir) break;
      const current = store.getAccount(account.id);
      if (!current || !isWarmupEligible(current)) continue;
      const snapshot = sessionStatuses[account.id];
      const baseEnv = quotaBaseEnv(agyBinary.buildBaseEnv());
      const built = buildProfileEnv(account, { profilesRootDir: settings.profilesRootDir, baseEnv });
      if (built.profileHome !== snapshot.profileHome) continue;
      const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'antigravity-warmup-'));
      const client = new AcpClient({
        agyPath,
        env: built.env,
        args: ['acp', '--include-default-customizations=false'],
      });
      const now = new Date().toISOString();
      warmupStatuses.set(account.id, { state: 'running', checkedAt: now });
      scheduleBroadcastState();
      const detachWarmup = trackAccountRequest(account.id, () => { void client.close(); });
      let state: WarmupStatus['state'] = 'failed';
      try {
        await client.initialize();
        await client.warmUp(cwd);
        state = 'ready';
      } catch (error) {
        if (isServiceRestriction(error instanceof Error ? error.message : String(error))) state = 'restricted';
      } finally {
        detachWarmup();
        await client.close();
        fs.rmSync(cwd, { force: true, recursive: true });
      }
      if (accountCanRun(account.id) && sessionStatuses[account.id] === snapshot) {
        if (state === 'restricted') store.markQuotaRestriction(account.id, true);
        warmupStatuses.set(account.id, { state, checkedAt: new Date().toISOString() });
        recordAudit({ id: crypto.randomUUID(), timestamp: now, source: 'ACP_RPC',
          operation: `Warm up (${account.nickname})`, status: state === 'ready' ? 'ok' : 'error', detail: state });
      } else if (warmupStatuses.get(account.id)?.checkedAt === now) {
        warmupStatuses.delete(account.id);
      }
      // Stop an explicit batch after a service rejection or indeterminate result.
      if (state !== 'ready') break;
    }
  } finally {
    isWarmingUp = false;
    broadcastState();
  }
  return getSnapshotState();
}

async function tickWarmupSchedule(): Promise<void> {
  if (isReadingWarmupSchedule || quotaRefreshRunning || isWarmingUp || isRefreshing || isWorkflowRunning()) return;
  const settings = store.getSettings();
  const mode = settings.warmupSchedule;
  const executable = resolveAgyBinary(settings.agyPathOverride);
  if ((!mode['five-hour'] && !mode.weekly) || !executable) return;
  const revision = warmupScheduleRevision;
  isReadingWarmupSchedule = true;
  try {
    for (const account of store.listAccounts()) {
      if (revision !== warmupScheduleRevision || isWorkflowRunning() || isRefreshing || isWarmingUp) break;
      if (!isWarmupEligible(account)) {
        warmupSchedule.remove(account.id);
        continue;
      }
      const session = sessionStatuses[account.id];
      const identity = session.detectedEmail?.trim().toLowerCase() || session.checkedAt;
      const action = warmupSchedule.action(account.id, identity, Date.now());
      if (!action) continue;
      // Consume a due timer before starting a turn. A failed turn is never retried for that reset.
      warmupSchedule.defer(account.id, identity, Date.now());
      if (action === 'warmup') {
        await runWarmups(account.id);
        if (warmupStatuses.get(account.id)?.state !== 'ready') break;
        continue;
      }
      const built = buildProfileEnv(account, {
        profilesRootDir: settings.profilesRootDir,
        baseEnv: quotaBaseEnv(agyBinary.buildBaseEnv()),
      });
      if (built.profileHome !== session.profileHome) continue;
      const stillCurrent = () => revision === warmupScheduleRevision &&
        sessionStatuses[account.id] === session && accountCanRun(account.id);
      try {
        const entries = await readProfileQuotas(account.id, executable, built.env);
        if (stillCurrent()) warmupSchedule.observe(account.id, identity, entries, mode, Date.now());
      } catch (error) {
        if (stillCurrent() && error instanceof QuotaReadError && error.kind === 'restricted') {
          store.markQuotaRestriction(account.id, true);
          warmupStatuses.set(account.id, { state: 'restricted', checkedAt: new Date().toISOString() });
          broadcastState();
        }
      }
    }
  } finally {
    isReadingWarmupSchedule = false;
  }
}

function configureWarmupSchedule(): void {
  const settings = store.getSettings();
  const key = JSON.stringify([settings.warmupSchedule, settings.profilesRootDir, settings.agyPathOverride]);
  if (key === warmupScheduleKey) return;
  warmupScheduleKey = key;
  warmupScheduleRevision++;
  clearInterval(warmupScheduleTimer);
  warmupScheduleTimer = undefined;
  warmupSchedule.clear();
  if (!settings.warmupSchedule['five-hour'] && !settings.warmupSchedule.weekly) return;
  const tick = () => { void tickWarmupSchedule().catch(() => undefined); };
  warmupScheduleTimer = setInterval(tick, 30_000);
  tick();
}

async function restartActiveApp(): Promise<void> {
  const m = getMessages(getResolvedLanguage()).main;
  if (isWorkflowRunning()) {
    throw new Error(m.busyShort);
  }
  const activeId = store.getActiveAccountId();
  if (!activeId) {
    throw new Error(m.selectSlotFirst);
  }
  await startSwitchAndRestart({ accountId: activeId });
}

async function checkAndAutoUpdate(options?: {
  autoInstall?: boolean;
}): Promise<AppStateSnapshot> {
  if (isUpdateBusy()) {
    return getSnapshotState();
  }

  const lang = getResolvedLanguage();
  const m = getMessages(lang).main;
  const currentVersion = app.getVersion();
  const auditId = crypto.randomUUID();
  const startedAt = Date.now();

  updateState = {
    phase: 'checking',
    currentVersion,
    releaseUrl: RELEASES_PAGE_URL,
    message: m.checkingUpdate,
  };
  recordAudit({
    id: auditId,
    timestamp: new Date().toISOString(),
    source: 'APP_LIFECYCLE',
    operation: 'check github release',
    status: 'running',
    detail: `current=v${currentVersion}`,
  });

  try {
    const check = await checkGitHubLatestRelease({ currentVersion, lang });
    const checkedAt = new Date().toISOString();

    if (!check.hasUpdate) {
      updateState = {
        phase: 'up_to_date',
        currentVersion: check.currentVersion,
        latestVersion: check.latestVersion,
        releaseUrl: check.releaseUrl,
        checkedAt,
        message: m.upToDate(check.currentVersion),
      };
      recordAudit({
        id: auditId,
        timestamp: new Date().toISOString(),
        source: 'APP_LIFECYCLE',
        operation: 'check github release',
        status: 'ok',
        durationMs: Date.now() - startedAt,
        detail: `up-to-date (v${check.currentVersion})`,
      });
      broadcastState();
      return getSnapshotState();
    }

    recordAudit({
      id: auditId,
      timestamp: new Date().toISOString(),
      source: 'APP_LIFECYCLE',
      operation: 'check github release',
      status: 'ok',
      durationMs: Date.now() - startedAt,
      detail: `found v${check.latestVersion} (current=v${check.currentVersion})`,
    });

    if (process.platform !== 'darwin') {
      const assetHint = check.zipAsset
        ? m.updateAvailableNonMacAsset(process.platform, check.zipAsset.name)
        : m.updateAvailableNonMacPage;
      updateState = {
        phase: 'available',
        currentVersion: check.currentVersion,
        latestVersion: check.latestVersion,
        releaseUrl: check.releaseUrl,
        releaseNotes: check.releaseNotes,
        assetName: check.zipAsset?.name,
        checkedAt,
        message: m.updateAvailableBanner(check.latestVersion, assetHint),
      };
      broadcastState();
      return getSnapshotState();
    }

    const targetAppPath = resolveCurrentAppBundlePath();
    if (options?.autoInstall === false || !targetAppPath || !check.zipAsset) {
      const reasonHint = !targetAppPath
        ? m.devModeUpdateHint
        : !check.zipAsset
          ? m.missingMacZipHint
          : m.clickDownloadHint;
      updateState = {
        phase: 'available',
        currentVersion: check.currentVersion,
        latestVersion: check.latestVersion,
        releaseUrl: check.releaseUrl,
        releaseNotes: check.releaseNotes,
        assetName: check.zipAsset?.name,
        checkedAt,
        message: m.updateAvailableBanner(check.latestVersion, reasonHint),
      };
      broadcastState();
      return getSnapshotState();
    }

    const staged = await prepareAndStageMacUpdate({
      zipUrl: check.zipAsset.browser_download_url,
      assetName: check.zipAsset.name,
      sha256Url: check.sha256Asset?.browser_download_url,
      targetAppPath,
      lang,
      onStage: (phase, message, progressPercent) => {
        updateState = {
          phase,
          currentVersion: check.currentVersion,
          latestVersion: check.latestVersion,
          releaseUrl: check.releaseUrl,
          assetName: check.zipAsset?.name,
          progressPercent,
          checkedAt,
          message,
        };
        broadcastState();
      },
      onAudit: recordAudit,
    });

    updateState = {
      phase: 'installing',
      currentVersion: check.currentVersion,
      latestVersion: check.latestVersion,
      releaseUrl: check.releaseUrl,
      assetName: check.zipAsset.name,
      progressPercent: 100,
      checkedAt,
      message: m.updateInstalledRestarting(check.latestVersion),
    };
    broadcastState();

    launchDetachedApplyScript(staged.applyScriptPath);
    setTimeout(() => {
      app.exit(0);
    }, 300);

    return getSnapshotState();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    updateState = {
      phase: 'error',
      currentVersion,
      releaseUrl: RELEASES_PAGE_URL,
      checkedAt: new Date().toISOString(),
      message: m.updateFailed(msg),
      error: msg,
    };
    recordAudit({
      id: auditId,
      timestamp: new Date().toISOString(),
      source: 'APP_LIFECYCLE',
      operation: 'check github release',
      status: 'error',
      durationMs: Date.now() - startedAt,
      detail: msg,
    });
    broadcastState();
    return getSnapshotState();
  }
}

async function logoutAccount(accountId: string): Promise<AppStateSnapshot> {
  const m = getMessages(getResolvedLanguage()).main;
  const target = store.getAccount(accountId);
  if (!target) {
    throw new Error(m.accountNotFound);
  }
  if (!accountCanRun(accountId)) return getSnapshotState();
  const settings = store.getSettings();
  const agyPath = resolveAgyBinary(settings.agyPathOverride);
  if (!agyPath) {
    throw new Error(m.agyCliNotFound);
  }

  const built = buildProfileEnv(target, { profilesRootDir: settings.profilesRootDir });
  const client = new AcpClient({ agyPath, env: built.env, onAudit: recordAudit });
  try {
    await client.initialize();
    const probe = await client.probeAuthStatus(getProbeCwd());
    if (probe.authenticated) {
      await client.logout();
    }
  } finally {
    await client.close();
  }

  return await probeSingleAccount(accountId);
}

function applyThemeSetting(theme: AppSettings['theme']): void {
  nativeTheme.themeSource = theme;
}

function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow();
  }
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
}

function resolveAppIconPath(): string | null {
  const candidates = [
    path.join(__dirname, '../icon.png'),
    path.join(__dirname, '../docs/icon.png'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function createMainWindow(): void {
  const isSmokeTest = process.env.ACP_MANAGER_SMOKE_TEST === '1';

  const appIconPath = resolveAppIconPath();

  mainWindow = new BrowserWindow({
    width: 1100,
    height: 760,
    minWidth: 880,
    minHeight: 620,
    show: !isSmokeTest,
    title: 'Antigravity Account Manager',
    ...(process.platform === 'darwin'
      ? {
          titleBarStyle: 'hiddenInset' as const,
          trafficLightPosition: { x: 16, y: 18 },
          ...(isSmokeTest
            ? { backgroundColor: '#0b0f19' }
            : {
                vibrancy: 'under-window' as const,
                visualEffectState: 'active' as const,
                backgroundColor: '#00000000',
              }),
        }
      : {
          autoHideMenuBar: true,
          backgroundColor: '#0b0f19',
          ...(appIconPath ? { icon: appIconPath } : {}),
        }),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.webContents.on('preload-error', (_event, preloadPath, error) => {
    console.error('PRELOAD_ERROR', preloadPath, error);
    if (isSmokeTest) app.exit(1);
  });

  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    console.error('RENDER_GONE', details);
    if (isSmokeTest) app.exit(1);
  });

  if (isSmokeTest) {
    const smokeTimeout = setTimeout(() => {
      console.error('ELECTRON_SMOKE_TIMEOUT');
      app.exit(1);
    }, 10000);

    mainWindow.webContents.once('did-finish-load', () => {
      setTimeout(() => {
        if (!mainWindow || mainWindow.isDestroyed()) {
          clearTimeout(smokeTimeout);
          app.exit(1);
          return;
        }
        mainWindow.webContents
          .executeJavaScript(
            `(() => ({
              hasBridge: typeof window.accountManager === 'object' && window.accountManager !== null,
              rootLen: document.getElementById('root')?.innerHTML.length ?? 0,
              title: document.body.innerText.slice(0, 80),
            }))()`,
          )
          .then((result: { hasBridge: boolean; rootLen: number; title: string }) => {
            clearTimeout(smokeTimeout);
            if (result.hasBridge && result.rootLen > 50) {
              console.log('ELECTRON_SMOKE_OK', JSON.stringify(result));
              app.exit(0);
            } else {
              console.error('ELECTRON_SMOKE_FAIL', JSON.stringify(result));
              app.exit(1);
            }
          })
          .catch((err: unknown) => {
            clearTimeout(smokeTimeout);
            console.error('ELECTRON_SMOKE_EXEC_ERROR', err);
            app.exit(1);
          });
      }, 800);
    });
  }

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    void mainWindow.loadURL(devUrl);
  } else {
    void mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function registerIpcHandlers(): void {
  ipcMain.handle('state:get', () => getSnapshotState());

  ipcMain.handle('quota:refresh', async (_evt, accountId?: string) => {
    if (accountId !== undefined && typeof accountId !== 'string') throw new Error('Invalid quota profile');
    return await refreshQuotas(accountId);
  });

  ipcMain.handle('acp:refreshAll', async () => await refreshAll());

  ipcMain.handle('acp:probeAccount', async (_evt, accountId: string) => {
    return await probeSingleAccount(accountId);
  });

  ipcMain.handle('account:save', async (_evt, input: AccountSaveInput) => {
    const isEditingExisting = Boolean(input.id && sessionStatuses[input.id]);
    const saved = store.upsertAccount(input, getResolvedLanguage());
    const settings = store.getSettings();
    const built =
      saved.isolationMode === 'isolated'
        ? await ensureIsolatedProfileReady(saved, {
            profilesRootDir: settings.profilesRootDir,
            shareConversationsAndProjects: settings.shareConversationsAndProjects,
            shareGlobalCustomizations: settings.shareGlobalCustomizations,
            symlinkShellConfig: settings.symlinkShellConfig,
            onAudit: recordAudit,
          })
        : buildProfileEnv(saved, { profilesRootDir: settings.profilesRootDir });

    if (!sessionStatuses[saved.id]) {
      sessionStatuses[saved.id] = {
        accountId: saved.id,
        authenticated: false,
        supportsLogout: true,
        checkedAt: new Date().toISOString(),
        profileHome: built.profileHome,
        envPreview: built.envPreview,
      };
    } else {
      sessionStatuses[saved.id] = {
        ...sessionStatuses[saved.id],
        profileHome: built.profileHome,
        envPreview: built.envPreview,
      };
    }

    if (!isEditingExisting) {
      const agyPath = resolveAgyBinary(settings.agyPathOverride);
      if (agyPath) {
        await probeAccountInternal(saved, agyPath, settings);
      }
    }
    broadcastState();
    return {
      ...getSnapshotState(),
      savedAccountId: saved.id,
    };
  });

  ipcMain.handle(
    'account:quickAdd',
    async (_evt, options?: { restartAfterLogin?: boolean; authMode?: AuthMode }) => {
      void startQuickAddAccount(options);
    },
  );

  ipcMain.handle('account:setDisabled', async (_evt, id: string, disabled: boolean) => {
    if (typeof id !== 'string' || typeof disabled !== 'boolean') throw new Error('Invalid account state');
    store.setAccountDisabled(id, disabled);
    if (disabled) {
      for (const cancel of accountRequests.get(id) ?? []) cancel();
      delete sessionStatuses[id];
      warmupSchedule.remove(id);
    }
    broadcastState();
    if (!disabled && accountCanRun(id)) return await probeSingleAccount(id);
    return getSnapshotState();
  });

  ipcMain.handle('account:delete', async (_evt, id: string, removeProfileDir?: boolean) => {
    const target = store.getAccount(id);
    const settings = store.getSettings();
    warmupStatuses.delete(id);
    warmupSchedule.remove(id);
    store.deleteAccount(id);
    delete sessionStatuses[id];
    quotaStatuses.delete(id);
    if (target && removeProfileDir && target.isolationMode === 'isolated') {
      await stageAndRemoveIsolatedProfileDirAsync(target, settings.profilesRootDir, {
        onAudit: recordAudit,
      });
    }
    broadcastState();
    return getSnapshotState();
  });

  ipcMain.handle('acp:loginStart', async (_evt, input: LoginStartInput) => {
    void startLoginFlow(input);
  });

  ipcMain.handle('warmup:run', async (_evt, accountId?: string) => {
    if (accountId !== undefined && typeof accountId !== 'string') throw new Error('Invalid warm-up account');
    return await runWarmups(accountId);
  });

  ipcMain.handle('app:switchAndRestart', async (_evt, input: SwitchStartInput) => {
    void startSwitchAndRestart(input);
  });

  ipcMain.handle('app:restartActive', async () => {
    void restartActiveApp();
  });

  ipcMain.handle('app:syncActiveToRunning', () => {
    const runningId = appStatus?.runningAccountId;
    if (runningId && accountCanRun(runningId)) {
      store.setActiveAccount(runningId);
      broadcastState();
    }
    return getSnapshotState();
  });

  ipcMain.handle('app:runPostRestartHooks', async () => {
    const settings = store.getSettings();
    const activeAccount = settings ? store.getAccount(store.getActiveAccountId() ?? '') : undefined;
    const profileHome = activeAccount
      ? getProfileHomeDir(activeAccount, settings.profilesRootDir)
      : undefined;

    let preservedArgs: string[] = [];
    try {
      const runningProcs = await findAppProcessPids(settings.antigravityAppPath);
      preservedArgs = extractPreservedLaunchArgs(runningProcs);
    } catch {
      preservedArgs = [];
    }
    const launchArgs = mergeLaunchArgs(parseLaunchArgs(settings.extraLaunchArgs), preservedArgs);
    const result = await runPostRestartCommands(getEffectivePostRestartCommands(settings), {
      waitForPort: extractRemoteDebuggingPort(launchArgs),
      hasCdpFlag: hasRemoteDebuggingPortFlag(launchArgs),
      profileHome,
      onAudit: recordAudit,
    });
    broadcastState();
    return {
      snapshot: getSnapshotState(),
      result,
    };
  });

  ipcMain.handle('app:checkForUpdates', async (_evt, options?: { autoInstall?: boolean }) => {
    return await checkAndAutoUpdate(options);
  });

  ipcMain.handle('app:dismissUpdateNotice', () => {
    if (!isUpdateBusy()) {
      updateState = {
        phase: 'idle',
        currentVersion: app.getVersion(),
        releaseUrl: RELEASES_PAGE_URL,
        message: '',
      };
      broadcastState();
    }
    return getSnapshotState();
  });

  ipcMain.handle('acp:submitCode', async (_evt, code: string) => {
    if (!activeTerminalSession) {
      throw new Error(getMessages(getResolvedLanguage()).main.noTerminalSession);
    }
    activeTerminalSession.submitCode(code);
  });

  ipcMain.handle('workflow:cancel', async () => {
    activeWorkflowAbort?.abort();
    activeTerminalSession?.cancel();
    if (
      workflowState.phase === 'done' ||
      workflowState.phase === 'error' ||
      workflowState.phase === 'cancelled'
    ) {
      workflowState = { kind: 'idle', phase: 'idle', message: '' };
      broadcastState();
    }
  });

  ipcMain.handle('acp:logoutAccount', async (_evt, accountId: string) => {
    return await logoutAccount(accountId);
  });

  ipcMain.handle('settings:update', async (_evt, partial: Partial<AppSettings>) => {
    const previous = store.getSettings();
    const updated = store.updateSettings(partial);
    if (previous.profilesRootDir !== updated.profilesRootDir) quotaStatuses.clear();
    if (previous.quotaRefreshMinutes !== updated.quotaRefreshMinutes) scheduleQuotaRefresh();
    applyThemeSetting(updated.theme);
    configureWarmupSchedule();
    if (
      partial.shareConversationsAndProjects !== undefined ||
      partial.shareGlobalCustomizations !== undefined ||
      partial.symlinkShellConfig !== undefined
    ) {
      const isolatedAccounts = store
        .listAccounts()
        .filter((acc) => acc.isolationMode === 'isolated');
      await runWithConcurrency(isolatedAccounts, 3, async (acc) => {
        await ensureIsolatedProfileReady(acc, {
          profilesRootDir: updated.profilesRootDir,
          shareConversationsAndProjects: updated.shareConversationsAndProjects,
          shareGlobalCustomizations: updated.shareGlobalCustomizations,
          symlinkShellConfig: updated.symlinkShellConfig,
          isProfileInUse: isAccountCurrentlyRunning(acc, updated.profilesRootDir),
          onAudit: recordAudit,
        });
      });
    }
    broadcastState();
    return getSnapshotState();
  });

  ipcMain.handle('shell:openProfileFolder', async (_evt, accountId?: string) => {
    const settings = store.getSettings();
    let targetDir = settings.profilesRootDir;
    if (accountId) {
      const account = store.getAccount(accountId);
      if (account) {
        targetDir = getProfileHomeDir(account, settings.profilesRootDir);
      }
    }
    fs.mkdirSync(targetDir, { recursive: true });
    await shell.openPath(targetDir);
  });

  ipcMain.handle('audit:clear', () => {
    auditLog = [];
    broadcastState();
    return getSnapshotState();
  });

  ipcMain.handle('shell:openExternal', async (_evt, rawUrl: string) => {
    const m = getMessages(getResolvedLanguage()).main;
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new Error(m.invalidUrl);
    }
    if (parsed.protocol !== 'https:') {
      throw new Error(m.httpsOnlyError);
    }
    await shell.openExternal(parsed.toString());
  });

  ipcMain.handle('clipboard:writeText', (_evt, text: string) => {
    clipboard.writeText(text);
  });
}

function startAppLifecycleMonitor(): void {
  let polling = false;
  let lastObservedRunning: boolean | null = null;
  const handledMismatchRootPids = new Set<number>();

  const scheduleNext = () => {
    const isWindowVisible = Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible());
    const delayMs = isWindowVisible ? 3000 : 6000;
    setTimeout(() => {
      void tick();
    }, delayMs);
  };

  const tick = async () => {
    if (polling) {
      scheduleNext();
      return;
    }
    polling = true;
    try {
      const settings = store.getSettings();
      const next = enrichAppStatusWithAccount(
        await getAntigravityAppStatus(settings.antigravityAppPath),
      );

      const prev = appStatus;
      const changed =
        !prev ||
        prev.running !== next.running ||
        prev.runningAccountId !== next.runningAccountId ||
        prev.runningProfileHome !== next.runningProfileHome ||
        (prev.rootPids ?? []).join(',') !== (next.rootPids ?? []).join(',') ||
        prev.pids.length !== next.pids.length;

      if (!next.running) {
        handledMismatchRootPids.clear();
        if (prev?.running && prev.runningProfileHome && !isWorkflowRunning()) {
          try {
            await syncProfileConfigToHost(prev.runningProfileHome, {
              shareConversationsAndProjects: settings.shareConversationsAndProjects,
              shareGlobalCustomizations: settings.shareGlobalCustomizations,
              authoritative: true,
              onAudit: recordAudit,
            });
          } catch {
            // Error already captured in audit log
          }
        }
      }

      if (changed) {
        appStatus = next;
        broadcastState();
      }

      if (
        lastObservedRunning !== null &&
        next.running &&
        settings.autoRestoreActiveAccount &&
        !isWorkflowRunning() &&
        !isRefreshing
      ) {
        const activeAccount = store.getAccount(store.getActiveAccountId() ?? '');
        if (
          activeAccount?.isolationMode === 'isolated' && !activeAccount.disabled &&
          sessionStatuses[activeAccount.id]?.authenticated === true &&
          next.runningProfileHome
        ) {
          const expectedHome = getProfileHomeDir(activeAccount, settings.profilesRootDir);
          if (next.runningProfileHome !== expectedHome) {
            const rootPids = next.rootPids ?? [];
            const freshRootPids = rootPids.filter((pid) => !handledMismatchRootPids.has(pid));
            if (freshRootPids.length > 0) {
              for (const pid of rootPids) {
                handledMismatchRootPids.add(pid);
              }
              recordAudit({
                id: crypto.randomUUID(),
                timestamp: new Date().toISOString(),
                source: 'APP_LIFECYCLE',
                operation: 'auto-restore active slot',
                status: 'ok',
                detail: `detected=${next.runningProfileHome} -> restoring ${activeAccount.nickname}`,
              });
              void startSwitchAndRestart(
                { accountId: activeAccount.id },
                { preserveTargetConfig: true },
              );
            }
          }
        }
      }

      lastObservedRunning = next.running;
    } catch {
      // ignore transient monitor polling errors
    } finally {
      polling = false;
      scheduleNext();
    }
  };

  scheduleNext();
}

app.whenReady().then(() => {
  updateState = {
    phase: 'idle',
    currentVersion: app.getVersion(),
    releaseUrl: RELEASES_PAGE_URL,
    message: '',
  };
  const userDataDir = app.getPath('userData');
  const storePath = path.join(userDataDir, 'profiles.json');
  if (process.env.ACP_MANAGER_SMOKE_TEST !== '1' && !fs.existsSync(storePath)) {
    const legacyStorePath = path.join(
      app.getPath('appData'),
      'antigravity-account-manager',
      'profiles.json',
    );
    if (legacyStorePath !== storePath && fs.existsSync(legacyStorePath)) {
      fs.mkdirSync(userDataDir, { recursive: true });
      fs.copyFileSync(legacyStorePath, storePath);
    }
  }
  store = new ProfileStore(storePath);
  applyThemeSetting(store.getSettings().theme);

  registerIpcHandlers();

  if (process.platform === 'darwin' && process.env.ACP_MANAGER_SMOKE_TEST !== '1') {
    const dockIconPath = resolveAppIconPath();
    if (dockIconPath) {
      try {
        app.dock?.setIcon(nativeImage.createFromPath(dockIconPath));
      } catch {
        // ignore dock icon update errors
      }
    }
  }

  if (process.env.ACP_MANAGER_SMOKE_TEST !== '1') {
    tray = new Tray(createTrayTemplateIcon());
    tray.setToolTip('Antigravity Account Manager');
    updateTray();
  }

  createMainWindow();

  if (process.env.ACP_MANAGER_SMOKE_TEST !== '1') {
    void refreshAll();
    startAppLifecycleMonitor();
    scheduleQuotaRefresh();
    setTimeout(() => {
      void cleanupStaleProfileTrash(store.getSettings().profilesRootDir, recordAudit);
    }, 3000);
    configureWarmupSchedule();
  }

  app.on('activate', () => {
    showMainWindow();
  });
});

app.on('before-quit', () => {
  quitting = true;
  clearInterval(quotaTimer);
});

app.on('window-all-closed', () => {
  // Keep macOS Menu Bar Tray active when window closes
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('will-quit', () => {
  warmupScheduleRevision++;
  clearInterval(warmupScheduleTimer);
});
