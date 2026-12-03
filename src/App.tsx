import { ExternalLink, Globe, Loader2, Plus, RefreshCw, ShieldCheck, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { detectLanguageFromLocale, getMessages } from '../shared/i18n';
import type {
  AccountProfile,
  AccountSaveInput,
  AppSettings,
  AppStateSnapshot,
  AuthMode,
  IsolationMode,
} from '../shared/types';
import { AccountCard } from './components/AccountCard';
import { AccountFormModal } from './components/AccountFormModal';
import { ActiveBanner } from './components/ActiveBanner';
import { AuditLogView } from './components/AuditLogView';
import { ActiveTab, Header } from './components/Header';
import { SettingsView } from './components/SettingsView';
import { Zap } from 'lucide-react';
import { WorkflowModal } from './components/WorkflowModal';
import { getQuotaMessages, quotaRefreshIntervals } from './quotaMessages';
import { getQuotaSortOptions, sortAccounts } from './quotaSort';

const accountFilters = ['all', 'free', 'pro', 'ultra', 'abnormal', 'restricted', 'disabled'] as const;
type AccountFilter = typeof accountFilters[number];

import { getWarmupMessages } from './warmupMessages';

export default function App() {
  const [state, setState] = useState<AppStateSnapshot | null>(null);
  const [activeTab, setActiveTab] = useState<ActiveTab>('dashboard');
  const [deletingIds, setDeletingIds] = useState<Set<string>>(() => new Set());
  const [accountFilter, setAccountFilter] = useState<AccountFilter>('all');
  const [accountSort, setAccountSort] = useState('default');
  const [quotaNow, setQuotaNow] = useState(Date.now);
  const [quotaRequest, setQuotaRequest] = useState<{ accountId?: string } | null>(null);
  const [quotaFailure, setQuotaFailure] = useState<{ accountId?: string } | null>(null);
  const quotaRequestInFlight = useRef(false);
  const [formModal, setFormModal] = useState<{
    open: boolean;
    editing?: AccountProfile;
    defaultIsolationMode?: IsolationMode;
  }>({ open: false });

  useEffect(() => {
    let mounted = true;
    void window.accountManager.getState().then((initial) => {
      if (mounted) setState(initial);
    });
    const unsubscribe = window.accountManager.onStateChanged((next) => {
      if (mounted) setState(next);
    });
    return () => {
      mounted = false;
      unsubscribe();
    };
  }, []);

  const browserLocale = typeof navigator !== 'undefined' ? navigator.language : 'en-US';
  const lang = state?.resolvedLanguage ?? detectLanguageFromLocale(browserLocale);
  const platform =
    (typeof window !== 'undefined' ? window.accountManager?.platform : undefined) ||
    state?.runtimeInfo?.platform ||
    '';
  const t = getMessages(lang);
  const q = getQuotaMessages(lang);
  const showQuotaClock = activeTab === 'dashboard' && Object.values(state?.quotaStatuses ?? {}).some(
    (status) => status.updatedAt || status.entries.some((entry) => entry.resetAt),
  );

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  useEffect(() => {
    if (platform) {
      document.documentElement.dataset.platform = platform;
    }
  }, [platform]);

  useEffect(() => {
    if (!showQuotaClock) return;
    const tick = () => setQuotaNow(Date.now());
    tick();
    const timer = window.setInterval(tick, 15_000);
    return () => window.clearInterval(timer);
  }, [showQuotaClock]);

  if (!state) {
    return (
      <div
        className="app-shell"
        data-platform={platform}
        style={{ display: 'grid', placeItems: 'center' }}
      >
        <div style={{ color: 'var(--text-muted)', fontSize: '14px' }}>
          {t.app.initializing}
        </div>
      </div>
    );
  }

  const w = getWarmupMessages(lang);
  const activeAccount = state.accounts.find((a) => a.id === state.activeAccountId);
  const runningAccount = state.appStatus?.runningAccountId
    ? state.accounts.find((a) => a.id === state.appStatus?.runningAccountId)
    : undefined;
  const activeSession = activeAccount ? state.sessionStatuses[activeAccount.id] : undefined;
  const hasSystemSlot = state.accounts.some((a) => a.isolationMode === 'system');
  const isWorkflowBusy =
    state.workflowState.phase !== 'idle' &&
    state.workflowState.phase !== 'done' &&
    state.workflowState.phase !== 'error' &&
    state.workflowState.phase !== 'cancelled';
  const isBusy = isWorkflowBusy || state.isRefreshing || state.isWarmingUp;
  const targetAccount = state.accounts.find((a) => a.id === state.workflowState.targetAccountId);
  const quotaStatuses = state.quotaStatuses ?? {};
  const quotaRefreshAvailable = typeof window.accountManager.refreshQuotas === 'function';
  const quotaRefreshMinutes = quotaRefreshIntervals.find(
    (minutes) => minutes === state.settings.quotaRefreshMinutes,
  ) ?? 0;
  const quotaRefreshBusy = Boolean(quotaRequest || state.isRefreshingQuotas);
  const quotaRefreshDisabled = !quotaRefreshAvailable || quotaRefreshBusy || isBusy;
  const refreshingAllQuotas = quotaRequest ? quotaRequest.accountId === undefined : state.isRefreshingQuotas;
  const filterLabels = { ...q.plans, all: q.allAccounts, abnormal: q.abnormal, restricted: q.restricted, disabled: w.accountDisabled };
  const quotaSortOptions = getQuotaSortOptions(state.accounts, quotaStatuses, lang);
  const quotaSortOption = quotaSortOptions.find((option) => option.key === accountSort);
  const matchesFilter = (account: AccountProfile, filter: AccountFilter) => {
    const error = quotaStatuses[account.id]?.error;
    if (filter === 'all') return true;
    if (filter === 'abnormal') return error === 'restricted' || error === 'unavailable';
    if (filter === 'restricted') return error === 'restricted';
    if (filter === 'disabled') return account.disabled === true;
    return account.plan === filter;
  };
  const filterCounts = Object.fromEntries(accountFilters.map((filter) => [
    filter, state.accounts.filter((account) => matchesFilter(account, filter)).length,
  ]));
  const filteredAccounts = state.accounts.filter((account) => matchesFilter(account, accountFilter));
  const visibleAccounts = sortAccounts(
    filteredAccounts, quotaStatuses, accountSort === 'reset' ? 'reset' : quotaSortOption, quotaNow,
  );

  const handleRefreshQuotas = async (accountId?: string) => {
    const api = window.accountManager;
    if (!api.refreshQuotas || quotaRefreshDisabled || quotaRequestInFlight.current) return;
    quotaRequestInFlight.current = true;
    setQuotaRequest({ accountId });
    setQuotaFailure(null);
    try {
      const next = accountId === undefined ? await api.refreshQuotas() : await api.refreshQuotas(accountId);
      setState(next);
      setQuotaNow(Date.now());
    } catch {
      setQuotaFailure({ accountId });
    } finally {
      quotaRequestInFlight.current = false;
      setQuotaRequest(null);
    }
  };

  const handleSaveAccount = async (input: AccountSaveInput) => {
    const next = await window.accountManager.saveAccount(input);
    setState(next);
  };

  const handleDeleteAccount = async (account: AccountProfile) => {
    if (deletingIds.has(account.id)) return;
    const msg =
      account.isolationMode === 'isolated'
        ? t.app.confirmDeleteIsolated(account.nickname)
        : t.app.confirmDeleteSystem(account.nickname);
    if (!window.confirm(msg)) return;
    setDeletingIds((prev) => new Set(prev).add(account.id));
    try {
      const next = await window.accountManager.deleteAccount(
        account.id,
        account.isolationMode === 'isolated',
      );
      setState(next);
    } finally {
      setDeletingIds((prev) => {
        const next = new Set(prev);
        next.delete(account.id);
        return next;
      });
    }
  };

  const handleLogoutAccount = async (account: AccountProfile) => {
    const ok = window.confirm(t.app.confirmLogout(account.nickname));
    if (!ok) return;
    const next = await window.accountManager.logoutAccount(account.id);
    setState(next);
  };

  const handleUpdateSettings = async (partial: Partial<AppSettings>) => {
    const next = await window.accountManager.updateSettings(partial);
    setState(next);
  };

  const handleQuickAddFinish = async (
    account: AccountProfile,
    updates: { nickname: string; emailHint: string },
    switchNow: boolean,
  ) => {
    const trimmedNickname = updates.nickname.trim() || account.nickname;
    const trimmedEmail = updates.emailHint.trim();
    if (trimmedNickname !== account.nickname || trimmedEmail !== (account.emailHint ?? '')) {
      await window.accountManager.saveAccount({
        id: account.id,
        nickname: trimmedNickname,
        emailHint: trimmedEmail,
        note: account.note,
        color: account.color,
        isolationMode: account.isolationMode,
        preferredAuthMode: account.preferredAuthMode,
        plan: account.plan,
      });
    }
    await window.accountManager.cancelWorkflow();
    if (switchNow) {
      await window.accountManager.startSwitchAndRestart({ accountId: account.id });
    }
  };

  return (
    <div className="app-shell" data-platform={platform}>
      <Header
        lang={lang}
        activeTab={activeTab}
        onTabChange={setActiveTab}
        runtimeInfo={state.runtimeInfo}
        appStatus={state.appStatus}
        updateState={state.updateState}
        isRefreshing={state.isRefreshing}
        onRefresh={() => void window.accountManager.refreshAll().then(setState)}
        onCheckForUpdates={() =>
          void window.accountManager.checkForUpdates({ autoInstall: true }).then(setState)
        }
      />

      <main className="main-content">
        {state.updateState.phase !== 'idle' && (
          <div className="container" style={{ paddingBottom: 0 }}>
            <div
              className={`notice-banner ${
                state.updateState.phase === 'error'
                  ? 'warn'
                  : state.updateState.phase === 'up_to_date'
                    ? 'good'
                    : ''
              }`}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '12px',
              }}
            >
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: '13px', fontWeight: 500 }}>{state.updateState.message}</div>
                {state.updateState.phase === 'downloading' &&
                  typeof state.updateState.progressPercent === 'number' && (
                    <div
                      style={{
                        marginTop: '6px',
                        height: '4px',
                        borderRadius: '999px',
                        background: 'rgba(148, 163, 184, 0.2)',
                        overflow: 'hidden',
                      }}
                    >
                      <div
                        style={{
                          width: `${state.updateState.progressPercent}%`,
                          height: '100%',
                          background: 'var(--accent)',
                          transition: 'width 0.15s ease',
                        }}
                      />
                    </div>
                  )}
              </div>
              <div className="action-group">
                {state.updateState.releaseUrl &&
                  (state.updateState.phase === 'available' ||
                    state.updateState.phase === 'error') && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() =>
                        void window.accountManager.openExternalUrl(state.updateState.releaseUrl!)
                      }
                    >
                      <ExternalLink size={12} />
                      {t.app.openReleases}
                    </button>
                  )}
                {state.updateState.phase !== 'checking' &&
                  state.updateState.phase !== 'downloading' &&
                  state.updateState.phase !== 'verifying' &&
                  state.updateState.phase !== 'installing' && (
                    <button
                      type="button"
                      className="btn icon-btn"
                      title={t.app.dismissNotice}
                      onClick={() =>
                        void window.accountManager.dismissUpdateNotice().then(setState)
                      }
                    >
                      <X size={13} />
                    </button>
                  )}
              </div>
            </div>
          </div>
        )}
        {activeTab === 'dashboard' && (
          <div className="container">
            <ActiveBanner
              lang={lang}
              runtimeInfo={state.runtimeInfo}
              appStatus={state.appStatus}
              activeAccount={activeAccount}
              runningAccount={runningAccount}
              activeSession={activeSession}
              accountsCount={state.accounts.length}
              isBusy={isBusy}
              onRestartActive={() => void window.accountManager.restartActiveApp()}
              onSyncActiveToRunning={() =>
                void window.accountManager.syncActiveToRunning().then(setState)
              }
              onQuickCreateSystemSlot={() =>
                setFormModal({ open: true, defaultIsolationMode: 'system' })
              }
            />

            <div className="section-header">
              <div>
                <h2 className="section-title">{t.app.sectionTitle(state.accounts.length)}</h2>
                <div className="section-subtitle">{t.app.sectionSubtitle}</div>
              </div>
              <div className="action-group">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={isBusy}
                  onClick={() =>
                    void window.accountManager.quickAddAccount({ restartAfterLogin: false })
                  }
                >
                  <Globe size={14} />
                  {t.app.quickAddBtn}
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={isBusy}
                  onClick={() => setFormModal({ open: true, defaultIsolationMode: 'isolated' })}
                >
                  <Plus size={14} />
                  {t.app.customSlotBtn}
                </button>
            {state.accounts.some((account) => !account.disabled && state.sessionStatuses[account.id]?.authenticated && state.warmupStatuses[account.id]?.state !== 'restricted') && (
                <button type="button" className="btn btn-sm" title={w.hint} disabled={isBusy || state.isWarmingUp}
                  onClick={() => void window.accountManager.warmUp().then(setState).catch(() => undefined)}>
                  <Zap size={14} aria-hidden="true" />{state.isWarmingUp ? w.running : w.all}
                </button>
            )}

              </div>
            </div>

            {state.accounts.length > 0 && (
              <div className="quota-toolbar">
                <div className="action-group">
                  <div className="account-filter-bar" role="group" aria-label={q.filter}>
                    {accountFilters.map((filter) => (
                      <button
                        key={filter}
                        className="account-filter-button"
                        type="button"
                        aria-pressed={accountFilter === filter}
                        onClick={() => setAccountFilter(filter)}
                      >
                        {filterLabels[filter]} <span className="account-filter-count">{filterCounts[filter]}</span>
                      </button>
                    ))}
                  </div>
                  <label className="quota-control">
                    {q.sort}
                    <select
                      className="select quota-select"
                      value={quotaSortOption?.key ?? (accountSort === 'reset' ? 'reset' : 'default')}
                      onChange={(event) => setAccountSort(event.currentTarget.value)}
                    >
                      <option value="default">{q.defaultOrder}</option>
                      <option value="reset">{q.nearestReset}</option>
                      {quotaSortOptions.length > 0 && (
                        <optgroup label={q.remainingOrder}>
                          {quotaSortOptions.map(({ key, group, window }) => (
                            <option key={key} value={key}>{q.quotaSortOption(group, q.windows[window])}</option>
                          ))}
                        </optgroup>
                      )}
                    </select>
                  </label>
                </div>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={quotaRefreshDisabled || deletingIds.size > 0}
                  onClick={() => void handleRefreshQuotas()}
                >
                  {refreshingAllQuotas ? <Loader2 className="spin" size={14} /> : <RefreshCw size={14} />}
                  {refreshingAllQuotas ? q.refreshingAll : q.refreshAll}
                </button>
              </div>
            )}

            {state.accounts.length > 0 && !quotaRefreshAvailable && (
              <div className="section-subtitle">{q.featureUnavailable}</div>
            )}
            {quotaFailure && quotaFailure.accountId === undefined && (
              <div className="notice-banner warn" role="alert">{q.refreshFailed}</div>
            )}

            {state.accounts.length === 0 ? (
              <section className="card" style={{ padding: '28px', textAlign: 'center' }}>
                <ShieldCheck size={30} style={{ color: 'var(--accent)', marginBottom: '10px' }} />
                <div style={{ fontSize: '15px', fontWeight: 650, marginBottom: '6px' }}>
                  {t.app.emptyTitle}
                </div>
                <div
                  style={{
                    fontSize: '12.5px',
                    color: 'var(--text-muted)',
                    maxWidth: '560px',
                    margin: '0 auto 18px',
                    lineHeight: 1.6,
                  }}
                >
                  {t.app.emptyDescPrefix}
                  <code>HOME</code> / <code>APPDATA</code>
                  {t.app.emptyDescMiddle}
                  <code>agy acp</code>
                  {t.app.emptyDescSuffix}
                </div>
                <div className="action-group" style={{ justifyContent: 'center' }}>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={isBusy}
                    onClick={() =>
                      void window.accountManager.quickAddAccount({ restartAfterLogin: false })
                    }
                  >
                    <Globe size={14} />
                    {t.app.emptyQuickAddBtn}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={isBusy}
                    onClick={() => setFormModal({ open: true, defaultIsolationMode: 'system' })}
                  >
                    {t.app.emptySystemSlotBtn}
                  </button>
                </div>
              </section>
            ) : visibleAccounts.length === 0 ? (
              <div className="notice-banner">
                <span role="status">{q.noMatches}</span>
                <button type="button" className="btn btn-sm" onClick={() => setAccountFilter('all')}>
                  {q.clearFilter}
                </button>
              </div>
            ) : (
              <div className="accounts-grid">
                {visibleAccounts.map((account) => (
                  <AccountCard
                    key={account.id}
                    lang={lang}
                    account={account}
                    isActive={account.id === state.activeAccountId}
                    isActuallyRunning={
                      Boolean(state.appStatus?.running) &&
                      state.appStatus?.runningAccountId === account.id
                    }
                    session={state.sessionStatuses[account.id]}
                    quota={{
                      status: quotaStatuses[account.id],
                      now: quotaNow,
                      refreshMinutes: quotaRefreshMinutes,
                      isAuthenticated: !account.disabled && state.sessionStatuses[account.id]?.authenticated === true,
                      refreshing: quotaRequest?.accountId === account.id,
                      refreshDisabled: account.disabled === true || quotaRefreshDisabled || deletingIds.has(account.id),
                      refreshFailed: quotaFailure?.accountId === account.id,
                      onRefresh: () => void handleRefreshQuotas(account.id),
                    }}
                    isBusy={isBusy}
                    isWorkflowBusy={isWorkflowBusy}
                    isDeleting={deletingIds.has(account.id)}
                    onSwitchAndRestart={(acc) =>
                      void window.accountManager.startSwitchAndRestart({ accountId: acc.id })
                    }
                    onStartLogin={(acc, mode: AuthMode) =>
                      void window.accountManager.startLogin({
                        accountId: acc.id,
                        authMode: mode,
                        restartAfterLogin: false,
                      })
                    }
                    onLogout={(acc) => void handleLogoutAccount(acc)}
                    onOpenFolder={(acc) =>
                      void window.accountManager.openProfileInFinder(acc.id)
                    }
                    onEdit={(acc) => setFormModal({ open: true, editing: acc })}
                    onDelete={(acc) => void handleDeleteAccount(acc)}
                    warmup={state.warmupStatuses[account.id]}
                    warmupBusy={state.isWarmingUp}
                    onSetDisabled={() => void window.accountManager.setAccountDisabled(account.id, !account.disabled).then(setState)}
                    onWarmup={() => void window.accountManager.warmUp(account.id).then(setState).catch(() => undefined)}
                  />
                ))}
              </div>
            )}
          </div>
        )}

        {activeTab === 'settings' && (
          <SettingsView
            lang={lang}
            systemLocale={state.systemLocale || browserLocale}
            settings={state.settings}
            runtimeInfo={state.runtimeInfo}
            updateState={state.updateState}
            onUpdateSettings={handleUpdateSettings}
            onRunPostRestartHooks={async () => {
              const res = await window.accountManager.runPostRestartHooks();
              setState(res.snapshot);
              return res.result;
            }}
            onCheckForUpdates={() =>
              void window.accountManager.checkForUpdates({ autoInstall: true }).then(setState)
            }
            onOpenExternalUrl={(url) => void window.accountManager.openExternalUrl(url)}
            onOpenProfilesFolder={() => void window.accountManager.openProfileInFinder()}
          />
        )}

        {activeTab === 'audit' && (
          <AuditLogView
            lang={lang}
            entries={state.auditLog}
            onClear={() => void window.accountManager.clearAuditLog().then(setState)}
          />
        )}
      </main>

      {formModal.open && (
        <AccountFormModal
          lang={lang}
          initial={formModal.editing}
          defaultAuthMode={state.settings.defaultAuthMode}
          hasSystemSlot={hasSystemSlot}
          defaultIsolationMode={formModal.defaultIsolationMode}
          onClose={() => setFormModal({ open: false })}
          onSave={handleSaveAccount}
        />
      )}

      <WorkflowModal
        lang={lang}
        workflowState={state.workflowState}
        targetAccount={targetAccount}
        onSubmitCode={(code) => window.accountManager.submitAuthCode(code)}
        onCopyUrl={(url) => window.accountManager.copyText(url)}
        onOpenUrl={(url) => window.accountManager.openExternalUrl(url)}
        onQuickAddFinish={handleQuickAddFinish}
        onCancelOrClose={() => window.accountManager.cancelWorkflow()}
      />
    </div>
  );
}
