import { AppWindow, CheckCircle2, FolderCog, RotateCw, ShieldCheck } from 'lucide-react';
import { getMessages } from '../../shared/i18n';
import type {
  AccountProfile,
  AntigravityAppStatus,
  ProfileSessionStatus,
  ResolvedLanguage,
  RuntimeInfo,
} from '../../shared/types';

interface ActiveBannerProps {
  lang: ResolvedLanguage;
  runtimeInfo: RuntimeInfo | null;
  appStatus: AntigravityAppStatus | null;
  activeAccount?: AccountProfile;
  runningAccount?: AccountProfile;
  activeSession?: ProfileSessionStatus;
  accountsCount: number;
  isBusy: boolean;
  onRestartActive: () => void;
  onSyncActiveToRunning: () => void;
  onQuickCreateSystemSlot: () => void;
}

function formatCompactHomePath(profileHome: string): string {
  const compactHome = profileHome
    .replace(/^\/Users\/[^/]+/, '~')
    .replace(/^\/home\/[^/]+/, '~')
    .replace(/^[A-Za-z]:\\Users\\[^\\]+/, '~');
  return compactHome.replace(
    /[\\/]([0-9a-f]{8})-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    '/$1…',
  );
}

export function ActiveBanner({
  lang,
  runtimeInfo,
  appStatus,
  activeAccount,
  runningAccount,
  activeSession,
  accountsCount,
  isBusy,
  onRestartActive,
  onSyncActiveToRunning,
  onQuickCreateSystemSlot,
}: ActiveBannerProps) {
  const b = getMessages(lang).banner;

  if (runtimeInfo?.error && !runtimeInfo.agyPath) {
    return (
      <section className="notice-banner warn">
        <div>
          <strong>{b.agyMissingPrefix}</strong>
          {runtimeInfo.error}
        </div>
      </section>
    );
  }

  return (
    <section className="card hero-card">
      <div className="hero-top">
        <div className="hero-identity">
          <div
            className="avatar-dot"
            style={{ background: activeAccount?.color ?? '#3b82f6' }}
          >
            {activeAccount ? activeAccount.nickname.slice(0, 1).toUpperCase() : 'A'}
          </div>
          <div>
            <h2 className="hero-title">
              {b.activeTitle(activeAccount?.nickname)}
              {activeAccount && (
                <span className={`chip ${activeSession?.authenticated ? 'good' : 'warn'}`}>
                  <CheckCircle2 size={11} />
                  {activeSession?.authenticated ? b.sessionReady : b.sessionPending}
                </span>
              )}
              {appStatus && (
                <span className={`chip ${appStatus.running ? 'accent' : ''}`}>
                  <AppWindow size={11} />
                  {appStatus.running
                    ? b.appRunning(appStatus.pids.length)
                    : appStatus.exists
                      ? b.appStopped
                      : b.appNotFound}
                </span>
              )}
            </h2>
            <div className="hero-sub">
              {activeAccount?.emailHint && activeAccount.emailHint !== activeAccount.nickname && (
                <span>{activeAccount.emailHint}</span>
              )}
              {activeSession?.profileHome && (
                <span
                  className="mono"
                  title={b.isolatedHomeTitle(activeSession.profileHome)}
                >
                  <FolderCog size={11} style={{ verticalAlign: '-1px', marginRight: 4 }} />
                  HOME={formatCompactHomePath(activeSession.profileHome)}
                </span>
              )}
              {!activeAccount && <span>{b.emptyHint}</span>}
            </div>
          </div>
        </div>

        <div className="action-group">
          {!activeAccount && accountsCount === 0 && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={isBusy}
              onClick={onQuickCreateSystemSlot}
            >
              <ShieldCheck size={13} />
              {b.adoptSystemBtn}
            </button>
          )}
          {activeAccount && (
            <button
              type="button"
              className="btn btn-sm"
              disabled={isBusy}
              onClick={onRestartActive}
              title={b.restartActiveTitle}
            >
              <RotateCw size={13} />
              {b.restartActiveBtn}
            </button>
          )}
        </div>
      </div>

      {appStatus?.running &&
        activeAccount &&
        appStatus.runningProfileHome &&
        appStatus.runningAccountId !== activeAccount.id && (
          <div className="notice-banner warn" style={{ marginTop: '12px' }}>
            <div>
              <strong>{b.mismatchPrefix}</strong>
              {b.mismatchBody(
                runningAccount
                  ? runningAccount.nickname
                  : b.mismatchUnmanaged(formatCompactHomePath(appStatus.runningProfileHome)),
                activeAccount.nickname,
              )}
            </div>
            <div className="action-group">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={isBusy}
                onClick={onRestartActive}
              >
                <RotateCw size={12} />
                {b.switchBackBtn(activeAccount.nickname)}
              </button>
              {runningAccount && (
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={isBusy}
                  onClick={onSyncActiveToRunning}
                >
                  {b.syncActiveBtn}
                </button>
              )}
            </div>
          </div>
        )}
    </section>
  );
}
