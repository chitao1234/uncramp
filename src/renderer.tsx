import './index.css';

import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';

import {
  DAY_KEYS,
  type AppSettings,
  type AppSettingsUpdate,
  type DailySchedule,
  type HistoryEvent,
  type RuntimeState,
  type SystemCapabilities,
} from './shared/types';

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

const modeLabel = (runtime: RuntimeState | null): string => {
  if (!runtime) {
    return 'Loading';
  }

  switch (runtime.mode) {
    case 'break':
      return runtime.currentBreakKind === 'long' ? 'Long break' : 'Short break';
    case 'paused':
      return 'Paused';
    case 'outside_hours':
      return 'Outside work hours';
    default:
      return 'Protected work session';
  }
};

const ScheduleEditor = ({
  schedule,
  onChange,
}: {
  schedule: AppSettings['workSchedule'];
  onChange: (day: keyof AppSettings['workSchedule'], patch: Partial<DailySchedule>) => void;
}) => (
  <div className="schedule-grid">
    {DAY_KEYS.map((day) => {
      const entry = schedule[day];
      return (
        <div className="schedule-row" key={day}>
          <div className="schedule-day">{day}</div>
          <label className="checkbox-label">
            <input
              checked={entry.enabled}
              onChange={(event) => onChange(day, { enabled: event.target.checked })}
              type="checkbox"
            />
            active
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
    <div className="onboarding">
      <section className="hero-panel">
        <span className="eyebrow">First run</span>
        <h1>Set the override PIN before the app starts enforcing breaks.</h1>
        <p>
          uncramp tracks active work time, forces short breaks, and schedules longer breaks every
          few cycles. The PIN is required for emergency unlocks and quitting during active hours.
        </p>
      </section>

      <section className="panel">
        <h2>Security setup</h2>
        <div className="field-grid">
          <label>
            <span>Override PIN</span>
            <input
              type="password"
              value={pin}
              onChange={(event) => setPin(event.target.value)}
              placeholder="At least 4 characters"
            />
          </label>
          <label>
            <span>Confirm PIN</span>
            <input
              type="password"
              value={confirmPin}
              onChange={(event) => setConfirmPin(event.target.value)}
              placeholder="Repeat the PIN"
            />
          </label>
        </div>
        <label className="checkbox-label">
          <input
            checked={autostartEnabled}
            onChange={(event) => setAutostartEnabled(event.target.checked)}
            type="checkbox"
          />
          Start in the tray at login
        </label>
        {error ? <p className="message error">{error}</p> : null}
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
          Enable protection
        </button>
      </section>
    </div>
  );
};

const DashboardScreen = () => {
  const [runtime, setRuntime] = useState<RuntimeState | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [draft, setDraft] = useState<AppSettings | null>(null);
  const [history, setHistory] = useState<HistoryEvent[]>([]);
  const [capabilities, setCapabilities] = useState<SystemCapabilities | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [quitPin, setQuitPin] = useState('');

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

  if (!runtime || !settings || !draft || !capabilities) {
    return <div className="loading-screen">Loading uncramp…</div>;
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
          setStatus('Protection enabled.');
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
      postponeMinutes: draft.postponeMinutes,
      dailyPostponeBudget: draft.dailyPostponeBudget,
      idleThresholdSeconds: draft.idleThresholdSeconds,
      autostartEnabled: draft.autostartEnabled,
      monitorCoverage: draft.monitorCoverage,
      workSchedule: draft.workSchedule,
    };
    const result = await window.uncramp.updateSettings(payload);
    if (!result.ok) {
      setStatus(result.error);
      return;
    }

    setSettings(result.value);
    setDraft(result.value);
    setStatus('Settings saved.');
  };

  const runTestAction = async (
    action: Promise<{ ok: boolean; error?: string }>,
    successMessage: string,
  ): Promise<void> => {
    const result = await action;
    if (!result.ok) {
      setStatus(result.error ?? 'Test action failed.');
      return;
    }

    const [nextRuntime, nextHistory] = await Promise.all([
      window.uncramp.getRuntimeSnapshot(),
      window.uncramp.getHistoryToday(),
    ]);
    setRuntime(nextRuntime);
    setHistory(nextHistory);
    setStatus(successMessage);
  };

  return (
    <div className="dashboard">
      <header className="hero-panel">
        <span className="eyebrow">uncramp</span>
        <h1>{modeLabel(runtime)}</h1>
        <p>
          {runtime.mode === 'break'
            ? `${runtime.currentBreakKind === 'long' ? 'Long' : 'Short'} break ends in ${formatDuration(runtime.remainingBreakSeconds)}.`
            : `Next ${runtime.nextBreakKind} break in ${formatDuration(runtime.untilNextBreakSeconds)}. Active work today: ${formatDuration(runtime.activeWorkSeconds)}.`}
        </p>
        <div className="hero-stats">
          <div>
            <span>Postpones left</span>
            <strong>{runtime.remainingPostponesToday}</strong>
          </div>
          <div>
            <span>Long break cadence</span>
            <strong>Every {settings.longBreakEvery} short breaks</strong>
          </div>
          <div>
            <span>Platform</span>
            <strong>{capabilities.platform}</strong>
          </div>
        </div>
      </header>

      <main className="dashboard-grid">
        <section className="panel">
          <div className="section-header">
            <h2>Controls</h2>
            <p>Temporary pause is available from the tray as well.</p>
          </div>
          <div className="button-row">
            <button className="primary-button" onClick={() => window.uncramp.pauseProtection(60)} type="button">
              Pause 1 hour
            </button>
            <button className="secondary-button" onClick={() => window.uncramp.resumeProtection()} type="button">
              Resume
            </button>
          </div>
          <p className="muted">
            Session type: {capabilities.sessionType ?? 'unknown'} · Autostart:{' '}
            {capabilities.autostartSupported ? 'supported' : 'not supported'}
          </p>
        </section>

        <section className="panel">
          <div className="section-header">
            <h2>Break schedule</h2>
            <p>These settings change the main-process timer immediately after save.</p>
          </div>
          <div className="field-grid">
            <label>
              <span>Work interval</span>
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
              <span>Short break</span>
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
              <span>Long break</span>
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
              <span>Idle threshold</span>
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
              <span>Blocker coverage</span>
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
          </div>
          <label className="checkbox-label">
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
            Start in tray at login
          </label>
          <button className="primary-button" onClick={() => void saveSettings()} type="button">
            Save settings
          </button>
        </section>

        <section className="panel">
          <div className="section-header">
            <h2>Work hours</h2>
            <p>Only active work inside these windows advances the timer.</p>
          </div>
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
        </section>

        <section className="panel">
          <div className="section-header">
            <h2>Quit protection</h2>
            <p>During active hours, the override PIN is required.</p>
          </div>
          <label>
            <span>Override PIN</span>
            <input
              type="password"
              value={quitPin}
              onChange={(event) => setQuitPin(event.target.value)}
              placeholder="Enter PIN to quit now"
            />
          </label>
          <button
            className="danger-button"
            disabled={runtime.blockerVisible}
            onClick={async () => {
              const result = await window.uncramp.requestQuit(quitPin);
              if (!result.ok) {
                setStatus(result.error);
              }
            }}
            type="button"
          >
            Quit app
          </button>
          {runtime.blockerVisible ? (
            <p className="muted">Quit is locked while a break blocker is active.</p>
          ) : null}
        </section>

        {capabilities.testModeEnabled ? (
          <section className="panel">
            <div className="section-header">
              <h2>Test mode</h2>
              <p>Use these controls to force blocker flows without waiting for the normal timer.</p>
            </div>
            <div className="button-row">
              <button
                className="primary-button"
                onClick={() =>
                  void runTestAction(
                    window.uncramp.forceBreak('short'),
                    'Forced a short break.',
                  )
                }
                type="button"
              >
                Force short break
              </button>
              <button
                className="secondary-button"
                onClick={() =>
                  void runTestAction(
                    window.uncramp.forceBreak('long'),
                    'Forced a long break.',
                  )
                }
                type="button"
              >
                Force long break
              </button>
              <button
                className="secondary-button"
                disabled={!runtime.blockerVisible}
                onClick={() =>
                  void runTestAction(
                    window.uncramp.endBreakNow(),
                    'Ended the current break.',
                  )
                }
                type="button"
              >
                End break now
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
                Reset postpones
              </button>
            </div>
          </section>
        ) : null}

        <section className="panel history-panel">
          <div className="section-header">
            <h2>Today&apos;s history</h2>
            <p>All break, postpone, and override actions are logged locally.</p>
          </div>
          <div className="history-list">
            {history.map((event) => (
              <article className="history-item" key={event.id}>
                <div>
                  <strong>{event.summary}</strong>
                  <span>{new Date(event.atIso).toLocaleTimeString()}</span>
                </div>
                <small>{event.type}</small>
              </article>
            ))}
            {history.length === 0 ? <p className="muted">No events logged yet today.</p> : null}
          </div>
        </section>
      </main>

      {status ? <div className="status-toast">{status}</div> : null}
    </div>
  );
};

const QuitPromptScreen = () => {
  const [runtime, setRuntime] = useState<RuntimeState | null>(null);
  const [pin, setPin] = useState('');
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    let active = true;

    void window.uncramp.getRuntimeSnapshot().then((snapshot) => {
      if (active) {
        setRuntime(snapshot);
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

  return (
    <div className="quit-screen">
      <div className="quit-card">
        <span className="eyebrow">Protected quit</span>
        <h1>Enter the override PIN to exit uncramp.</h1>
        <p className="muted">
          {runtime?.blockerVisible
            ? 'Quit is disabled while a break blocker is active.'
            : 'This prompt is shown because protected hours are active.'}
        </p>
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
        <button
          className="danger-button"
          disabled={runtime?.blockerVisible}
          onClick={async () => {
            const result = await window.uncramp.requestQuit(pin);
            if (!result.ok) {
              setStatus(result.error);
            }
          }}
          type="button"
        >
          Quit now
        </button>
        {status ? <p className="message error">{status}</p> : null}
      </div>
    </div>
  );
};

const OverlayScreen = ({ primary }: { primary: boolean }) => {
  const [runtime, setRuntime] = useState<RuntimeState | null>(null);
  const [capabilities, setCapabilities] = useState<SystemCapabilities | null>(null);
  const [pin, setPin] = useState('');
  const [reason, setReason] = useState('');
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    let active = true;

    void Promise.all([
      window.uncramp.getRuntimeSnapshot(),
      window.uncramp.getCapabilities(),
    ]).then(([snapshot, nextCapabilities]) => {
      if (active) {
        setRuntime(snapshot);
        setCapabilities(nextCapabilities);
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

  if (!runtime) {
    return <div className="overlay-screen">Loading break screen…</div>;
  }

  return (
    <div className="overlay-screen">
      <div className="overlay-card">
        <span className="eyebrow">Break required</span>
        <h1>{runtime.currentBreakKind === 'long' ? 'Take the long break.' : 'Step away for a moment.'}</h1>
        <p className="overlay-countdown">{formatDuration(runtime.remainingBreakSeconds)}</p>
        <p className="overlay-copy">
          The timer is locked to wall clock until this break completes. Active work resumes afterward.
        </p>

        {primary ? (
          <>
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
                Postpone {runtime.canPostpone ? '5 min' : 'unavailable'}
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
                  End break now
                </button>
              ) : null}
            </div>

            <div className="unlock-panel">
              <h2>Emergency unlock</h2>
              <label>
                <span>Override PIN</span>
                <input
                  type="password"
                  value={pin}
                  onChange={(event) => setPin(event.target.value)}
                  placeholder="Required"
                />
              </label>
              <label>
                <span>Reason</span>
                <textarea
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  placeholder="Brief reason for ending the break early"
                />
              </label>
              <button
                className="danger-button"
                onClick={async () => {
                  const result = await window.uncramp.emergencyUnlock(pin, reason);
                  if (!result.ok) {
                    setStatus(result.error);
                    return;
                  }

                  setStatus('Break ended early.');
                }}
                type="button"
              >
                End break early
              </button>
            </div>
          </>
        ) : (
          <p className="muted">Use the primary display to postpone or unlock early.</p>
        )}

        {status ? <p className="message error">{status}</p> : null}
      </div>
    </div>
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
