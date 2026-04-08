import {
  DAY_KEYS,
  type AppSettings,
  type AppSettingsUpdate,
  type DailySchedule,
  type PersistedState,
  type StoredSettings,
  type WeeklySchedule,
} from './types';
import { getLocalDayKey } from '../main/time';

export const STATE_SCHEMA_VERSION = 2;

const DEFAULT_WORKDAY: DailySchedule = {
  enabled: true,
  start: '09:00',
  end: '18:00',
};

const DEFAULT_OFF_DAY: DailySchedule = {
  enabled: false,
  start: '09:00',
  end: '18:00',
};

export const DEFAULT_WORK_SCHEDULE: WeeklySchedule = {
  monday: { ...DEFAULT_WORKDAY },
  tuesday: { ...DEFAULT_WORKDAY },
  wednesday: { ...DEFAULT_WORKDAY },
  thursday: { ...DEFAULT_WORKDAY },
  friday: { ...DEFAULT_WORKDAY },
  saturday: { ...DEFAULT_OFF_DAY },
  sunday: { ...DEFAULT_OFF_DAY },
};

export const DEFAULT_STORED_SETTINGS: StoredSettings = {
  workIntervalMinutes: 50,
  shortBreakMinutes: 10,
  longBreakMinutes: 30,
  longBreakEvery: 4,
  upcomingBreakReminderMinutes: 5,
  postponeMinutes: 5,
  dailyPostponeBudget: 3,
  idleThresholdSeconds: 60,
  autostartEnabled: true,
  monitorCoverage: 'all',
  violationMode: 'pin',
  mathChallengeDifficulty: 'normal',
  workSchedule: DEFAULT_WORK_SCHEDULE,
  overridePinHash: null,
};

export const clampNumber = (
  value: number,
  min: number,
  max: number,
  fallback: number,
): number => {
  if (!Number.isFinite(value)) {
    return fallback;
  }

  return Math.min(max, Math.max(min, Math.round(value)));
};

const normalizeTime = (value: string, fallback: string): string => {
  if (!/^\d{2}:\d{2}$/.test(value)) {
    return fallback;
  }

  const [hours, minutes] = value.split(':').map((part) => Number(part));
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) {
    return fallback;
  }

  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
};

const normalizeSchedule = (
  input?: Partial<WeeklySchedule> | Partial<Record<string, Partial<DailySchedule>>>,
): WeeklySchedule => {
  const normalized = {} as WeeklySchedule;

  for (const day of DAY_KEYS) {
    const fallback = DEFAULT_WORK_SCHEDULE[day];
    const nextDay = input?.[day] ?? {};
    normalized[day] = {
      enabled: typeof nextDay.enabled === 'boolean' ? nextDay.enabled : fallback.enabled,
      start: normalizeTime(nextDay.start ?? fallback.start, fallback.start),
      end: normalizeTime(nextDay.end ?? fallback.end, fallback.end),
    };
  }

  return normalized;
};

export const normalizeStoredSettings = (
  input?: Partial<StoredSettings>,
): StoredSettings => ({
  workIntervalMinutes: clampNumber(
    input?.workIntervalMinutes ?? DEFAULT_STORED_SETTINGS.workIntervalMinutes,
    5,
    240,
    DEFAULT_STORED_SETTINGS.workIntervalMinutes,
  ),
  shortBreakMinutes: clampNumber(
    input?.shortBreakMinutes ?? DEFAULT_STORED_SETTINGS.shortBreakMinutes,
    1,
    60,
    DEFAULT_STORED_SETTINGS.shortBreakMinutes,
  ),
  longBreakMinutes: clampNumber(
    input?.longBreakMinutes ?? DEFAULT_STORED_SETTINGS.longBreakMinutes,
    5,
    120,
    DEFAULT_STORED_SETTINGS.longBreakMinutes,
  ),
  longBreakEvery: clampNumber(
    input?.longBreakEvery ?? DEFAULT_STORED_SETTINGS.longBreakEvery,
    2,
    12,
    DEFAULT_STORED_SETTINGS.longBreakEvery,
  ),
  upcomingBreakReminderMinutes: clampNumber(
    input?.upcomingBreakReminderMinutes ?? DEFAULT_STORED_SETTINGS.upcomingBreakReminderMinutes,
    0,
    60,
    DEFAULT_STORED_SETTINGS.upcomingBreakReminderMinutes,
  ),
  postponeMinutes: clampNumber(
    input?.postponeMinutes ?? DEFAULT_STORED_SETTINGS.postponeMinutes,
    1,
    30,
    DEFAULT_STORED_SETTINGS.postponeMinutes,
  ),
  dailyPostponeBudget: clampNumber(
    input?.dailyPostponeBudget ?? DEFAULT_STORED_SETTINGS.dailyPostponeBudget,
    0,
    20,
    DEFAULT_STORED_SETTINGS.dailyPostponeBudget,
  ),
  idleThresholdSeconds: clampNumber(
    input?.idleThresholdSeconds ?? DEFAULT_STORED_SETTINGS.idleThresholdSeconds,
    15,
    1800,
    DEFAULT_STORED_SETTINGS.idleThresholdSeconds,
  ),
  autostartEnabled:
    input?.autostartEnabled ?? DEFAULT_STORED_SETTINGS.autostartEnabled,
  monitorCoverage:
    input?.monitorCoverage === 'primary' ? 'primary' : 'all',
  violationMode:
    input?.violationMode === 'math' ? 'math' : 'pin',
  mathChallengeDifficulty:
    input?.mathChallengeDifficulty === 'easy' ||
    input?.mathChallengeDifficulty === 'hard' ||
    input?.mathChallengeDifficulty === 'expert'
      ? input.mathChallengeDifficulty
      : 'normal',
  workSchedule: normalizeSchedule(input?.workSchedule),
  overridePinHash: input?.overridePinHash ?? DEFAULT_STORED_SETTINGS.overridePinHash,
});

