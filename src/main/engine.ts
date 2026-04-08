import {
  type BreakKind,
  type HistoryEvent,
  type PersistedState,
  type RuntimeState,
  type StoredSettings,
} from '../shared/types';
import { normalizePersistedState } from '../shared/defaults';
import { getLocalDayKey, isWithinWorkHours } from './time';

interface EngineResult {
  changed: boolean;
  events: HistoryEvent[];
}

const WORK_TICK_CAP_MS = 30_000;
const BACKWARD_CLOCK_JUMP_GRACE_MS = 5_000;

const eventId = (): string =>
  `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

const createEvent = (
  type: HistoryEvent['type'],
  atMs: number,
  summary: string,
  metadata?: HistoryEvent['metadata'],
): HistoryEvent => ({
  id: eventId(),
  type,
  atIso: new Date(atMs).toISOString(),
  summary,
  metadata,
});

export class ProtectionEngine {
  private settings: StoredSettings;
  private state: PersistedState;

  constructor(settings: StoredSettings, persisted: Partial<PersistedState> | undefined, nowMs: number) {
    this.settings = settings;
    this.state = normalizePersistedState(persisted, settings, nowMs);
  }

  getSettings(): StoredSettings {
    return structuredClone(this.settings);
  }

  replaceSettings(settings: StoredSettings, nowMs: number): EngineResult {
    this.settings = settings;
    this.state = normalizePersistedState(this.state, settings, nowMs);
    this.resetDailyBudgetIfNeeded(nowMs);
    this.normalizeMode(nowMs);

    return {
      changed: true,
      events: [
        createEvent('settings-updated', nowMs, 'Settings updated'),
      ],
    };
  }

  getState(): PersistedState {
    return structuredClone(this.state);
  }

  getSnapshot(nowMs: number): RuntimeState {
    const workTargetMs = this.settings.workIntervalMinutes * 60_000;
    const remainingBreakSeconds =
      this.state.mode === 'break' && this.state.breakEndsAtMs
        ? Math.max(0, Math.ceil((this.state.breakEndsAtMs - nowMs) / 1000))
        : 0;
    const currentBreakKind =
      this.state.currentBreakKind ?? this.state.pendingBreakKind ?? null;

    return {
      currentTimeIso: new Date(nowMs).toISOString(),
      mode: this.state.mode,
      currentBreakKind,
      nextBreakKind: currentBreakKind ?? this.computeDueBreakKind(),
      activeWorkSeconds: Math.floor(this.state.activeWorkMs / 1000),
      untilNextBreakSeconds: Math.max(
        0,
        Math.ceil((workTargetMs - this.state.activeWorkMs) / 1000),
      ),
      remainingBreakSeconds,
      remainingPostponesToday: this.state.remainingPostponesToday,
      shortBreaksSinceLongBreak: this.state.shortBreaksSinceLongBreak,
      blockerVisible: this.state.blockerVisible,
      workHoursActiveNow: isWithinWorkHours(this.settings, nowMs),
      pausedUntilIso: this.state.pauseEndsAtMs
        ? new Date(this.state.pauseEndsAtMs).toISOString()
        : null,
      onboardingComplete: Boolean(this.settings.overridePinHash),
      canPostpone:
        this.state.mode === 'break' && this.state.remainingPostponesToday > 0,
    };
  }

  tick(nowMs: number, userActive: boolean): EngineResult {
    const events: HistoryEvent[] = [];
    let changed = false;

    this.resetDailyBudgetIfNeeded(nowMs);

    if (this.shouldResetForClockJump(nowMs)) {
      changed = this.resetActiveWorkTimer() || changed;
    }

    if (this.state.pauseEndsAtMs && this.state.pauseEndsAtMs <= nowMs) {
      this.state.pauseEndsAtMs = null;
      events.push(createEvent('pause-ended', nowMs, 'Pause expired'));
      changed = true;
    }

    if (this.state.mode === 'break') {
      changed = this.clearActivityTracking() || changed;
      if ((this.state.breakEndsAtMs ?? 0) <= nowMs) {
        this.finishBreak(nowMs, events);
        changed = true;
      }
    } else if (this.state.pauseEndsAtMs) {
      changed = this.setMode('paused') || changed;
      changed = this.clearActivityTracking() || changed;
    } else if (!isWithinWorkHours(this.settings, nowMs)) {
      changed = this.setMode('outside_hours') || changed;
      changed = this.clearActivityTracking() || changed;
    } else {
      changed = this.setMode('working') || changed;
      if (userActive) {
        if (this.shouldResetForInactivity(nowMs)) {
          changed = this.resetActiveWorkTimer() || changed;
        }

        const previous = this.state.lastActiveTickAtMs ?? nowMs;
        const deltaMs = Math.min(Math.max(0, nowMs - previous), WORK_TICK_CAP_MS);
        this.state.activeWorkMs += deltaMs;
        this.state.lastActiveTickAtMs = nowMs;
        if (this.state.inactiveSinceAtMs !== null) {
          this.state.inactiveSinceAtMs = null;
          changed = true;
        }
        changed = deltaMs > 0 || changed;

        if (this.state.activeWorkMs >= this.settings.workIntervalMinutes * 60_000) {
          this.startBreak(nowMs, events);
          changed = true;
        }
      } else {
        if (this.state.inactiveSinceAtMs === null) {
          this.state.inactiveSinceAtMs =
            this.state.lastActiveTickAtMs ?? this.state.lastTickAtMs ?? nowMs;
          changed = true;
        }
        if (this.state.lastActiveTickAtMs !== null) {
          this.state.lastActiveTickAtMs = null;
          changed = true;
        }
        if (this.shouldResetForInactivity(nowMs)) {
          changed = this.resetActiveWorkTimer() || changed;
        }
      }
    }

    if (this.state.lastTickAtMs !== nowMs) {
      this.state.lastTickAtMs = nowMs;
      changed = true;
    }

    return { changed, events };
  }

  postponeBreak(nowMs: number): EngineResult {
    if (this.state.mode !== 'break' || this.state.remainingPostponesToday <= 0) {
      return { changed: false, events: [] };
    }

    this.state.remainingPostponesToday -= 1;
    this.state.pendingBreakKind =
      this.state.currentBreakKind ?? this.state.pendingBreakKind ?? this.computeDueBreakKind();
    this.state.currentBreakKind = null;
    this.state.breakEndsAtMs = null;
    this.state.blockerVisible = false;
    this.state.activeWorkMs = Math.max(
      0,
      this.settings.workIntervalMinutes * 60_000 - this.settings.postponeMinutes * 60_000,
    );
    this.clearActivityTracking();
    this.normalizeMode(nowMs);

    return {
      changed: true,
      events: [
        createEvent('break-postponed', nowMs, 'Break postponed', {
          remainingPostpones: this.state.remainingPostponesToday,
        }),
      ],
    };
  }

  pause(nowMs: number, minutes: number): EngineResult {
    this.state.pauseEndsAtMs = nowMs + minutes * 60_000;
    this.state.blockerVisible = false;
    this.clearActivityTracking();
    this.normalizeMode(nowMs);

    return {
      changed: true,
      events: [
        createEvent('pause-started', nowMs, 'Protection paused', {
          minutes,
        }),
      ],
    };
  }

  resume(nowMs: number): EngineResult {
    this.state.pauseEndsAtMs = null;
    this.clearActivityTracking();
    this.normalizeMode(nowMs);

    return {
      changed: true,
      events: [createEvent('pause-ended', nowMs, 'Protection resumed')],
    };
  }

  emergencyUnlock(nowMs: number, reason: string): EngineResult {
    this.state.currentBreakKind = null;
    this.state.pendingBreakKind = null;
    this.state.breakEndsAtMs = null;
    this.state.blockerVisible = false;
    this.state.activeWorkMs = 0;
    this.clearActivityTracking();
    this.normalizeMode(nowMs);

    return {
      changed: true,
      events: [
        createEvent('emergency-unlock', nowMs, 'Emergency unlock used', {
          reason,
        }),
      ],
    };
  }

  forceBreak(nowMs: number, kind: BreakKind): EngineResult {
    const events: HistoryEvent[] = [];
    this.state.activeWorkMs = this.settings.workIntervalMinutes * 60_000;
    this.state.pendingBreakKind = kind;
    this.state.currentBreakKind = kind;
    this.state.breakEndsAtMs =
      nowMs +
      (kind === 'long' ? this.settings.longBreakMinutes : this.settings.shortBreakMinutes) *
        60_000;
    this.state.blockerVisible = true;
    this.clearActivityTracking();
    this.state.pauseEndsAtMs = null;
    this.state.mode = 'break';

    events.push(
      createEvent('break-started', nowMs, `${kind} break forced from test mode`, {
        kind,
        source: 'test-mode',
      }),
    );

    return { changed: true, events };
  }

  endBreakNow(nowMs: number): EngineResult {
    if (this.state.mode !== 'break') {
      return { changed: false, events: [] };
    }

    const events: HistoryEvent[] = [];
    this.finishBreak(nowMs, events);
    events.push(
      createEvent('break-completed', nowMs, 'Break ended from test mode', {
        source: 'test-mode',
      }),
    );
    return { changed: true, events };
  }

  resetPostponeBudget(nowMs: number): EngineResult {
    this.resetDailyBudgetIfNeeded(nowMs);
    this.state.remainingPostponesToday = this.settings.dailyPostponeBudget;
    return {
      changed: true,
      events: [
        createEvent('settings-updated', nowMs, 'Postpone budget reset from test mode', {
          remainingPostpones: this.state.remainingPostponesToday,
          source: 'test-mode',
        }),
      ],
    };
  }

  private resetDailyBudgetIfNeeded(nowMs: number): void {
    const nextDayKey = getLocalDayKey(nowMs);
    if (nextDayKey === this.state.todayKey) {
      return;
    }

    this.state.todayKey = nextDayKey;
    this.state.remainingPostponesToday = this.settings.dailyPostponeBudget;
  }

  private computeDueBreakKind(): BreakKind {
    if (this.state.pendingBreakKind) {
      return this.state.pendingBreakKind;
    }

    return this.state.shortBreaksSinceLongBreak + 1 >= this.settings.longBreakEvery
      ? 'long'
      : 'short';
  }

  private startBreak(nowMs: number, events: HistoryEvent[]): void {
    const kind = this.computeDueBreakKind();
    const durationMinutes =
      kind === 'long' ? this.settings.longBreakMinutes : this.settings.shortBreakMinutes;

    this.state.mode = 'break';
    this.state.pendingBreakKind = kind;
    this.state.currentBreakKind = kind;
    this.state.breakEndsAtMs = nowMs + durationMinutes * 60_000;
    this.state.blockerVisible = true;
    this.clearActivityTracking();

    events.push(
      createEvent('break-started', nowMs, `${kind} break started`, {
        kind,
        durationMinutes,
      }),
    );
  }

  private finishBreak(nowMs: number, events: HistoryEvent[]): void {
    const completedKind =
      this.state.currentBreakKind ?? this.state.pendingBreakKind ?? 'short';

    if (completedKind === 'long') {
      this.state.shortBreaksSinceLongBreak = 0;
    } else {
      this.state.shortBreaksSinceLongBreak += 1;
    }

    this.state.pendingBreakKind = null;
    this.state.currentBreakKind = null;
    this.state.breakEndsAtMs = null;
    this.state.blockerVisible = false;
    this.state.activeWorkMs = 0;
    this.clearActivityTracking();
    this.normalizeMode(nowMs);

    events.push(
      createEvent('break-completed', nowMs, `${completedKind} break completed`, {
        kind: completedKind,
      }),
    );
  }

  private setMode(nextMode: PersistedState['mode']): boolean {
    if (this.state.mode === nextMode) {
      return false;
    }

    this.state.mode = nextMode;
    return true;
  }

  private normalizeMode(nowMs: number): void {
    if (this.state.breakEndsAtMs && this.state.currentBreakKind) {
      this.state.mode = 'break';
      return;
    }

    if (this.state.pauseEndsAtMs && this.state.pauseEndsAtMs > nowMs) {
      this.state.mode = 'paused';
      return;
    }

    this.state.mode = isWithinWorkHours(this.settings, nowMs)
      ? 'working'
      : 'outside_hours';
  }

  private clearActivityTracking(): boolean {
    if (this.state.lastActiveTickAtMs === null && this.state.inactiveSinceAtMs === null) {
      return false;
    }

    this.state.lastActiveTickAtMs = null;
    this.state.inactiveSinceAtMs = null;
    return true;
  }

  private resetActiveWorkTimer(): boolean {
    const changed =
      this.state.activeWorkMs > 0 ||
      this.state.lastActiveTickAtMs !== null ||
      this.state.inactiveSinceAtMs !== null;
    this.state.activeWorkMs = 0;
    this.clearActivityTracking();
    return changed;
  }

  private shouldResetForClockJump(nowMs: number): boolean {
    if (
      this.state.lastTickAtMs === null ||
      this.state.mode === 'break' ||
      this.state.mode === 'paused'
    ) {
      return false;
    }

    return (
      nowMs < this.state.lastTickAtMs - BACKWARD_CLOCK_JUMP_GRACE_MS ||
      nowMs - this.state.lastTickAtMs > WORK_TICK_CAP_MS
    );
  }

  private shouldResetForInactivity(nowMs: number): boolean {
    return (
      this.state.activeWorkMs > 0 &&
      this.state.inactiveSinceAtMs !== null &&
      nowMs - this.state.inactiveSinceAtMs >= this.settings.shortBreakMinutes * 60_000
    );
  }
}
