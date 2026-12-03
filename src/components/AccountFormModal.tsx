import { X } from 'lucide-react';
import { FormEvent, useState } from 'react';
import { getMessages } from '../../shared/i18n';
import type {
  AccountPlan,
  AccountProfile,
  AccountSaveInput,
  AuthMode,
  IsolationMode,
  ResolvedLanguage,
} from '../../shared/types';
import { accountPlans, getQuotaMessages } from '../quotaMessages';

const PRESET_COLORS = [
  '#3b82f6',
  '#10b981',
  '#8b5cf6',
  '#f59e0b',
  '#ec4899',
  '#06b6d4',
  '#ef4444',
];

interface AccountFormModalProps {
  lang: ResolvedLanguage;
  initial?: AccountProfile;
  defaultAuthMode: AuthMode;
  hasSystemSlot: boolean;
  defaultIsolationMode?: IsolationMode;
  onClose: () => void;
  onSave: (input: AccountSaveInput) => Promise<void>;
}

export function AccountFormModal({
  lang,
  initial,
  defaultAuthMode,
  hasSystemSlot,
  defaultIsolationMode,
  onClose,
  onSave,
}: AccountFormModalProps) {
  const f = getMessages(lang).form;
  const q = getQuotaMessages(lang);
  const [nickname, setNickname] = useState(initial?.nickname ?? '');
  const [emailHint, setEmailHint] = useState(initial?.emailHint ?? '');
  const [note, setNote] = useState(initial?.note ?? '');
  const [plan, setPlan] = useState<AccountPlan>(initial?.plan ?? 'unknown');
  const [color, setColor] = useState(initial?.color ?? PRESET_COLORS[0]);
  const [isolationMode, setIsolationMode] = useState<IsolationMode>(
    initial?.isolationMode ?? defaultIsolationMode ?? 'isolated',
  );
  const [preferredAuthMode, setPreferredAuthMode] = useState<AuthMode>(
    initial?.preferredAuthMode ?? defaultAuthMode,
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!nickname.trim()) {
      setError(f.validationNameRequired);
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onSave({
        id: initial?.id,
        nickname,
        emailHint,
        note,
        plan,
        color,
        isolationMode,
        preferredAuthMode,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3 className="modal-title">{initial ? f.titleEdit : f.titleAdd}</h3>
          <button type="button" className="btn icon-btn" onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <div className="form-field">
            <label htmlFor="acc-nickname">{f.nicknameLabel}</label>
            <input
              id="acc-nickname"
              className="input"
              placeholder={f.nicknamePlaceholder}
              value={nickname}
              onChange={(e) => setNickname(e.target.value)}
              autoFocus
            />
          </div>

          <div className="form-field">
            <label htmlFor="acc-email">{f.emailLabel}</label>
            <input
              id="acc-email"
              className="input"
              placeholder={f.emailPlaceholder}
              value={emailHint}
              onChange={(e) => setEmailHint(e.target.value)}
            />
          </div>

          <div className="form-field">
            <label htmlFor="acc-isolation">{f.isolationLabel}</label>
            <select
              id="acc-isolation"
              className="select"
              value={isolationMode}
              disabled={Boolean(initial)}
              onChange={(e) => setIsolationMode(e.target.value as IsolationMode)}
            >
              <option value="isolated">{f.isolationIsolated}</option>
              <option value="system" disabled={hasSystemSlot && initial?.isolationMode !== 'system'}>
                {f.isolationSystem}
              </option>
            </select>
            {initial && (
              <div style={{ fontSize: '11.5px', color: 'var(--text-muted)' }}>
                {f.isolationImmutableHint}
              </div>
            )}
          </div>

          <div className="form-field">
            <label htmlFor="acc-auth">{f.authLabel}</label>
            <select
              id="acc-auth"
              className="select"
              value={preferredAuthMode}
              onChange={(e) => setPreferredAuthMode(e.target.value as AuthMode)}
            >
              <option value="terminal-login">{f.authTerminal}</option>
              <option value="oauth-personal">{f.authPersonal}</option>
              <option value="oauth-business">{f.authBusiness}</option>
            </select>
          </div>

          <div className="form-field">
            <label htmlFor="acc-plan">{q.plan}</label>
            <select
              id="acc-plan"
              className="select"
              aria-describedby="acc-plan-hint"
              value={plan}
              onChange={(e) => setPlan(e.currentTarget.value as AccountPlan)}
            >
              {accountPlans.map((option) => (
                <option key={option} value={option}>{q.plans[option]}</option>
              ))}
            </select>
            <div className="form-hint" id="acc-plan-hint">{q.planHint}</div>
          </div>

          <div className="form-field">
            <label>{f.colorLabel}</label>
            <div className="color-swatches">
              {PRESET_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  className={`color-swatch ${color === c ? 'selected' : ''}`}
                  style={{ background: c }}
                  onClick={() => setColor(c)}
                  aria-label={f.colorAria(c)}
                />
              ))}
            </div>
          </div>

          <div className="form-field">
            <label htmlFor="acc-note">{f.noteLabel}</label>
            <textarea
              id="acc-note"
              className="textarea"
              rows={2}
              placeholder={f.notePlaceholder}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>

          {error && (
            <div className="notice-banner warn">
              <span>{error}</span>
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
            <button type="button" className="btn" onClick={onClose}>
              {f.cancel}
            </button>
            <button type="submit" className="btn btn-primary" disabled={submitting}>
              {submitting ? f.saving : f.save}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