export const applySettingsUpdate = (
  current: StoredSettings,
  update: AppSettingsUpdate,
): StoredSettings =>
  normalizeStoredSettings({
    ...current,
    ...update,
    workSchedule: {
      ...current.workSchedule,
      ...Object.fromEntries(
        DAY_KEYS.map((day) => [
          day,
          {
            ...current.workSchedule[day],
            ...(update.workSchedule?.[day] ?? {}),
          },
        ]),
      ),
    },
  });

export const toAppSettings = (settings: StoredSettings): AppSettings => ({
  workIntervalMinutes: settings.workIntervalMinutes,
  shortBreakMinutes: settings.shortBreakMinutes,
  longBreakMinutes: settings.longBreakMinutes,
  longBreakEvery: settings.longBreakEvery,
  upcomingBreakReminderMinutes: settings.upcomingBreakReminderMinutes,
  postponeMinutes: settings.postponeMinutes,
  dailyPostponeBudget: settings.dailyPostponeBudget,
  idleThresholdSeconds: settings.idleThresholdSeconds,
  autostartEnabled: settings.autostartEnabled,
  monitorCoverage: settings.monitorCoverage,
  violationMode: settings.violationMode,
  mathChallengeDifficulty: settings.mathChallengeDifficulty,
  workSchedule: normalizeSchedule(settings.workSchedule),
  hasOverridePin: Boolean(settings.overridePinHash),
});

export const createDefaultPersistedState = (
  nowMs: number,
  settings: StoredSettings,
): PersistedState => ({
  schemaVersion: STATE_SCHEMA_VERSION,
  todayKey: getLocalDayKey(nowMs),
  remainingPostponesToday: settings.dailyPostponeBudget,
  shortBreaksSinceLongBreak: 0,
  activeWorkMs: 0,
  inactiveSinceAtMs: null,
  mode: 'outside_hours',
  pendingBreakKind: null,
  currentBreakKind: null,
  breakEndsAtMs: null,
  pauseEndsAtMs: null,
  blockerVisible: false,
  lastTickAtMs: null,
  lastActiveTickAtMs: null,
});

export const normalizePersistedState = (
  input: Partial<PersistedState> | undefined,
  settings: StoredSettings,
  nowMs: number,
): PersistedState => {
  const defaults = createDefaultPersistedState(nowMs, settings);

  return {
    schemaVersion: STATE_SCHEMA_VERSION,
    todayKey: input?.todayKey ?? defaults.todayKey,
    remainingPostponesToday: clampNumber(
      input?.remainingPostponesToday ?? defaults.remainingPostponesToday,
      0,
      settings.dailyPostponeBudget,
      defaults.remainingPostponesToday,
    ),
    shortBreaksSinceLongBreak: clampNumber(
      input?.shortBreaksSinceLongBreak ?? defaults.shortBreaksSinceLongBreak,
      0,
      99,
      defaults.shortBreaksSinceLongBreak,
    ),
    activeWorkMs:
      typeof input?.activeWorkMs === 'number' && input.activeWorkMs >= 0
        ? input.activeWorkMs
        : defaults.activeWorkMs,
    inactiveSinceAtMs:
      typeof input?.inactiveSinceAtMs === 'number'
        ? input.inactiveSinceAtMs
        : defaults.inactiveSinceAtMs,
    mode:
      input?.mode === 'working' ||
      input?.mode === 'break' ||
      input?.mode === 'paused' ||
      input?.mode === 'outside_hours'
        ? input.mode
        : defaults.mode,
    pendingBreakKind:
      input?.pendingBreakKind === 'short' || input?.pendingBreakKind === 'long'
        ? input.pendingBreakKind
        : null,
    currentBreakKind:
      input?.currentBreakKind === 'short' || input?.currentBreakKind === 'long'
        ? input.currentBreakKind
        : null,
    breakEndsAtMs:
      typeof input?.breakEndsAtMs === 'number' ? input.breakEndsAtMs : null,
    pauseEndsAtMs:
      typeof input?.pauseEndsAtMs === 'number' ? input.pauseEndsAtMs : null,
    blockerVisible:
      typeof input?.blockerVisible === 'boolean'
        ? input.blockerVisible
        : defaults.blockerVisible,
    lastTickAtMs:
      typeof input?.lastTickAtMs === 'number' ? input.lastTickAtMs : null,
    lastActiveTickAtMs:
      typeof input?.lastActiveTickAtMs === 'number'
        ? input.lastActiveTickAtMs
        : null,
  };
};
