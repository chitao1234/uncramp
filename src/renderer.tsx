import './index.css';

import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';

import {
  DAY_KEYS,
  type AppSettings,
  type AppSettingsUpdate,
  type DailySchedule,
  type HistoryEvent,
  type RuntimeState,
  type SystemCapabilities,
  type ViolationMathChallenge,
} from './shared/types';

type StatusNotice = {
  message: string;
  tone: 'info' | 'error';
};

const parseRoute = (): {
  view: 'dashboard' | 'overlay' | 'quit';
  primary: boolean;
} => {
  const hash = window.location.hash.replace(/^#/, '');
  if (hash.startsWith('quit')) {
    return { view: 'quit', primary: true };
  }
  if (!hash.startsWith('overlay')) {
    return { view: 'dashboard', primary: true };
  }

  const [, query = ''] = hash.split('?');
  const params = new URLSearchParams(query);
  return {
    view: 'overlay',
    primary: params.get('primary') !== '0',
  };
};

const formatDuration = (seconds: number): string => {
  const safe = Math.max(0, seconds);
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const remainingSeconds = safe % 60;

  if (hours > 0) {
    return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  }

  return `${minutes}m ${String(remainingSeconds).padStart(2, '0')}s`;
};

const PAUSE_PRESETS_MINUTES = [15, 30, 60, 120] as const;

const pausePresetLabel = (minutes: number): string => {
  if (minutes < 60) {
    return `${minutes} Min`;
  }

  if (minutes === 60) {
    return '1 Hour';
  }

  return `${Math.floor(minutes / 60)} Hours`;
};

const violationModeLabel = (mode: AppSettings['violationMode']): string =>
  mode === 'math' ? 'Math challenge' : 'PIN';

const mathDifficultyLabel = (difficulty: AppSettings['mathChallengeDifficulty']): string => {
  if (difficulty === 'easy') {
    return 'Easy';
  }
  if (difficulty === 'hard') {
    return 'Hard';
  }
  if (difficulty === 'expert') {
    return 'Expert';
  }
  return 'Normal';
};

const modeLabel = (runtime: RuntimeState | null): string => {
  if (!runtime) {
    return 'Loading';
  }

  switch (runtime.mode) {
    case 'break':
      return runtime.currentBreakKind === 'long' ? 'Long Break Active' : 'Short Break Active';
    case 'paused':
      return 'Protection Paused';
    case 'outside_hours':
      return 'Outside Scheduled Hours';
    default:
      return 'Protected Work Session';
  }
};

const runtimeHeadline = (runtime: RuntimeState): string => {
  if (runtime.mode === 'break') {
    return `${
      runtime.currentBreakKind === 'long' ? 'Long' : 'Short'
    } break ends in ${formatDuration(runtime.remainingBreakSeconds)}.`;
  }

  if (runtime.mode === 'paused') {
    return runtime.pausedUntilIso
      ? `Protection resumes at ${new Date(runtime.pausedUntilIso).toLocaleTimeString()}.`
      : 'Protection is paused temporarily.';
  }

  if (runtime.mode === 'outside_hours') {
    return 'Break timers remain idle until the next scheduled work window starts.';
  }

  return `Next ${runtime.nextBreakKind} break in ${formatDuration(
    runtime.untilNextBreakSeconds,
  )}. Active work today: ${formatDuration(runtime.activeWorkSeconds)}.`;
};

const cx = (...parts: Array<string | false | null | undefined>): string =>
  parts.filter(Boolean).join(' ');

const MenuBar = () => (
  <nav className="menu-bar">
    <div className="menu-item">
      <span className="menu-label">File</span>
    </div>
    <div className="menu-item">
      <span className="menu-label">View</span>
    </div>
    <div className="menu-item">
      <span className="menu-label">Options</span>
    </div>
    <div className="menu-item">
      <span className="menu-label">Help</span>
    </div>
  </nav>
);

const TabControl = ({
  tabs,
  activeTab,
  onTabChange,
}: {
  tabs: Array<{ id: string; label: string }>;
  activeTab: string;
  onTabChange: (id: string) => void;
}) => (
  <div className="tab-strip">
    {tabs.map((tab) => (
      <button
        key={tab.id}
        className={cx('tab-button', activeTab === tab.id && 'tab-active')}
        onClick={() => onTabChange(tab.id)}
        type="button"
      >
        {tab.label}
      </button>
    ))}
  </div>
);

const SurfaceFrame = ({
  children,
  className,
  status,
  statusDetail,
  menuBar,
}: {
  children: ReactNode;
  className?: string;
  status?: StatusNotice | null;
  statusDetail?: string;
  menuBar?: ReactNode;
}) => (
  <div className={cx('console-surface', className)}>
    {menuBar}
    <div className="surface-body">{children}</div>
    <div className={cx('status-bar', status?.tone === 'error' && 'status-bar-error')}>
      <span>{status?.message ?? 'Ready.'}</span>
      <span>{statusDetail ?? 'uncramp workstation console'}</span>
    </div>
  </div>
);

const SectionFrame = ({
  title,
  description,
  children,
  className,
}: {
  title: string;
  description: string;
  children: ReactNode;
  className?: string;
}) => (
  <section className={cx('group-box', className)}>
    <div className="group-box-header">
      <h2>{title}</h2>
      <p>{description}</p>
    </div>
    <div className="group-box-body">{children}</div>
  </section>
);

const MetricCell = ({
  label,
  value,
  detail,
}: {
  label: string;
  value: string;
  detail: string;
}) => (
  <div className="metric-cell sunken-panel">
    <span className="metric-label">{label}</span>
    <strong className="metric-value">{value}</strong>
    <span className="metric-detail">{detail}</span>
  </div>
);

const ScheduleEditor = ({
  schedule,
  onChange,
}: {
  schedule: AppSettings['workSchedule'];
  onChange: (day: keyof AppSettings['workSchedule'], patch: Partial<DailySchedule>) => void;
}) => (
  <div className="schedule-table">
    <div className="schedule-table-header">
      <span>Day</span>
      <span>Active</span>
      <span>Start</span>
      <span>End</span>
    </div>
    {DAY_KEYS.map((day) => {
      const entry = schedule[day];
      return (
        <div className="schedule-table-row" key={day}>
          <span className="schedule-day">{day}</span>
          <label className="checkbox-line">
            <input
              checked={entry.enabled}
              onChange={(event) => onChange(day, { enabled: event.target.checked })}
              type="checkbox"
            />
            <span>{entry.enabled ? 'On' : 'Off'}</span>
          </label>
          <input
            type="time"
            value={entry.start}
            onChange={(event) => onChange(day, { start: event.target.value })}
          />
          <input
            type="time"
            value={entry.end}
            onChange={(event) => onChange(day, { end: event.target.value })}
          />
        </div>
      );
    })}
  </div>
);

const OnboardingScreen = ({
  onComplete,
}: {
  onComplete: (pin: string, autostartEnabled: boolean) => Promise<string | null>;
}) => {
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [autostartEnabled, setAutostartEnabled] = useState(true);
  const [error, setError] = useState<string | null>(null);

  return (
    <SurfaceFrame
      className="setup-surface"
      status={error ? { message: error, tone: 'error' } : null}
      statusDetail={autostartEnabled ? 'Autostart enabled' : 'Autostart disabled'}
    >
      <div className="setup-layout">
        <section className="screen-heading">
          <span className="panel-tag">Setup Utility</span>
          <h1>Initial Security Configuration</h1>
          <p>Configure protection before the controller begins enforcing breaks.</p>
        </section>
        <section className="intro-panel sunken-panel">
          <div className="intro-block">
            <span className="panel-tag">Console Summary</span>
            <h1>Configure break enforcement before protection starts.</h1>
            <p>
              This utility tracks active work time, forces scheduled short breaks, and escalates to
              long breaks after repeated cycles. Violating actions can require either an override
              PIN or a generated math challenge.
            </p>
          </div>
          <dl className="facts-list">
            <div>
              <dt>Enforcement</dt>
              <dd>Work timers only advance inside scheduled work hours.</dd>
            </div>
            <div>
              <dt>Override path</dt>
              <dd>Choose PIN or math challenge verification in console settings.</dd>
            </div>
            <div>
              <dt>Startup mode</dt>
              <dd>Tray launch can be enabled immediately after setup.</dd>
            </div>
          </dl>
        </section>

        <SectionFrame
          className="setup-form-frame"
          title="Security Initialization"
          description="Enter the override PIN and decide whether the app should start automatically."
        >
          <div className="field-grid">
            <label>
              <span>Override PIN</span>
              <input
                type="password"
                value={pin}
                onChange={(event) => setPin(event.target.value)}
                placeholder="Minimum length: 4"
              />
            </label>
            <label>
              <span>Confirm PIN</span>
              <input
                type="password"
                value={confirmPin}
                onChange={(event) => setConfirmPin(event.target.value)}
                placeholder="Repeat override PIN"
              />
            </label>
          </div>
          <label className="checkbox-line option-line">
            <input
              checked={autostartEnabled}
              onChange={(event) => setAutostartEnabled(event.target.checked)}
              type="checkbox"
            />
            <span>Start minimized in tray at login</span>
          </label>
          {error ? <p className="message-strip error">{error}</p> : null}
          <div className="button-row">
            <button
              className="primary-button"
              onClick={async () => {
                if (pin !== confirmPin) {
                  setError('PIN values must match.');
                  return;
                }
                if (pin.trim().length < 4) {
                  setError('PIN must be at least 4 characters.');
                  return;
                }

                setError(null);
                const nextError = await onComplete(pin, autostartEnabled);
                if (nextError) {
                  setError(nextError);
                }
              }}
              type="button"
            >
              Enable Protection
            </button>
          </div>
        </SectionFrame>
      </div>
    </SurfaceFrame>
  );
};

const DashboardScreen = () => {
  const [runtime, setRuntime] = useState<RuntimeState | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [draft, setDraft] = useState<AppSettings | null>(null);
  const [history, setHistory] = useState<HistoryEvent[]>([]);
  const [capabilities, setCapabilities] = useState<SystemCapabilities | null>(null);
  const [status, setStatus] = useState<StatusNotice | null>(null);
  const [quitPin, setQuitPin] = useState('');
  const [quitChallenge, setQuitChallenge] = useState<ViolationMathChallenge | null>(null);
  const [quitAnswer, setQuitAnswer] = useState('');
  const [currentPinInput, setCurrentPinInput] = useState('');
  const [nextPinInput, setNextPinInput] = useState('');
  const [confirmNextPinInput, setConfirmNextPinInput] = useState('');
  const [resetConfirmInput, setResetConfirmInput] = useState('');
  const [activeTab, setActiveTab] = useState('status');

  const tabs = [
    { id: 'status', label: 'Status & Operations' },
    { id: 'config', label: 'Configuration' },
    { id: 'security', label: 'Security' },
    { id: 'log', label: 'Event Log' },
  ];

  const refreshQuitChallenge = useCallback(async (): Promise<void> => {
    const result = await window.uncramp.getViolationChallenge();
    if (!result.ok) {
      setQuitChallenge(null);
      setStatus({ message: result.error, tone: 'error' });
      return;
    }

    setQuitChallenge(result.value);
    setQuitAnswer('');
  }, []);

  useEffect(() => {
    let active = true;

    const load = async (): Promise<void> => {
      const [nextSettings, nextRuntime, nextHistory, nextCapabilities] = await Promise.all([
        window.uncramp.getSettings(),
        window.uncramp.getRuntimeSnapshot(),
        window.uncramp.getHistoryToday(),
        window.uncramp.getCapabilities(),
      ]);

      if (!active) {
        return;
      }

      setSettings(nextSettings);
      setDraft(nextSettings);
      setRuntime(nextRuntime);
      setHistory(nextHistory);
      setCapabilities(nextCapabilities);
    };

    void load();
    const unsubscribe = window.uncramp.subscribeRuntime((nextRuntime) => {
      setRuntime(nextRuntime);
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (settings?.violationMode !== 'math') {
      setQuitChallenge(null);
      setQuitAnswer('');
      return;
    }

    void refreshQuitChallenge();
  }, [refreshQuitChallenge, settings?.violationMode]);

  if (!runtime || !settings || !draft || !capabilities) {
    return <div className="loading-screen">Loading uncramp console...</div>;
  }

  if (!runtime.onboardingComplete) {
    return (
      <OnboardingScreen
        onComplete={async (pin, autostartEnabled) => {
          const result = await window.uncramp.completeOnboarding({ pin, autostartEnabled });
          if (!result.ok) {
            return result.error;
          }

          const refreshedRuntime = await window.uncramp.getRuntimeSnapshot();
          setSettings(result.value);
          setDraft(result.value);
          setRuntime(refreshedRuntime);
          setStatus({ message: 'Protection enabled.', tone: 'info' });
          return null;
        }}
      />
    );
  }

  const saveSettings = async (): Promise<void> => {
    const payload: AppSettingsUpdate = {
      workIntervalMinutes: draft.workIntervalMinutes,
      shortBreakMinutes: draft.shortBreakMinutes,
      longBreakMinutes: draft.longBreakMinutes,
      longBreakEvery: draft.longBreakEvery,
      upcomingBreakReminderMinutes: draft.upcomingBreakReminderMinutes,
      postponeMinutes: draft.postponeMinutes,
      dailyPostponeBudget: draft.dailyPostponeBudget,
      idleThresholdSeconds: draft.idleThresholdSeconds,
      autostartEnabled: draft.autostartEnabled,
      monitorCoverage: draft.monitorCoverage,
      violationMode: draft.violationMode,
      mathChallengeDifficulty: draft.mathChallengeDifficulty,
      workSchedule: draft.workSchedule,
    };

    const result = await window.uncramp.updateSettings(payload);
    if (!result.ok) {
      setStatus({ message: result.error, tone: 'error' });
      return;
    }

    setSettings(result.value);
    setDraft(result.value);
    setStatus({ message: 'Settings saved.', tone: 'info' });
  };

  const changePin = async (): Promise<void> => {
    if (!settings.hasOverridePin) {
      setStatus({ message: 'No override PIN is configured.', tone: 'error' });
      return;
    }

    if (nextPinInput !== confirmNextPinInput) {
      setStatus({ message: 'New PIN values must match.', tone: 'error' });
      return;
    }

    if (nextPinInput.trim().length < 4) {
      setStatus({ message: 'PIN must be at least 4 characters.', tone: 'error' });
      return;
    }

    const result = await window.uncramp.changePin(currentPinInput, nextPinInput);
    if (!result.ok) {
      setStatus({ message: result.error, tone: 'error' });
      return;
    }

    const nextHistory = await window.uncramp.getHistoryToday();
    setSettings(result.value);
    setDraft(result.value);
    setHistory(nextHistory);
    setCurrentPinInput('');
    setNextPinInput('');
    setConfirmNextPinInput('');
    setStatus({ message: 'Override PIN changed.', tone: 'info' });
  };

  const resetPin = async (): Promise<void> => {
    if (!settings.hasOverridePin) {
      setStatus({ message: 'No override PIN is configured.', tone: 'error' });
      return;
    }

    if (resetConfirmInput.trim().toUpperCase() !== 'FORGOT') {
      setStatus({ message: 'Type FORGOT to confirm forgot-PIN reset.', tone: 'error' });
      return;
    }

    const result = await window.uncramp.resetPin();
    if (!result.ok) {
      setStatus({ message: result.error, tone: 'error' });
      return;
    }

    const [nextRuntime, nextHistory] = await Promise.all([
      window.uncramp.getRuntimeSnapshot(),
      window.uncramp.getHistoryToday(),
    ]);
    setSettings(result.value);
    setDraft(result.value);
    setRuntime(nextRuntime);
    setHistory(nextHistory);
    setResetConfirmInput('');
    setStatus({ message: 'Override PIN reset from forgot-PIN flow. Setup requires a new PIN.', tone: 'info' });
  };

  const runTestAction = async (
    action: Promise<{ ok: boolean; error?: string }>,
    successMessage: string,
  ): Promise<void> => {
    const result = await action;
    if (!result.ok) {
      setStatus({ message: result.error ?? 'Test action failed.', tone: 'error' });
      return;
    }

    const [nextRuntime, nextHistory] = await Promise.all([
      window.uncramp.getRuntimeSnapshot(),
      window.uncramp.getHistoryToday(),
    ]);
    setRuntime(nextRuntime);
    setHistory(nextHistory);
    setStatus({ message: successMessage, tone: 'info' });
  };

  const startPause = async (minutes: number): Promise<void> => {
    const result = await window.uncramp.pauseProtection(minutes);
    if (!result.ok) {
      setStatus({ message: result.error, tone: 'error' });
      return;
    }

    setStatus({ message: `Protection paused for ${pausePresetLabel(minutes)}.`, tone: 'info' });
  };

  const statusDetail = `System ${new Date(runtime.currentTimeIso).toLocaleTimeString()} | ${
    capabilities.platform
  }`;

  return (
    <SurfaceFrame
      className="dashboard-surface"
      status={status}
      statusDetail={statusDetail}
      menuBar={<MenuBar />}
    >
      <section className="screen-heading">
        <span className="panel-tag">Control Console</span>
        <h1>uncramp Session Manager</h1>
        <p>Dense workstation controls for break scheduling, enforcement, and audit history.</p>
      </section>

      <div className="notebook-container">
        <TabControl tabs={tabs} activeTab={activeTab} onTabChange={setActiveTab} />

        <main className="tab-content">
        {activeTab === 'status' && (
          <div className="workspace-grid">
            <header className="console-header" style={{ gridColumn: '1 / -1' }}>
              <div className="summary-panel sunken-panel">
                <span className="panel-tag">Runtime State</span>
                <h1>{modeLabel(runtime)}</h1>
                <p>{runtimeHeadline(runtime)}</p>
              </div>
              <div className="summary-side">
                <div className="sunken-panel live-readout">
                  <span className="panel-tag">Current Time</span>
                  <strong>{new Date(runtime.currentTimeIso).toLocaleTimeString()}</strong>
                  <span>{runtime.workHoursActiveNow ? 'Inside work hours' : 'Outside work hours'}</span>
                </div>
                <div className="sunken-panel live-readout">
                  <span className="panel-tag">Session Flags</span>
                  <strong>{capabilities.sessionType ?? 'Unknown session'}</strong>
                  <span>
                    Autostart {capabilities.autostartSupported ? 'supported' : 'unsupported'} | Blocker{' '}
                    {capabilities.allMonitorBlockersSupported ? 'all monitors' : 'primary only'}
                  </span>
                </div>
              </div>
            </header>

            <section className="metric-grid" style={{ gridColumn: '1 / -1' }}>
              <MetricCell
                label="Next Enforcement"
                value={
                  runtime.mode === 'break'
                    ? formatDuration(runtime.remainingBreakSeconds)
                    : formatDuration(runtime.untilNextBreakSeconds)
                }
                detail={
                  runtime.mode === 'break'
                    ? `${runtime.currentBreakKind ?? 'short'} break remaining`
                    : `${runtime.nextBreakKind} break countdown`
                }
              />
              <MetricCell
                label="Active Work Today"
                value={formatDuration(runtime.activeWorkSeconds)}
                detail="Tracked inside scheduled windows"
              />
              <MetricCell
                label="Postpones Remaining"
                value={String(runtime.remainingPostponesToday)}
                detail={`Budget ${settings.dailyPostponeBudget} per day`}
              />
              <MetricCell
                label="Long Break Cadence"
                value={`Every ${settings.longBreakEvery}`}
                detail={`${runtime.shortBreaksSinceLongBreak} short breaks since last long break`}
              />
            </section>

            <SectionFrame
              title="Operations"
              description="Use these controls for temporary pauses and runtime inspection."
            >
              <div className="button-row">
                {PAUSE_PRESETS_MINUTES.map((minutes) => (
                  <button
                    className="primary-button"
                    key={minutes}
                    onClick={() => void startPause(minutes)}
                    type="button"
                  >
                    Pause {pausePresetLabel(minutes)}
                  </button>
                ))}
                <button
                  className="secondary-button"
                  onClick={() => void window.uncramp.resumeProtection()}
                  type="button"
                >
                  Resume Protection
                </button>
              </div>
              <dl className="facts-grid">
                <div>
                  <dt>Mode</dt>
                  <dd>{runtime.mode}</dd>
                </div>
                <div>
                  <dt>Work hours</dt>
                  <dd>{runtime.workHoursActiveNow ? 'Active' : 'Inactive'}</dd>
                </div>
                <div>
                  <dt>Blocker coverage</dt>
                  <dd>{draft.monitorCoverage}</dd>
                </div>
                <div>
                  <dt>Packaged</dt>
                  <dd>{capabilities.packaged ? 'Yes' : 'No'}</dd>
                </div>
                <div>
                  <dt>Violation Check</dt>
                  <dd>{violationModeLabel(draft.violationMode)}</dd>
                </div>
                <div>
                  <dt>Math Level</dt>
                  <dd>{mathDifficultyLabel(draft.mathChallengeDifficulty)}</dd>
                </div>
              </dl>
            </SectionFrame>

            {capabilities.testModeEnabled ? (
              <SectionFrame
                title="Test Mode"
                description="Force blocker flows without waiting for the normal work timer."
              >
                <div className="button-row">
                  <button
                    className="primary-button"
                    onClick={() =>
                      void runTestAction(window.uncramp.forceBreak('short'), 'Forced a short break.')
                    }
                    type="button"
                  >
                    Force Short Break
                  </button>
                  <button
                    className="secondary-button"
                    onClick={() =>
                      void runTestAction(window.uncramp.forceBreak('long'), 'Forced a long break.')
                    }
                    type="button"
                  >
                    Force Long Break
                  </button>
                  <button
                    className="secondary-button"
                    disabled={!runtime.blockerVisible}
                    onClick={() =>
                      void runTestAction(window.uncramp.endBreakNow(), 'Ended the current break.')
                    }
                    type="button"
                  >
                    End Break Now
                  </button>
                  <button
                    className="secondary-button"
                    onClick={() =>
                      void runTestAction(
                        window.uncramp.resetPostponeBudget(),
                        'Reset postpone budget.',
                      )
                    }
                    type="button"
                  >
                    Reset Postpones
                  </button>
                </div>
              </SectionFrame>
            ) : null}
          </div>
        )}

        {activeTab === 'config' && (
          <div className="workspace-grid">
            <SectionFrame
              title="Break Timing"
              description="These settings update the main-process controller immediately after save."
            >
              <div className="field-grid dense-grid">
                <label>
                  <span>Work interval (min)</span>
                  <input
                    type="number"
                    min={5}
                    value={draft.workIntervalMinutes}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        workIntervalMinutes: Number(event.target.value),
                      })
                    }
                  />
                </label>
                <label>
                  <span>Short break (min)</span>
                  <input
                    type="number"
                    min={1}
                    value={draft.shortBreakMinutes}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        shortBreakMinutes: Number(event.target.value),
                      })
                    }
                  />
                </label>
                <label>
                  <span>Long break (min)</span>
                  <input
                    type="number"
                    min={5}
                    value={draft.longBreakMinutes}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        longBreakMinutes: Number(event.target.value),
                      })
                    }
                  />
                </label>
                <label>
                  <span>Long break every</span>
                  <input
                    type="number"
                    min={2}
                    value={draft.longBreakEvery}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        longBreakEvery: Number(event.target.value),
                      })
                    }
                  />
                </label>
                <label>
                  <span>Reminder lead (min, 0=off)</span>
                  <input
                    type="number"
                    min={0}
                    max={60}
                    value={draft.upcomingBreakReminderMinutes}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        upcomingBreakReminderMinutes: Number(event.target.value),
                      })
                    }
                  />
                </label>
                <label>
                  <span>Postpone minutes</span>
                  <input
                    type="number"
                    min={1}
                    value={draft.postponeMinutes}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        postponeMinutes: Number(event.target.value),
                      })
                    }
                  />
                </label>
                <label>
                  <span>Daily postpone budget</span>
                  <input
                    type="number"
                    min={0}
                    value={draft.dailyPostponeBudget}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        dailyPostponeBudget: Number(event.target.value),
                      })
                    }
                  />
                </label>
                <label>
                  <span>Idle threshold (sec)</span>
                  <input
                    type="number"
                    min={15}
                    value={draft.idleThresholdSeconds}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        idleThresholdSeconds: Number(event.target.value),
                      })
                    }
                  />
                </label>
                <label>
                  <span>Monitor coverage</span>
                  <select
                    value={draft.monitorCoverage}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        monitorCoverage: event.target.value as AppSettings['monitorCoverage'],
                      })
                    }
                  >
                    <option value="all">All monitors</option>
                    <option value="primary">Primary monitor only</option>
                  </select>
                </label>
                <label>
                  <span>Violation check</span>
                  <select
                    value={draft.violationMode}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        violationMode: event.target.value as AppSettings['violationMode'],
                      })
                    }
                  >
                    <option value="pin">PIN</option>
                    <option value="math">Math challenge</option>
                  </select>
                </label>
                <label>
                  <span>Math level</span>
                  <select
                    value={draft.mathChallengeDifficulty}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        mathChallengeDifficulty:
                          event.target.value as AppSettings['mathChallengeDifficulty'],
                      })
                    }
                  >
                    <option value="easy">Easy (single-step)</option>
                    <option value="normal">Normal (mixed operators)</option>
                    <option value="hard">Hard (multi-step)</option>
                    <option value="expert">Expert (nested expressions)</option>
                  </select>
                </label>
              </div>
              <div className="subsection-row">
                <label className="checkbox-line option-line">
                  <input
                    checked={draft.autostartEnabled}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        autostartEnabled: event.target.checked,
                      })
                    }
                    type="checkbox"
                  />
                  <span>Start in tray at login</span>
                </label>
                <button className="primary-button" onClick={() => void saveSettings()} type="button">
                  Save Settings
                </button>
              </div>
            </SectionFrame>

            <SectionFrame
              title="Work Hours Table"
              description="Only active work inside these daily windows advances the timer."
            >
              <ScheduleEditor
                schedule={draft.workSchedule}
                onChange={(day, patch) => {
                  setDraft({
                    ...draft,
                    workSchedule: {
                      ...draft.workSchedule,
                      [day]: {
                        ...draft.workSchedule[day],
                        ...patch,
                      },
                    },
                  });
                }}
              />
            </SectionFrame>
          </div>
        )}

        {activeTab === 'security' && (
          <div className="workspace-grid">
            <SectionFrame
              title="Protected Quit"
              description={
                draft.violationMode === 'math'
                  ? 'During active hours, solve a generated math challenge before the app can exit.'
                  : 'During active hours, the override PIN is required before the app can exit.'
              }
            >
              {draft.violationMode === 'math' ? (
                <>
                  <div className="sunken-panel live-readout">
                    <span className="panel-tag">Math Challenge</span>
                    <strong>{quitChallenge?.prompt ?? 'Challenge unavailable'}</strong>
                    <span>
                      {quitChallenge
                        ? `Expires ${new Date(quitChallenge.expiresAtIso).toLocaleTimeString()}`
                        : 'Request a new challenge to continue.'}
                    </span>
                    <span>Level: {mathDifficultyLabel(draft.mathChallengeDifficulty)}</span>
                  </div>
                  <label>
                    <span>Math answer</span>
                    <input
                      type="text"
                      value={quitAnswer}
                      onChange={(event) => setQuitAnswer(event.target.value)}
                      placeholder="Enter the result"
                    />
                  </label>
                  <div className="button-row">
                    <button
                      className="secondary-button"
                      onClick={() => void refreshQuitChallenge()}
                      type="button"
                    >
                      New Challenge
                    </button>
                  </div>
                </>
              ) : (
                <label>
                  <span>Override PIN</span>
                  <input
                    type="password"
                    value={quitPin}
                    onChange={(event) => setQuitPin(event.target.value)}
                    placeholder="Enter PIN to quit now"
                  />
                </label>
              )}
              <div className="button-row">
                <button
                  className="danger-button"
                  disabled={runtime.blockerVisible}
                  onClick={async () => {
                    const result =
                      draft.violationMode === 'math'
                        ? await window.uncramp.requestQuit(
                          quitChallenge
                            ? {
                              challengeId: quitChallenge.id,
                              answer: quitAnswer,
                            }
                            : undefined,
                        )
                        : await window.uncramp.requestQuit(quitPin);
                    if (!result.ok) {
                      setStatus({ message: result.error, tone: 'error' });
                      if (draft.violationMode === 'math') {
                        void refreshQuitChallenge();
                      }
                    }
                  }}
                  type="button"
                >
                  Quit App
                </button>
              </div>
              <p className="section-note">
                {runtime.blockerVisible
                  ? 'Quit is locked while a break blocker is active.'
                  : 'Quit prompt is protected because the current schedule is active.'}
              </p>
            </SectionFrame>

            <SectionFrame
              title="PIN Management"
              description="Change the current override PIN or run forgot-PIN reset and return to setup."
            >
              <div className="sunken-panel live-readout">
                <span className="panel-tag">PIN Status</span>
                <strong>{settings.hasOverridePin ? 'Configured' : 'Not configured'}</strong>
                <span>
                  {settings.hasOverridePin
                    ? draft.violationMode === 'math'
                      ? 'Stored for fallback. Violating actions currently use math challenges.'
                      : 'Required for emergency unlock and protected quit.'
                    : 'Complete setup to configure a new override PIN.'}
                </span>
              </div>
              <div className="field-grid dense-grid">
                <label>
                  <span>Current PIN</span>
                  <input
                    type="password"
                    value={currentPinInput}
                    onChange={(event) => setCurrentPinInput(event.target.value)}
                    placeholder="Required to change"
                  />
                </label>
                <label>
                  <span>New PIN</span>
                  <input
                    type="password"
                    value={nextPinInput}
                    onChange={(event) => setNextPinInput(event.target.value)}
                    placeholder="Minimum length: 4"
                  />
                </label>
                <label>
                  <span>Confirm New PIN</span>
                  <input
                    type="password"
                    value={confirmNextPinInput}
                    onChange={(event) => setConfirmNextPinInput(event.target.value)}
                    placeholder="Repeat new PIN"
                  />
                </label>
              </div>
              <div className="button-row">
                <button
                  className="primary-button"
                  disabled={!settings.hasOverridePin}
                  onClick={() => void changePin()}
                  type="button"
                >
                  Change PIN
                </button>
              </div>
              <div className="field-grid dense-grid">
                <label>
                  <span>Confirmation</span>
                  <input
                    type="text"
                    value={resetConfirmInput}
                    onChange={(event) => setResetConfirmInput(event.target.value)}
                    placeholder="Type FORGOT"
                  />
                </label>
              </div>
              <div className="button-row">
                <button
                  className="danger-button"
                  disabled={!settings.hasOverridePin}
                  onClick={() => void resetPin()}
                  type="button"
                >
                  Reset PIN
                </button>
              </div>
              <p className="section-note">
                Forgot-PIN reset clears the stored PIN and returns the app to onboarding so a new PIN can be set.
              </p>
            </SectionFrame>
          </div>
        )}

        {activeTab === 'log' && (
          <div className="workspace-grid">
            <SectionFrame
              className="history-frame"
              title="Event Log"
              description="All break, postpone, unlock, and configuration actions are logged locally."
            >
              <div className="history-table">
                <div className="history-table-header">
                  <span>Time</span>
                  <span>Summary</span>
                  <span>Type</span>
                </div>
                {history.map((event) => (
                  <article className="history-table-row" key={event.id}>
                    <span>{new Date(event.atIso).toLocaleTimeString()}</span>
                    <strong>{event.summary}</strong>
                    <span>{event.type}</span>
                  </article>
                ))}
                {history.length === 0 ? <p className="section-note">No events logged yet today.</p> : null}
              </div>
            </SectionFrame>
          </div>
        )}
      </main>
    </div>
    </SurfaceFrame>
  );
};

