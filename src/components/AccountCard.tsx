import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Edit3,
  FolderOpen,
  KeyRound,
  Loader2,
  LogOut,
  Ban,
  Power,
  Shield,
  Terminal,
  Trash2,
  Zap,
} from 'lucide-react';
import { type ComponentProps, useState } from 'react';
import { getMessages } from '../../shared/i18n';
import { getWarmupMessages } from '../warmupMessages';
import type {
  AccountProfile,
  AuthMode,
  ProfileSessionStatus,
  ResolvedLanguage,
  WarmupStatus,
} from '../../shared/types';
import { getQuotaMessages } from '../quotaMessages';
import { AccountQuotas } from './AccountQuotas';

interface AccountCardProps {
  lang: ResolvedLanguage;
  account: AccountProfile;
  isActive: boolean;
  isActuallyRunning?: boolean;
  session?: ProfileSessionStatus;
  quota: Omit<ComponentProps<typeof AccountQuotas>, 'lang' | 'nickname'>;
  isBusy: boolean;
  isWorkflowBusy?: boolean;
  isDeleting?: boolean;
  onSwitchAndRestart: (account: AccountProfile) => void;
  onStartLogin: (account: AccountProfile, mode: AuthMode) => void;
  onLogout: (account: AccountProfile) => void;
  onOpenFolder: (account: AccountProfile) => void;
  onEdit: (account: AccountProfile) => void;
  onDelete: (account: AccountProfile) => void;
  warmup?: WarmupStatus;
  warmupBusy: boolean;
  onWarmup: () => void;
  onSetDisabled: () => void;
}

