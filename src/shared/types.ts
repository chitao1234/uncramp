export const DAY_KEYS = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
] as const;

export type DayKey = (typeof DAY_KEYS)[number];
export type BreakKind = 'short' | 'long';
export type AppMode = 'working' | 'break' | 'paused' | 'outside_hours';
export type MonitorCoverage = 'all' | 'primary';
export type ViolationMode = 'pin' | 'math';
export type MathChallengeDifficulty = 'easy' | 'normal' | 'hard' | 'expert';

export interface ViolationMathChallenge {
  id: string;
  prompt: string;
  expiresAtIso: string;
}

export interface ViolationMathAnswer {
  challengeId: string;
  answer: string;
}

export type ViolationVerificationInput = string | ViolationMathAnswer;

export interface DailySchedule {
  enabled: boolean;
  start: string;
  end: string;
}

export type WeeklySchedule = Record<DayKey, DailySchedule>;

export interface StoredSettings {
  workIntervalMinutes: number;
  shortBreakMinutes: number;
  longBreakMinutes: number;
  longBreakEvery: number;
  upcomingBreakReminderMinutes: number;
  postponeMinutes: number;
  dailyPostponeBudget: number;
  idleThresholdSeconds: number;
  autostartEnabled: boolean;
  monitorCoverage: MonitorCoverage;
  violationMode: ViolationMode;
  mathChallengeDifficulty: MathChallengeDifficulty;
  workSchedule: WeeklySchedule;
  overridePinHash: string | null;
}

export interface AppSettings {
  workIntervalMinutes: number;
  shortBreakMinutes: number;
  longBreakMinutes: number;
  longBreakEvery: number;
  upcomingBreakReminderMinutes: number;
  postponeMinutes: number;
  dailyPostponeBudget: number;
  idleThresholdSeconds: number;
  autostartEnabled: boolean;
  monitorCoverage: MonitorCoverage;
  violationMode: ViolationMode;
  mathChallengeDifficulty: MathChallengeDifficulty;
  workSchedule: WeeklySchedule;
  hasOverridePin: boolean;
}

export interface AppSettingsUpdate {
  workIntervalMinutes?: number;
  shortBreakMinutes?: number;
  longBreakMinutes?: number;
  longBreakEvery?: number;
  upcomingBreakReminderMinutes?: number;
  postponeMinutes?: number;
  dailyPostponeBudget?: number;
  idleThresholdSeconds?: number;
  autostartEnabled?: boolean;
  monitorCoverage?: MonitorCoverage;
  violationMode?: ViolationMode;
  mathChallengeDifficulty?: MathChallengeDifficulty;
  workSchedule?: Partial<Record<DayKey, Partial<DailySchedule>>>;
}

export interface OnboardingInput extends AppSettingsUpdate {
  pin: string;
}

export interface PersistedState {
  schemaVersion: number;
  todayKey: string;
  remainingPostponesToday: number;
  shortBreaksSinceLongBreak: number;
  activeWorkMs: number;
  inactiveSinceAtMs: number | null;
  mode: AppMode;
  pendingBreakKind: BreakKind | null;
  currentBreakKind: BreakKind | null;
  breakEndsAtMs: number | null;
  pauseEndsAtMs: number | null;
  blockerVisible: boolean;
  lastTickAtMs: number | null;
  lastActiveTickAtMs: number | null;
}

export interface RuntimeState {
  currentTimeIso: string;
  mode: AppMode;
  currentBreakKind: BreakKind | null;
  nextBreakKind: BreakKind;
  activeWorkSeconds: number;
  untilNextBreakSeconds: number;
  remainingBreakSeconds: number;
  remainingPostponesToday: number;
  shortBreaksSinceLongBreak: number;
  blockerVisible: boolean;
  workHoursActiveNow: boolean;
  pausedUntilIso: string | null;
  onboardingComplete: boolean;
  canPostpone: boolean;
}

export type HistoryEventType =
  | 'break-started'
  | 'break-completed'
  | 'break-postponed'
  | 'emergency-unlock'
  | 'pause-started'
  | 'pause-ended'
  | 'settings-updated'
  | 'onboarding-completed'
  | 'pin-verified'
  | 'pin-rejected'
  | 'math-verified'
  | 'math-rejected';

export interface HistoryEvent {
  id: string;
  type: HistoryEventType;
  atIso: string;
  summary: string;
  metadata?: Record<string, string | number | boolean | null>;
}

export interface SystemCapabilities {
  platform: NodeJS.Platform;
  sessionType: string | null;
  packaged: boolean;
  autostartSupported: boolean;
  allMonitorBlockersSupported: boolean;
  testModeEnabled: boolean;
}

export type ActionResult<T = void> =
  | { ok: true; value: T }
  | { ok: false; error: string };

export interface UncrampApi {
  getSettings: () => Promise<AppSettings>;
  updateSettings: (input: AppSettingsUpdate) => Promise<ActionResult<AppSettings>>;
  completeOnboarding: (input: OnboardingInput) => Promise<ActionResult<AppSettings>>;
  changePin: (currentPin: string, nextPin: string) => Promise<ActionResult<AppSettings>>;
  resetPin: () => Promise<ActionResult<AppSettings>>;
  getRuntimeSnapshot: () => Promise<RuntimeState>;
  subscribeRuntime: (listener: (snapshot: RuntimeState) => void) => () => void;
  pauseProtection: (minutes: number) => Promise<ActionResult<RuntimeState>>;
  resumeProtection: () => Promise<ActionResult<RuntimeState>>;
  postponeBreak: () => Promise<ActionResult<RuntimeState>>;
  getViolationChallenge: () => Promise<ActionResult<ViolationMathChallenge>>;
  verifyPin: (pin: string) => Promise<boolean>;
  emergencyUnlock: (
    verification: ViolationVerificationInput,
    reason: string,
  ) => Promise<ActionResult<RuntimeState>>;
  requestQuit: (verification?: ViolationVerificationInput) => Promise<ActionResult<boolean>>;
  forceBreak: (kind: BreakKind) => Promise<ActionResult<RuntimeState>>;
  endBreakNow: () => Promise<ActionResult<RuntimeState>>;
  resetPostponeBudget: () => Promise<ActionResult<RuntimeState>>;
  getHistoryToday: () => Promise<HistoryEvent[]>;
  getCapabilities: () => Promise<SystemCapabilities>;
}
