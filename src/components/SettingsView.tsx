import { ArrowUpCircle, ExternalLink, FolderOpen, Play, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import {
  detectLanguageFromLocale,
  getLanguageDisplayLabel,
  getMessages,
} from '../../shared/i18n';
import type {
  AppSettings,
  AuthMode,
  LanguageSetting,
  PostRestartCommandItem,
  PostRestartHooksResult,
  ResolvedLanguage,
  RuntimeInfo,
  UpdateState,
} from '../../shared/types';
import { getQuotaMessages, quotaRefreshIntervals } from '../quotaMessages';

import { getWarmupMessages } from '../warmupMessages';

interface SettingsViewProps {
  lang: ResolvedLanguage;
  systemLocale: string;
  settings: AppSettings;
  runtimeInfo: RuntimeInfo | null;
  updateState: UpdateState;
  onUpdateSettings: (partial: Partial<AppSettings>) => Promise<void>;
  onRunPostRestartHooks: () => Promise<PostRestartHooksResult>;
  onCheckForUpdates: () => void;
  onOpenExternalUrl: (url: string) => void;
  onOpenProfilesFolder: () => void;
}

interface ToggleSwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: string;
  title?: string;
}

function ToggleSwitch({ checked, onChange, label, title }: ToggleSwitchProps) {
  return (
    <label className="toggle-switch" title={title}>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="switch-track" aria-hidden="true">
        <span className="switch-thumb" />
      </span>
      {label !== undefined && <span className="toggle-label">{label}</span>}
    </label>
  );
}