const QuitPromptScreen = () => {
  const [runtime, setRuntime] = useState<RuntimeState | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [pin, setPin] = useState('');
  const [challenge, setChallenge] = useState<ViolationMathChallenge | null>(null);
  const [challengeAnswer, setChallengeAnswer] = useState('');
  const [status, setStatus] = useState<string | null>(null);

  const refreshChallenge = useCallback(async (): Promise<void> => {
    const result = await window.uncramp.getViolationChallenge();
    if (!result.ok) {
      setChallenge(null);
      setStatus(result.error);
      return;
    }

    setChallenge(result.value);
    setChallengeAnswer('');
  }, []);

  useEffect(() => {
    let active = true;

    void Promise.all([
      window.uncramp.getRuntimeSnapshot(),
      window.uncramp.getSettings(),
    ]).then(async ([snapshot, nextSettings]) => {
      if (!active) {
        return;
      }

      setRuntime(snapshot);
      setSettings(nextSettings);
      if (nextSettings.violationMode !== 'math') {
        return;
      }

      const challengeResult = await window.uncramp.getViolationChallenge();
      if (active) {
        if (challengeResult.ok) {
          setChallenge(challengeResult.value);
          setChallengeAnswer('');
        } else {
          setStatus(challengeResult.error);
        }
      }
    });

    const unsubscribe = window.uncramp.subscribeRuntime((snapshot) => {
      setRuntime(snapshot);
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (settings?.violationMode !== 'math') {
      setChallenge(null);
      setChallengeAnswer('');
      return;
    }

    void refreshChallenge();
  }, [refreshChallenge, settings?.violationMode]);

  if (!runtime || !settings) {
    return <div className="loading-screen">Loading quit prompt...</div>;
  }

  const requiresMath = settings.violationMode === 'math';

  return (
    <SurfaceFrame
      className="dialog-surface"
      status={status ? { message: status, tone: 'error' } : null}
      statusDetail={runtime.blockerVisible ? 'Exit locked' : `${violationModeLabel(settings.violationMode)} required`}
    >
      <div className="dialog-layout">
        <section className="screen-heading compact-heading">
          <span className="panel-tag">Protected Quit</span>
          <h1>Session Exit Verification</h1>
          <p>
            Quit actions during scheduled work require{' '}
            {requiresMath ? 'a math challenge result' : 'the override PIN'}.
          </p>
        </section>
        <section className="sunken-panel dialog-banner">
          <span className="panel-tag">Exit Notice</span>
          <h1>
            {requiresMath
              ? 'Solve the challenge to exit uncramp.'
              : 'Enter the override PIN to exit uncramp.'}
          </h1>
          <p>
            {runtime.blockerVisible
              ? 'Quit is disabled while a break blocker is active.'
              : requiresMath
                ? 'Protected work hours are currently active, so math verification is required.'
                : 'Protected work hours are currently active, so the PIN is required.'}
          </p>
        </section>
        <SectionFrame
          title="Verification"
          description={
            requiresMath
              ? 'Solve the current challenge and submit the result.'
              : 'Provide the override PIN to request an immediate exit.'
          }
        >
          {requiresMath ? (
            <>
              <div className="sunken-panel live-readout">
                <span className="panel-tag">Math Challenge</span>
                <strong>{challenge?.prompt ?? 'Challenge unavailable'}</strong>
                <span>
                  {challenge
                    ? `Expires ${new Date(challenge.expiresAtIso).toLocaleTimeString()}`
                    : 'Request a challenge to continue.'}
                </span>
                <span>Level: {mathDifficultyLabel(settings.mathChallengeDifficulty)}</span>
              </div>
              <label>
                <span>Answer</span>
                <input
                  autoFocus
                  type="text"
                  value={challengeAnswer}
                  onChange={(event) => setChallengeAnswer(event.target.value)}
                  placeholder="Result"
                />
              </label>
              <div className="button-row">
                <button
                  className="secondary-button"
                  onClick={() => void refreshChallenge()}
                  type="button"
                >
                  New Challenge
                </button>
              </div>
            </>
          ) : (
            <label>
              <span>Override PIN</span>
              <input
                autoFocus
                type="password"
                value={pin}
                onChange={(event) => setPin(event.target.value)}
                placeholder="Required"
              />
            </label>
          )}
          <div className="button-row">
            <button
              className="danger-button"
              disabled={runtime.blockerVisible}
              onClick={async () => {
                const result =
                  settings.violationMode === 'math'
                    ? await window.uncramp.requestQuit(
                      challenge
                        ? {
                          challengeId: challenge.id,
                          answer: challengeAnswer,
                        }
                        : undefined,
                    )
                    : await window.uncramp.requestQuit(pin);
                if (!result.ok) {
                  setStatus(result.error);
                  if (settings.violationMode === 'math') {
                    void refreshChallenge();
                  }
                }
              }}
              type="button"
            >
              Quit Now
            </button>
          </div>
          {status ? <p className="message-strip error">{status}</p> : null}
        </SectionFrame>
      </div>
    </SurfaceFrame>
  );
};

const OverlayScreen = ({ primary }: { primary: boolean }) => {
  const [runtime, setRuntime] = useState<RuntimeState | null>(null);
  const [capabilities, setCapabilities] = useState<SystemCapabilities | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [pin, setPin] = useState('');
  const [challenge, setChallenge] = useState<ViolationMathChallenge | null>(null);
  const [challengeAnswer, setChallengeAnswer] = useState('');
  const [reason, setReason] = useState('');
  const [status, setStatus] = useState<string | null>(null);

  const refreshChallenge = useCallback(async (): Promise<void> => {
    const result = await window.uncramp.getViolationChallenge();
    if (!result.ok) {
      setChallenge(null);
      setStatus(result.error);
      return;
    }

    setChallenge(result.value);
    setChallengeAnswer('');
  }, []);

  useEffect(() => {
    let active = true;

    void Promise.all([
      window.uncramp.getRuntimeSnapshot(),
      window.uncramp.getCapabilities(),
      window.uncramp.getSettings(),
    ]).then(async ([snapshot, nextCapabilities, nextSettings]) => {
      if (!active) {
        return;
      }

      setRuntime(snapshot);
      setCapabilities(nextCapabilities);
      setSettings(nextSettings);
      if (!primary || nextSettings.violationMode !== 'math') {
        return;
      }

      const challengeResult = await window.uncramp.getViolationChallenge();
      if (active) {
        if (challengeResult.ok) {
          setChallenge(challengeResult.value);
          setChallengeAnswer('');
        } else {
          setStatus(challengeResult.error);
        }
      }
    });

    const unsubscribe = window.uncramp.subscribeRuntime((snapshot) => {
      setRuntime(snapshot);
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!primary || settings?.violationMode !== 'math') {
      setChallenge(null);
      setChallengeAnswer('');
      return;
    }

    void refreshChallenge();
  }, [primary, refreshChallenge, settings?.violationMode]);

  if (!runtime || !capabilities || !settings) {
    return <div className="loading-screen">Loading break console...</div>;
  }

  return (
    <SurfaceFrame
      className="overlay-surface"
      status={status ? { message: status, tone: 'error' } : null}
      statusDetail={primary ? 'Operator controls available' : 'Read-only mirror'}
    >
      <div className="overlay-layout">
        <section className="screen-heading compact-heading">
          <span className="panel-tag">Break Console</span>
          <h1>{primary ? 'Primary Display Control' : 'Secondary Display Mirror'}</h1>
          <p>Break enforcement remains active until the current timer completes.</p>
        </section>
        <section
          className={cx('break-banner', runtime.currentBreakKind === 'long' && 'break-banner-long')}
        >
          <span className="panel-tag">Break Required</span>
          <h1>
            {runtime.currentBreakKind === 'long'
              ? 'Take the long break.'
              : 'Step away for a moment.'}
          </h1>
          <p>The timer is locked to wall clock until the current break completes.</p>
        </section>

        <section className="sunken-panel countdown-panel">
          <span className="panel-tag">Remaining Time</span>
          <p className="overlay-countdown">{formatDuration(runtime.remainingBreakSeconds)}</p>
          <span>
            {runtime.canPostpone
              ? 'One postpone request may still be available.'
              : 'Postpone request unavailable for this break.'}
          </span>
        </section>

        {primary ? (
          <div className="overlay-columns">
            <SectionFrame
              title="Operator Actions"
              description="Use postpones sparingly. These actions affect the active break immediately."
            >
              <div className="button-row">
                <button
                  className="primary-button"
                  disabled={!runtime.canPostpone}
                  onClick={async () => {
                    const result = await window.uncramp.postponeBreak();
                    if (!result.ok) {
                      setStatus(result.error);
                    }
                  }}
                  type="button"
                >
                  Postpone {runtime.canPostpone ? '5 Min' : 'Unavailable'}
                </button>
                {capabilities?.testModeEnabled ? (
                  <button
                    className="secondary-button"
                    onClick={async () => {
                      const result = await window.uncramp.endBreakNow();
                      if (!result.ok) {
                        setStatus(result.error);
                        return;
                      }

                      setStatus('Ended the current break.');
                    }}
                    type="button"
                  >
                    End Break Now
                  </button>
                ) : null}
              </div>
            </SectionFrame>

            <SectionFrame
              title="Emergency Unlock"
              description={
                settings.violationMode === 'math'
                  ? 'Solve a generated math challenge and add a short reason before ending the break early.'
                  : 'PIN verification and a short reason are required before ending the break early.'
              }
            >
              {settings.violationMode === 'math' ? (
                <>
                  <div className="sunken-panel live-readout">
                    <span className="panel-tag">Math Challenge</span>
                    <strong>{challenge?.prompt ?? 'Challenge unavailable'}</strong>
                    <span>
                      {challenge
                        ? `Expires ${new Date(challenge.expiresAtIso).toLocaleTimeString()}`
                        : 'Request a challenge to continue.'}
                    </span>
                    <span>Level: {mathDifficultyLabel(settings.mathChallengeDifficulty)}</span>
                  </div>
                  <label>
                    <span>Answer</span>
                    <input
                      type="text"
                      value={challengeAnswer}
                      onChange={(event) => setChallengeAnswer(event.target.value)}
                      placeholder="Result"
                    />
                  </label>
                  <div className="button-row">
                    <button
                      className="secondary-button"
                      onClick={() => void refreshChallenge()}
                      type="button"
                    >
                      New Challenge
                    </button>
                  </div>
                </>
              ) : (
                <label>
                  <span>Override PIN</span>
                  <input
                    type="password"
                    value={pin}
                    onChange={(event) => setPin(event.target.value)}
                    placeholder="Required"
                  />
                </label>
              )}
              <label>
                <span>Reason</span>
                <textarea
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  placeholder="Brief reason for ending the break early"
                />
              </label>
              <div className="button-row">
                <button
                  className="danger-button"
                  onClick={async () => {
                    const result =
                      settings.violationMode === 'math'
                        ? await window.uncramp.emergencyUnlock(
                          challenge
                            ? {
                              challengeId: challenge.id,
                              answer: challengeAnswer,
                            }
                            : '',
                          reason,
                        )
                        : await window.uncramp.emergencyUnlock(pin, reason);
                    if (!result.ok) {
                      setStatus(result.error);
                      if (settings.violationMode === 'math') {
                        void refreshChallenge();
                      }
                      return;
                    }

                    setStatus('Break ended early.');
                  }}
                  type="button"
                >
                  End Break Early
                </button>
              </div>
            </SectionFrame>
          </div>
        ) : (
          <SectionFrame
            title="Secondary Display"
            description="This screen mirrors the break state. Use the primary display for postpones or unlocks."
          >
            <p className="section-note">Operator controls are intentionally limited on this monitor.</p>
          </SectionFrame>
        )}
      </div>
    </SurfaceFrame>
  );
};

const App = () => {
  const route = parseRoute();
  if (route.view === 'overlay') {
    return <OverlayScreen primary={route.primary} />;
  }

  if (route.view === 'quit') {
    return <QuitPromptScreen />;
  }

  return <DashboardScreen />;
};

const rootElement = document.getElementById('app');
if (!rootElement) {
  throw new Error('App root not found');
}

createRoot(rootElement).render(<App />);
