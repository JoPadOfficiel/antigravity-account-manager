import type { QuotaEntry } from './quotaEntry';
export type { QuotaEntry } from './quotaEntry';

export type AuthMode = 'terminal-login' | 'oauth-personal' | 'oauth-business';

export type IsolationMode = 'isolated' | 'system';

export type LanguageSetting = 'auto' | 'zh-CN' | 'en';
export type ResolvedLanguage = 'zh-CN' | 'en';

export const QUOTA_REFRESH_INTERVALS = [0, 15, 30, 60, 120] as const;

export type AccountPlan = 'unknown' | 'free' | 'pro' | 'ultra';

export interface QuotaStatus {
  entries: QuotaEntry[];
  updatedAt?: string;
  error?: 'unavailable' | 'restricted';
}

export interface AccountProfile {
  id: string;
  nickname: string;
  emailHint?: string;
  note?: string;
  color: string;
  isolationMode: IsolationMode;
  preferredAuthMode: AuthMode;
  plan?: AccountPlan;
  createdAt: string;
  quotaRestricted?: boolean;
  disabled?: boolean;
  lastVerifiedAt?: string;
  lastSwitchedAt?: string;
}

export interface ProfileSessionStatus {
  accountId: string;
  authenticated: boolean;
  detectedEmail?: string;
  supportsLogout: boolean;
  checkedAt: string;
  profileHome: string;
  envPreview: Record<string, string>;
  error?: string;
}

export interface AntigravityAppStatus {
  appPath: string;
  exists: boolean;
  running: boolean;
  pids: number[];
  rootPids?: number[];
  runningProfileHome?: string | null;
  runningAccountId?: string | null;
  checkedAt: string;
}

export interface RuntimeInfo {
  platform?: NodeJS.Platform;
  agyPath: string | null;
  agyVersion: string | null;
  acpServerVersion: string | null;
  realHome: string;
  profilesRootDir: string;
  checkedAt: string;
  error?: string;
}

export type WarmupScheduleSettings = Record<QuotaEntry['window'], boolean>;

export interface WarmupStatus {
  state: 'running' | 'ready' | 'failed' | 'restricted';
  checkedAt: string;
}

export interface AuditEntry {
  id: string;
  timestamp: string;
  source: 'ACP_RPC' | 'ACP_TERMINAL' | 'ENV_ISOLATION' | 'APP_LIFECYCLE' | 'CLI_QUOTA';
  operation: string;
  status: 'ok' | 'error' | 'running';
  durationMs?: number;
  detail?: string;
}

export interface PostRestartCommandItem {
  id: string;
  name: string;
  command: string;
  enabled: boolean;
}

export interface PostRestartHooksResult {
  total: number;
  succeeded: number;
  failed: Array<{ name: string; detail: string }>;
}

export type UpdatePhase =
  | 'idle'
  | 'checking'
  | 'up_to_date'
  | 'available'
  | 'downloading'
  | 'verifying'
  | 'installing'
  | 'error';

export interface UpdateState {
  phase: UpdatePhase;
  currentVersion: string;
  latestVersion?: string;
  releaseUrl?: string;
  releaseNotes?: string;
  assetName?: string;
  progressPercent?: number;
  message: string;
  checkedAt?: string;
  error?: string;
}

export interface AppSettings {
  agyPathOverride: string;
  antigravityAppPath: string;
  profilesRootDir: string;
  defaultAuthMode: AuthMode;
  quotaRefreshMinutes: number;
  extraLaunchArgs: string;
  postRestartCommand: string;
  postRestartCommands: PostRestartCommandItem[];
  shareConversationsAndProjects: boolean;
  shareGlobalCustomizations: boolean;
  symlinkShellConfig: boolean;
  autoRestoreActiveAccount: boolean;
  showTrayAccount: boolean;
  warmupSchedule: WarmupScheduleSettings;
  theme: 'system' | 'dark' | 'light';
  language: LanguageSetting;
}

export type WorkflowKind = 'idle' | 'switch' | 'login' | 'quick_add' | 'logout';

export type WorkflowPhase =
  | 'idle'
  | 'preparing_env'
  | 'probing'
  | 'awaiting_auth'
  | 'quitting_app'
  | 'launching_app'
  | 'logging_out'
  | 'done'
  | 'error'
  | 'cancelled';

export interface WorkflowState {
  kind: WorkflowKind;
  phase: WorkflowPhase;
  targetAccountId?: string;
  authMode?: AuthMode;
  restartAfterLogin?: boolean;
  autoCreatedAccount?: boolean;
  message: string;
  terminalOutput?: string;
  detectedUrl?: string;
  error?: string;
}

export interface AppStateSnapshot {
  accounts: AccountProfile[];
  activeAccountId: string | null;
  settings: AppSettings;
  runtimeInfo: RuntimeInfo | null;
  appStatus: AntigravityAppStatus | null;
  sessionStatuses: Record<string, ProfileSessionStatus>;
  warmupStatuses: Record<string, WarmupStatus>;
  isWarmingUp: boolean;
  auditLog: AuditEntry[];
  workflowState: WorkflowState;
  updateState: UpdateState;
  isRefreshing: boolean;
  isRefreshingQuotas: boolean;
  quotaStatuses: Record<string, QuotaStatus>;
  resolvedLanguage: ResolvedLanguage;
  systemLocale: string;
}

export interface AccountSaveInput {
  id?: string;
  nickname: string;
  emailHint?: string;
  note?: string;
  color: string;
  isolationMode: IsolationMode;
  preferredAuthMode: AuthMode;
  plan?: AccountPlan;
}

export interface LoginStartInput {
  accountId: string;
  authMode: AuthMode;
  restartAfterLogin?: boolean;
}

export interface SwitchStartInput {
  accountId: string;
  authModeOverride?: AuthMode;
}