function formatDateTime(iso: string | undefined, lang: ResolvedLanguage, neverLabel: string): string {
  if (!iso) return neverLabel;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return neverLabel;
  return d.toLocaleString(lang === 'zh-CN' ? 'zh-CN' : 'en-US', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function AccountCard({
  lang,
  account,
  isActive,
  isActuallyRunning,
  session,
  quota,
  isBusy,
  isWorkflowBusy,
  isDeleting,
  onSwitchAndRestart,
  onStartLogin,
  onLogout,
  onOpenFolder,
  onEdit,
  onDelete,
  warmup,
  warmupBusy,
  onWarmup,
  onSetDisabled,
}: AccountCardProps) {
  const [envOpen, setEnvOpen] = useState(false);
  const c = getMessages(lang).card;
  const q = getQuotaMessages(lang);
  const disableModify = Boolean(isDeleting || (isWorkflowBusy ?? isBusy));

  const w = getWarmupMessages(lang);
  const isAuthenticated = !account.disabled && session?.authenticated === true;
  const authLabel = account.disabled ? w.accountDisabled : !session
    ? c.statusUnknown
    : session.error
      ? c.statusError
      : isAuthenticated
        ? c.statusReady
        : c.statusPending;

  const authChipClass = account.disabled ? 'warn' : !session
    ? ''
    : session.error
      ? 'warn'
      : isAuthenticated
        ? 'good'
        : 'warn';

  return (
    <article className={`card account-card ${isActive ? 'is-active' : ''}`}>
      <div className="account-card-head">
        <div className="account-card-left">
          <div className="avatar-sm" style={{ background: account.color }}>
            {account.nickname.slice(0, 1).toUpperCase()}
          </div>
          <div style={{ minWidth: 0 }}>
            <div className="account-name">{account.nickname}</div>
            <div className="account-email">
              {session?.detectedEmail ||
                account.emailHint ||
                (isAuthenticated ? c.authenticatedFallback : c.emailPendingFallback)}
            </div>
          </div>
        </div>

        <div className="account-badges">
          {isActive && (
            <span className="chip accent">
              <CheckCircle2 size={11} />
              {c.activeChip}
            </span>
          )}
          {isActuallyRunning && !isActive && (
            <span className="chip warn">{c.runningChip}</span>
          )}
          <span className={`chip ${authChipClass}`}>{authLabel}</span>
        </div>
      </div>

      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
        <span className="chip">
          <Shield size={11} />
          {account.isolationMode === 'isolated' ? c.isolatedMode : c.systemMode}
        </span>
        <span className="chip">
          <Terminal size={11} />
          {account.preferredAuthMode === 'terminal-login'
            ? c.authTerminal
            : account.preferredAuthMode === 'oauth-business'
              ? c.authBusiness
              : c.authPersonal}
        </span>
        <span className="chip">{q.plans[account.plan ?? 'unknown']}</span>
      </div>

      {account.note && <div className="account-note">{account.note}</div>}

      {session?.error && (
        <div className="notice-banner warn" style={{ padding: '8px 10px', fontSize: '11.5px' }}>
          <span>{session.error}</span>
        </div>
      )}

      <div
        style={{
          fontSize: '11.5px',
          color: 'var(--text-muted)',
          display: 'flex',
          justifyContent: 'space-between',
          gap: '8px',
          flexWrap: 'wrap',
        }}
      >
        <span>
          {c.lastVerified}
          {formatDateTime(account.lastVerifiedAt, lang, c.never)}
        </span>
        <span>
          {c.lastSwitched}
          {formatDateTime(account.lastSwitchedAt, lang, c.never)}
        </span>
      </div>

      <AccountQuotas lang={lang} nickname={account.nickname} {...quota} />

      {session?.envPreview && (
        <div>
          <button
            type="button"
            className="btn btn-sm"
            style={{ width: '100%', justifyContent: 'space-between' }}
            onClick={() => setEnvOpen((v) => !v)}
          >
            <span>{c.envVars(Object.keys(session.envPreview).length)}</span>
            {envOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
          </button>

          {envOpen && (
            <div className="env-drawer" style={{ marginTop: '8px' }}>
              {Object.entries(session.envPreview).map(([k, v]) => (
                <div className="env-row" key={k}>
                  <span className="env-key mono">{k}</span>
                  <span className="env-val mono">{v}</span>
                </div>
              ))}
              <div style={{ marginTop: '4px' }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => onOpenFolder(account)}
                >
                  <FolderOpen size={12} />
                  {c.openFolder}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      <div className="account-card-actions">
        <div className="action-group">
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={isBusy || account.disabled}
            onClick={() => onSwitchAndRestart(account)}
            title={isAuthenticated ? c.switchTitleReady : c.switchTitlePending}
          >
            <Power size={12} />
            {isAuthenticated ? c.switchAndRestart : c.loginAndLaunch}
          </button>

          <div className="reauth-warmup-actions">
            <button
              type="button"
              className="btn btn-sm"
              disabled={isBusy || account.disabled}
              onClick={() => onStartLogin(account, account.preferredAuthMode)}
              title={c.preloginTitle}
            >
              <KeyRound size={12} />
              {isAuthenticated ? c.reauthorize : c.prelogin}
            </button>
            <button type="button" className="btn icon-btn warmup-icon" title={w.action}
              aria-label={w.action} data-warmup-state={warmup?.state}
              disabled={isBusy || warmupBusy || !isAuthenticated || quota.status?.error === 'restricted' || warmup?.state === 'restricted'}
              onClick={onWarmup}>
              {warmup?.state === 'running'
                ? <Loader2 className="spin" size={13} aria-hidden="true" />
                : <Zap size={13} aria-hidden="true" />}
            </button>
            <span className="warmup-sr-only" role="status">{warmup ? w[warmup.state] : ''}</span>
          </div>
        </div>

        <div className="action-group">
          {isAuthenticated && (
            <button
              type="button"
              className="btn icon-btn"
              disabled={isBusy || !session?.supportsLogout}
              onClick={() => onLogout(account)}
              title={c.logoutTitle}
            >
              <LogOut size={13} />
            </button>
          )}
          <button
            type="button"
            className="btn icon-btn"
            disabled={disableModify}
            onClick={() => onEdit(account)}
            title={c.editTitle}
          >
            <Edit3 size={13} />
          </button>
          <button type="button" className="btn icon-btn"
            disabled={disableModify}
            title={account.disabled ? w.enableAccount : w.disableAccount}
            aria-label={account.disabled ? w.enableAccount : w.disableAccount}
            onClick={onSetDisabled}>
            {account.disabled ? <Power size={13} aria-hidden="true" /> : <Ban size={13} aria-hidden="true" />}
          </button>
          <button
            type="button"
            className="btn icon-btn btn-danger"
            disabled={disableModify}
            onClick={() => onDelete(account)}
            title={c.deleteTitle}
          >
            {isDeleting ? <Loader2 size={13} className="spin" /> : <Trash2 size={13} />}
          </button>
        </div>
      </div>
    </article>
  );
}
