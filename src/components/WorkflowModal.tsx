import { Check, Copy, ExternalLink, Loader2, Power, Send, X } from 'lucide-react';
import { FormEvent, useEffect, useState } from 'react';
import { getMessages } from '../../shared/i18n';
import type { AccountProfile, ResolvedLanguage, WorkflowState } from '../../shared/types';

interface WorkflowModalProps {
  lang: ResolvedLanguage;
  workflowState: WorkflowState;
  targetAccount?: AccountProfile;
  onSubmitCode: (code: string) => Promise<void>;
  onCopyUrl: (url: string) => Promise<void>;
  onOpenUrl: (url: string) => Promise<void>;
  onQuickAddFinish: (
    account: AccountProfile,
    updates: { nickname: string; emailHint: string },
    switchNow: boolean,
  ) => Promise<void>;
  onCancelOrClose: () => Promise<void>;
}

const PHASE_ORDER = [
  'preparing_env',
  'probing',
  'awaiting_auth',
  'quitting_app',
  'launching_app',
  'done',
] as const;

function getStepState(currentPhase: WorkflowState['phase'], targetPhase: string): string {
  if (currentPhase === targetPhase) return 'active';
  const curIdx = PHASE_ORDER.indexOf(currentPhase as (typeof PHASE_ORDER)[number]);
  const tgtIdx = PHASE_ORDER.indexOf(targetPhase as (typeof PHASE_ORDER)[number]);
  if (curIdx !== -1 && tgtIdx !== -1 && curIdx > tgtIdx) return 'done';
  if (currentPhase === 'done') return 'done';
  return '';
}