export function SettingsView({
  lang,
  systemLocale,
  settings,
  runtimeInfo,
  updateState,
  onUpdateSettings,
  onRunPostRestartHooks,
  onCheckForUpdates,
  onOpenExternalUrl,
  onOpenProfilesFolder,
}: SettingsViewProps) {
  const s = getMessages(lang).settings;
  const q = getQuotaMessages(lang);
  const detectedSystemLangLabel = getLanguageDisplayLabel(detectLanguageFromLocale(systemLocale));

  const [agyInput, setAgyInput] = useState(settings.agyPathOverride);
  const [appPathInput, setAppPathInput] = useState(settings.antigravityAppPath);
  const [profilesDirInput, setProfilesDirInput] = useState(settings.profilesRootDir);
  const [extraArgsInput, setExtraArgsInput] = useState(settings.extraLaunchArgs);
  const [postCommands, setPostCommands] = useState<PostRestartCommandItem[]>(() =>
    settings.postRestartCommands?.length
      ? settings.postRestartCommands
      : settings.postRestartCommand.trim()
        ? [
            {
              id: window.crypto.randomUUID(),
              name: s.legacyCommandName,
              command: settings.postRestartCommand.trim(),
              enabled: true,
            },
          ]
        : [],
  );
  const [savedNotice, setSavedNotice] = useState(false);
  const [hooksRunning, setHooksRunning] = useState(false);
  const [hooksNotice, setHooksNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [savingQuotaInterval, setSavingQuotaInterval] = useState(false);
  const [quotaIntervalSaveFailed, setQuotaIntervalSaveFailed] = useState(false);
  const quotaRefreshMinutes = quotaRefreshIntervals.find(
    (minutes) => minutes === settings.quotaRefreshMinutes,
  ) ?? 0;

  const handleQuotaIntervalChange = async (minutes: number) => {
    setSavingQuotaInterval(true);
    setQuotaIntervalSaveFailed(false);
    try {
      await onUpdateSettings({ quotaRefreshMinutes: minutes });
    } catch {
      setQuotaIntervalSaveFailed(true);
    } finally {
      setSavingQuotaInterval(false);
    }
  };

  const warmup = getWarmupMessages(lang);
  const [savingWarmupSchedule, setSavingWarmupSchedule] = useState(false);
  const updateWarmupWindow = async (window: keyof AppSettings['warmupSchedule'], checked: boolean) => {
    setSavingWarmupSchedule(true);
    try {
      await onUpdateSettings({ warmupSchedule: { ...settings.warmupSchedule, [window]: checked } });
    } finally {
      setSavingWarmupSchedule(false);
    }
  };

  const handleAddCommand = () => {
    setPostCommands((prev) => [
      ...prev,
      {
        id: window.crypto.randomUUID(),
        name: '',
        command: '',
        enabled: true,
      },
    ]);
  };

  const handleUpdateCommand = (id: string, patch: Partial<PostRestartCommandItem>) => {
    setPostCommands((prev) => prev.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  };

  const handleRemoveCommand = (id: string) => {
    setPostCommands((prev) => prev.filter((item) => item.id !== id));
  };

  const handleSavePaths = async () => {
    const cleanedCommands = postCommands
      .map((item) => ({
        ...item,
        name: item.name.trim(),
        command: item.command.trim(),
      }))
      .filter((item) => item.name.length > 0 || item.command.length > 0);
    setPostCommands(cleanedCommands);

    await onUpdateSettings({
      agyPathOverride: agyInput.trim(),
      antigravityAppPath: appPathInput.trim() || settings.antigravityAppPath,
      profilesRootDir: profilesDirInput.trim() || settings.profilesRootDir,
      extraLaunchArgs: extraArgsInput.trim(),
      postRestartCommand: '',
      postRestartCommands: cleanedCommands,
    });
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 1800);
  };

  const handleRunHooksNow = async () => {
    setHooksRunning(true);
    setHooksNotice(null);
    try {
      await handleSavePaths();
      const res = await onRunPostRestartHooks();
      if (res.total === 0) {
        setHooksNotice({ ok: false, text: s.hooksNoneEnabled });
      } else if (res.failed.length === 0) {
        setHooksNotice({ ok: true, text: s.hooksSuccess(res.succeeded, res.total) });
      } else {
        const failedNames = res.failed.map((f) => f.name).join(lang === 'zh-CN' ? '、' : ', ');
        setHooksNotice({
          ok: false,
          text: s.hooksFailed(res.succeeded, res.total, failedNames),
        });
      }
    } catch (err) {
      setHooksNotice({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setHooksRunning(false);
    }
  };

  return (
    <div className="container">
      <div className="section-header">
        <div>
          <h2 className="section-title">{s.title}</h2>
          <div className="section-subtitle">{q.isolation}</div>
        </div>
      </div>

      <div className="settings-list">
        <div className="card setting-row">
          <div className="setting-info">
            <label className="setting-title" htmlFor="quota-refresh-minutes">{q.autoRefresh}</label>
            <div className="setting-desc" id="quota-refresh-hint">{q.autoRefreshHint}</div>
            {quotaIntervalSaveFailed && (
              <div className="quota-error" role="alert">{q.saveIntervalFailed}</div>
            )}
          </div>
          <select
            id="quota-refresh-minutes"
            className="select quota-select"
            aria-describedby="quota-refresh-hint"
            value={quotaRefreshMinutes}
            disabled={savingQuotaInterval}
            onChange={(event) => void handleQuotaIntervalChange(Number(event.currentTarget.value))}
          >
            {quotaRefreshIntervals.map((minutes) => (
              <option key={minutes} value={minutes}>
                {minutes === 0 ? q.disabled : q.everyMinutes(minutes)}
              </option>
            ))}
          </select>
        </div>

        <div className="card setting-row">
          <div className="setting-info">
            <div className="setting-title">{s.agyPathTitle}</div>
            <div className="setting-desc">
              {s.agyPathResolved}
              <span className="mono">{runtimeInfo?.agyPath ?? s.agyPathNotFound}</span>
              {runtimeInfo?.agyVersion ? ` (${runtimeInfo.agyVersion})` : ''}
              {s.agyPathSuffix}
            </div>
          </div>
          <div style={{ minWidth: '300px' }}>
            <input
              className="input mono"
              placeholder={s.agyPathPlaceholder}
              value={agyInput}
              onChange={(e) => setAgyInput(e.target.value)}
            />
          </div>
        </div>

        <div className="card setting-row">
          <div className="setting-info">
            <div className="setting-title">{s.appPathTitle}</div>
            <div className="setting-desc">{s.appPathDesc}</div>
          </div>
          <div style={{ minWidth: '300px' }}>
            <input
              className="input mono"
              value={appPathInput}
              onChange={(e) => setAppPathInput(e.target.value)}
            />
          </div>
        </div>

        <div className="card setting-row">
          <div className="setting-info">
            <div className="setting-title">{s.profilesRootTitle}</div>
            <div className="setting-desc">
              {s.profilesRootDescPrefix}
              <code>HOME</code> / <code>APPDATA</code>
              {s.profilesRootDescSuffix}
            </div>
          </div>
          <div className="action-group" style={{ minWidth: '340px' }}>
            <input
              className="input mono"
              value={profilesDirInput}
              onChange={(e) => setProfilesDirInput(e.target.value)}
              style={{ flex: 1 }}
            />
            <button type="button" className="btn btn-sm" onClick={onOpenProfilesFolder}>
              <FolderOpen size={13} />
              {s.openBtn}
            </button>
          </div>
        </div>

        <div className="card setting-row">
          <div className="setting-info">
            <div className="setting-title">{s.extraArgsTitle}</div>
            <div className="setting-desc">
              {s.extraArgsDescPrefix}
              <code>--remote-debugging-port=58321 --disable-gpu-sandbox</code>).{' '}
              <strong>{s.extraArgsDescStrong}</strong>
              {s.extraArgsDescSuffix}
            </div>
          </div>
          <div className="action-group" style={{ minWidth: '360px', flex: '0 1 440px' }}>
            <input
              className="input mono"
              placeholder={s.extraArgsPlaceholder}
              value={extraArgsInput}
              onChange={(e) => setExtraArgsInput(e.target.value)}
              style={{ flex: 1 }}
            />
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setExtraArgsInput('--remote-debugging-port=58321')}
            >
              {s.fillCdpBtn}
            </button>
          </div>
        </div>

        <div className="card setting-row" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '12px',
              flexWrap: 'wrap',
            }}
          >
            <div className="setting-info">
              <div className="setting-title">{s.hooksTitle}</div>
              <div className="setting-desc">
                {s.hooksDescPrefix}
                <code>antigravity-context-viewer</code> <code>live</code> &amp;{' '}
                <code>obsidian-prism</code> <code>npm run inject</code>).{' '}
                <strong>{s.hooksDescStrong}</strong>
                {s.hooksDescSuffix}
              </div>
            </div>
            <div className="action-group">
              <button
                type="button"
                className="btn btn-sm"
                disabled={hooksRunning || !postCommands.some((c) => c.enabled && c.command.trim())}
                onClick={() => void handleRunHooksNow()}
                title={s.runHooksTitle}
              >
                <Play size={13} />
                {hooksRunning ? s.runningHooksBtn : s.runHooksBtn}
              </button>
              <button type="button" className="btn btn-sm" onClick={handleAddCommand}>
                <Plus size={13} />
                {s.addCommandBtn}
              </button>
            </div>
          </div>

          {hooksNotice && (
            <div
              style={{
                fontSize: '12px',
                padding: '6px 10px',
                borderRadius: '6px',
                background: hooksNotice.ok ? 'rgba(16, 185, 129, 0.12)' : 'rgba(239, 68, 68, 0.12)',
                color: hooksNotice.ok ? '#10b981' : '#ef4444',
                marginTop: '6px',
              }}
            >
              {hooksNotice.text}
            </div>
          )}

          {postCommands.length === 0 ? (
            <div style={{ fontSize: '12px', color: 'var(--text-muted)', padding: '6px 0' }}>
              {s.hooksEmpty}
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '6px' }}>
              {postCommands.map((item) => (
                <div
                  key={item.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                    flexWrap: 'wrap',
                  }}
                >
                  <ToggleSwitch
                    checked={item.enabled}
                    onChange={(checked) => handleUpdateCommand(item.id, { enabled: checked })}
                    title={s.toggleHookTitle}
                  />
                  <input
                    className="input"
                    style={{ width: '170px' }}
                    placeholder={s.hookNamePlaceholder}
                    value={item.name}
                    onChange={(e) => handleUpdateCommand(item.id, { name: e.target.value })}
                  />
                  <input
                    className="input mono"
                    style={{ flex: 1, minWidth: '240px' }}
                    placeholder={s.hookCmdPlaceholder}
                    value={item.command}
                    onChange={(e) => handleUpdateCommand(item.id, { command: e.target.value })}
                  />
                  <button
                    type="button"
                    className="btn icon-btn btn-danger"
                    onClick={() => handleRemoveCommand(item.id)}
                    title={s.removeHookTitle}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => void handleSavePaths()}
          >
            {savedNotice ? s.savedPathsBtn : s.savePathsBtn}
          </button>
        </div>

        <div className="card setting-row">
          <div className="setting-info">
            <div className="setting-title">{s.defaultAuthTitle}</div>
            <div className="setting-desc">{s.defaultAuthDesc}</div>
          </div>
          <select
            className="select"
            style={{ width: '260px' }}
            value={settings.defaultAuthMode}
            onChange={(e) =>
              void onUpdateSettings({ defaultAuthMode: e.target.value as AuthMode })
            }
          >
            <option value="terminal-login">{s.authOptTerminal}</option>
            <option value="oauth-personal">{s.authOptPersonal}</option>
            <option value="oauth-business">{s.authOptBusiness}</option>
          </select>
        </div>

        <div className="card setting-row">
          <div className="setting-info">
            <div className="setting-title">{s.shareConvTitle}</div>
            <div className="setting-desc">
              {s.shareConvDescPrefix}
              <code>conversations</code>, <code>brain</code>, <code>annotations</code>,{' '}
              <code>projects</code>, <code>scratch</code>
              {s.shareConvDescSuffix}
            </div>
          </div>
          <ToggleSwitch
            checked={settings.shareConversationsAndProjects}
            onChange={(checked) =>
              void onUpdateSettings({ shareConversationsAndProjects: checked })
            }
            label={settings.shareConversationsAndProjects ? s.enabled : s.disabled}
          />
        </div>

        <div className="card setting-row">
          <div className="setting-info">
            <div className="setting-title">{s.autoRestoreTitle}</div>
            <div className="setting-desc">{s.autoRestoreDesc}</div>
          </div>
          <ToggleSwitch
            checked={settings.autoRestoreActiveAccount}
            onChange={(checked) =>
              void onUpdateSettings({ autoRestoreActiveAccount: checked })
            }
            label={settings.autoRestoreActiveAccount ? s.enabled : s.disabled}
          />
        </div>

        <div className="card setting-row">
          <div className="setting-info">
            <div className="setting-title">{s.shareGlobalTitle}</div>
            <div className="setting-desc">
              {s.shareGlobalDescPrefix}
              <code>config.json</code>, <code>app_storage.json</code>, <code>window_state.json</code>
              {s.shareGlobalDescMiddle}
              <code>skills</code>, <code>plugins</code>, <code>rules</code>, <code>GEMINI.md</code>
              {s.shareGlobalDescSuffix}
            </div>
          </div>
          <ToggleSwitch
            checked={settings.shareGlobalCustomizations}
            onChange={(checked) =>
              void onUpdateSettings({ shareGlobalCustomizations: checked })
            }
            label={settings.shareGlobalCustomizations ? s.enabled : s.disabled}
          />
        </div>

        <div className="card setting-row">
          <div className="setting-info">
            <div className="setting-title">{s.shareShellTitle}</div>
            <div className="setting-desc">
              {s.shareShellDescPrefix}
              <code>.zshrc</code>, <code>.gitconfig</code>, <code>.ssh</code>, <code>.local</code>
              {s.shareShellDescSuffix}
            </div>
          </div>
          <ToggleSwitch
            checked={settings.symlinkShellConfig}
            onChange={(checked) => void onUpdateSettings({ symlinkShellConfig: checked })}
            label={settings.symlinkShellConfig ? s.enabled : s.disabled}
          />
        </div>

        <div className="card setting-row">
          <div className="setting-info">
            <div className="setting-title" id="warmup-schedule-label">{warmup.schedule}</div>
            <div className="setting-desc" id="warmup-schedule-hint">{warmup.scheduleHint} {warmup.hint}</div>
          </div>
          <div className="warmup-window-options" role="group" aria-labelledby="warmup-schedule-label" aria-describedby="warmup-schedule-hint">
            {(['five-hour', 'weekly'] as const).map((window) => (
              <label key={window}>
                <input type="checkbox" checked={settings.warmupSchedule[window]} disabled={savingWarmupSchedule}
                  onChange={(event) => void updateWarmupWindow(window, event.currentTarget.checked)} />
                {window === 'weekly' ? warmup.weekly : warmup.fiveHour}
              </label>
            ))}
          </div>
        </div>

        <div className="card setting-row">
          <div className="setting-info">
            <div className="setting-title">{s.showTrayTitle}</div>
            <div className="setting-desc">{s.showTrayDesc}</div>
          </div>
          <ToggleSwitch
            checked={settings.showTrayAccount}
            onChange={(checked) => void onUpdateSettings({ showTrayAccount: checked })}
            label={settings.showTrayAccount ? s.enabled : s.disabled}
          />
        </div>

        <div className="card setting-row">
          <div className="setting-info">
            <div className="setting-title">{s.languageTitle}</div>
            <div className="setting-desc">{s.languageDesc}</div>
          </div>
          <select
            className="select"
            style={{ width: '240px' }}
            value={settings.language ?? 'auto'}
            onChange={(e) =>
              void onUpdateSettings({ language: e.target.value as LanguageSetting })
            }
          >
            <option value="auto">{s.languageAuto(detectedSystemLangLabel)}</option>
            <option value="zh-CN">{s.languageZh}</option>
            <option value="en">{s.languageEn}</option>
          </select>
        </div>

        <div className="card setting-row">
          <div className="setting-info">
            <div className="setting-title">{s.themeTitle}</div>
            <div className="setting-desc">{s.themeDesc}</div>
          </div>
          <select
            className="select"
            style={{ width: '160px' }}
            value={settings.theme}
            onChange={(e) =>
              void onUpdateSettings({ theme: e.target.value as AppSettings['theme'] })
            }
          >
            <option value="system">{s.themeSystem}</option>
            <option value="dark">{s.themeDark}</option>
            <option value="light">{s.themeLight}</option>
          </select>
        </div>

        <div className="card setting-row">
          <div className="setting-info">
            <div className="setting-title">{s.updateTitle}</div>
            <div className="setting-desc">
              {s.updateCurrentVersion}{' '}
              <span className="mono">v{updateState.currentVersion}</span>
              {updateState.message ? ` · ${updateState.message}` : s.updateIdleHint}
            </div>
          </div>
          <div className="action-group">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={
                updateState.phase === 'checking' ||
                updateState.phase === 'downloading' ||
                updateState.phase === 'verifying' ||
                updateState.phase === 'installing'
              }
              onClick={onCheckForUpdates}
            >
              <ArrowUpCircle size={13} />
              {s.updateCheckBtn}
            </button>
            {updateState.releaseUrl && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => onOpenExternalUrl(updateState.releaseUrl!)}
              >
                <ExternalLink size={13} />
                {s.viewReleasesBtn}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