export function WorkflowModal({
  lang,
  workflowState,
  targetAccount,
  onSubmitCode,
  onCopyUrl,
  onOpenUrl,
  onQuickAddFinish,
  onCancelOrClose,
}: WorkflowModalProps) {
  const w = getMessages(lang).workflow;
  const [code, setCode] = useState('');
  const [copied, setCopied] = useState(false);
  const [submittingCode, setSubmittingCode] = useState(false);
  const [submitErr, setSubmitErr] = useState<string | null>(null);

  const [quickNickname, setQuickNickname] = useState('');
  const [quickEmailHint, setQuickEmailHint] = useState('');
  const [finishingQuickAdd, setFinishingQuickAdd] = useState(false);

  useEffect(() => {
    if (targetAccount) {
      setQuickNickname(targetAccount.nickname);
      setQuickEmailHint(targetAccount.emailHint ?? '');
    }
  }, [targetAccount?.id, targetAccount?.nickname, targetAccount?.emailHint, workflowState.phase]);

  if (workflowState.phase === 'idle') {
    return null;
  }

  const isTerminalFinished =
    workflowState.phase === 'done' ||
    workflowState.phase === 'error' ||
    workflowState.phase === 'cancelled';

  const isQuickAddDone =
    workflowState.kind === 'quick_add' &&
    workflowState.phase === 'done' &&
    Boolean(targetAccount);

  const modalTitle =
    workflowState.kind === 'quick_add'
      ? w.titleQuickAdd
      : workflowState.kind === 'login'
        ? w.titleLogin
        : w.titleSwitch;

  const handleCopy = async () => {
    if (!workflowState.detectedUrl) return;
    await onCopyUrl(workflowState.detectedUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleSubmitCode = async (e: FormEvent) => {
    e.preventDefault();
    if (!code.trim()) return;
    setSubmittingCode(true);
    setSubmitErr(null);
    try {
      await onSubmitCode(code);
      setCode('');
    } catch (err) {
      setSubmitErr(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmittingCode(false);
    }
  };

  const handleQuickFinishClick = async (switchNow: boolean) => {
    if (!targetAccount) return;
    setFinishingQuickAdd(true);
    try {
      await onQuickAddFinish(
        targetAccount,
        { nickname: quickNickname, emailHint: quickEmailHint },
        switchNow,
      );
    } finally {
      setFinishingQuickAdd(false);
    }
  };

  return (
    <div className="modal-backdrop">
      <div className="modal-panel" style={{ maxWidth: '620px' }}>
        <div className="modal-header">
          <h3 className="modal-title">
            {modalTitle}
            {targetAccount ? (lang === 'zh-CN' ? `：${targetAccount.nickname}` : `: ${targetAccount.nickname}`) : ''}
          </h3>
          <button
            type="button"
            className="btn icon-btn"
            disabled={finishingQuickAdd}
            onClick={() => void onCancelOrClose()}
          >
            <X size={15} />
          </button>
        </div>

        <div className="stepper">
          <div className={`step-pill ${getStepState(workflowState.phase, 'preparing_env')}`}>
            <span>{w.step1}</span>
          </div>
          <div className={`step-pill ${getStepState(workflowState.phase, 'probing')}`}>
            <span>{w.step2}</span>
          </div>
          {workflowState.restartAfterLogin !== false && (
            <>
              <div className={`step-pill ${getStepState(workflowState.phase, 'quitting_app')}`}>
                <span>{w.step3}</span>
              </div>
              <div className={`step-pill ${getStepState(workflowState.phase, 'launching_app')}`}>
                <span>{w.step4}</span>
              </div>
            </>
          )}
        </div>

        <div
          className={`notice-banner ${
            workflowState.phase === 'error'
              ? 'warn'
              : workflowState.phase === 'done'
                ? 'good'
                : 'accent'
          }`}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            {!isTerminalFinished && <Loader2 size={15} className="spin" />}
            <span>{workflowState.message}</span>
          </div>
        </div>

        {workflowState.error && (
          <div className="notice-banner warn">
            <span>
              {w.errorPrefix}
              {workflowState.error}
            </span>
          </div>
        )}

        {workflowState.phase === 'awaiting_auth' && workflowState.authMode === 'terminal-login' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            {workflowState.detectedUrl && (
              <div
                className="card"
                style={{ padding: '12px', display: 'flex', flexDirection: 'column', gap: '8px' }}
              >
                <div style={{ fontSize: '12px', fontWeight: 600 }}>{w.terminalTitle}</div>
                <div
                  className="mono"
                  style={{
                    fontSize: '11px',
                    color: 'var(--text-muted)',
                    wordBreak: 'break-all',
                  }}
                >
                  {workflowState.detectedUrl}
                </div>
                <div className="action-group">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => void handleCopy()}
                  >
                    {copied ? <Check size={12} /> : <Copy size={12} />}
                    {copied ? w.copiedUrl : w.copyUrl}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => void onOpenUrl(workflowState.detectedUrl!)}
                  >
                    <ExternalLink size={12} />
                    {w.openInBrowser}
                  </button>
                </div>
              </div>
            )}

            {workflowState.terminalOutput && (
              <div className="terminal-box">{workflowState.terminalOutput}</div>
            )}

            <form onSubmit={handleSubmitCode} style={{ display: 'flex', gap: '8px' }}>
              <input
                className="input mono"
                placeholder={w.codePlaceholder}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                autoFocus
              />
              <button
                type="submit"
                className="btn btn-primary"
                disabled={submittingCode || !code.trim()}
              >
                <Send size={13} />
                {submittingCode ? w.submitting : w.submit}
              </button>
            </form>
            {submitErr && (
              <div className="notice-banner warn">
                <span>{submitErr}</span>
              </div>
            )}
          </div>
        )}

        {workflowState.phase === 'awaiting_auth' && workflowState.authMode !== 'terminal-login' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <div style={{ fontSize: '12.5px', color: 'var(--text-secondary)', lineHeight: 1.55 }}>
              {w.browserAuthDescPrefix}
              <code>agy acp</code>
              {w.browserAuthDescMiddle}
              {targetAccount?.emailHint
                ? w.browserAuthDescWithEmail(targetAccount.emailHint)
                : w.browserAuthDescNoEmail}
            </div>

            {workflowState.detectedUrl && (
              <div className="action-group">
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => void onOpenUrl(workflowState.detectedUrl!)}
                >
                  <ExternalLink size={12} />
                  {w.reopenBrowserBtn}
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => void handleCopy()}
                >
                  {copied ? <Check size={12} /> : <Copy size={12} />}
                  {copied ? w.copiedUrl : w.copyLoginUrl}
                </button>
              </div>
            )}
          </div>
        )}

        {isQuickAddDone && targetAccount && (
          <div
            className="card"
            style={{ padding: '14px', display: 'flex', flexDirection: 'column', gap: '10px' }}
          >
            <div style={{ fontSize: '12.5px', fontWeight: 650 }}>
              {targetAccount.emailHint
                ? w.quickDetectedEmail(targetAccount.emailHint)
                : w.quickOptionalNote}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
              <div className="form-field">
                <label htmlFor="quick-nickname">{w.quickNicknameLabel}</label>
                <input
                  id="quick-nickname"
                  className="input"
                  value={quickNickname}
                  onChange={(e) => setQuickNickname(e.target.value)}
                  placeholder={w.quickNicknamePlaceholder}
                />
              </div>
              <div className="form-field">
                <label htmlFor="quick-email">{w.quickEmailLabel}</label>
                <input
                  id="quick-email"
                  className="input"
                  value={quickEmailHint}
                  onChange={(e) => setQuickEmailHint(e.target.value)}
                  placeholder={w.quickEmailPlaceholder}
                />
              </div>
            </div>
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', flexWrap: 'wrap' }}>
          {isQuickAddDone ? (
            <>
              <button
                type="button"
                className="btn"
                disabled={finishingQuickAdd}
                onClick={() => void handleQuickFinishClick(false)}
              >
                {w.quickDoneLater}
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={finishingQuickAdd}
                onClick={() => void handleQuickFinishClick(true)}
              >
                <Power size={13} />
                {w.quickDoneSwitch}
              </button>
            </>
          ) : (
            <button
              type="button"
              className={`btn ${isTerminalFinished ? 'btn-primary' : ''}`}
              onClick={() => void onCancelOrClose()}
            >
              {isTerminalFinished ? w.doneBtn : w.cancelBtn}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
