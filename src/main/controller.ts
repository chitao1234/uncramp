import {
  applySettingsUpdate,
  toAppSettings,
} from '../shared/defaults';
import type {
  ActionResult,
  AppSettings,
  AppSettingsUpdate,
  HistoryEvent,
  OnboardingInput,
  RuntimeState,
  StoredSettings,
  SystemCapabilities,
  ViolationMathAnswer,
  ViolationMathChallenge,
  ViolationVerificationInput,
} from '../shared/types';
import { ProtectionEngine } from './engine';
import { hashPin, verifyPinHash } from './security';
import { AppStore } from './store';
import { applyAutostart } from './autostart';
import { getLocalDayKey } from './time';
import { app } from 'electron';

interface ControllerOptions {
  getUserActive: () => boolean;
  onRuntimeState: (runtime: RuntimeState) => void;
  onUpcomingBreakReminder?: (reminder: {
    breakKind: RuntimeState['nextBreakKind'];
    startsInSeconds: number;
  }) => void;
  now?: () => number;
  testModeEnabled?: boolean;
}

export class ProtectionController {
  private readonly store: AppStore;
  private readonly engine: ProtectionEngine;
  private readonly options: ControllerOptions;
  private readonly now: () => number;
  private timer: NodeJS.Timeout | null = null;
  private readonly activeMathChallenges = new Map<string, { answer: number; expiresAtMs: number }>();
  private readonly challengeTtlMs = 2 * 60 * 1000;
  private upcomingBreakReminderSent = false;

  constructor(store: AppStore, settings: StoredSettings, options: ControllerOptions) {
    this.now = options.now ?? Date.now;
    const nowMs = this.now();
    this.store = store;
    this.options = options;
    this.engine = new ProtectionEngine(settings, store.loadState(settings, nowMs), nowMs);
  }

  start(): void {
    this.emitRuntime();
    this.timer = setInterval(() => this.tick(), 1000);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  getSettings(): AppSettings {
    return toAppSettings(this.engine.getSettings());
  }

  getRuntimeSnapshot(): RuntimeState {
    return this.engine.getSnapshot(this.now());
  }

  getCapabilities(): SystemCapabilities {
    return {
      platform: process.platform,
      sessionType: process.env.XDG_SESSION_TYPE ?? null,
      packaged: app.isPackaged,
      autostartSupported: process.platform === 'linux' || process.platform === 'win32',
      allMonitorBlockersSupported: true,
      testModeEnabled: this.options.testModeEnabled ?? false,
    };
  }

  getHistoryToday(): HistoryEvent[] {
    return this.store.getEventsForDay(getLocalDayKey(this.now()));
  }

  verifyPin(pin: string): boolean {
    const settings = this.engine.getSettings();
    const valid = verifyPinHash(pin, settings.overridePinHash);
    const event: HistoryEvent = {
      id: `${Date.now()}-pin`,
      type: valid ? 'pin-verified' : 'pin-rejected',
      atIso: new Date(this.now()).toISOString(),
      summary: valid ? 'PIN verified' : 'PIN rejected',
    };
    this.store.appendEvents([event]);
    return valid;
  }

  changePin(currentPin: string, nextPin: string): ActionResult<AppSettings> {
    const settings = this.engine.getSettings();
    if (!settings.overridePinHash) {
      return { ok: false, error: 'No override PIN is configured.' };
    }

    if (!this.verifyPin(currentPin)) {
      return { ok: false, error: 'Current PIN is invalid.' };
    }

    if (nextPin.trim().length < 4) {
      return { ok: false, error: 'PIN must be at least 4 characters.' };
    }

    const nextSettings = {
      ...settings,
      overridePinHash: hashPin(nextPin),
    };

    const result = this.engine.replaceSettings(nextSettings, this.now());
    this.store.saveSettings(nextSettings);
    this.commit(result.events);
    this.store.appendEvents([
      {
        id: `${this.now()}-pin-change`,
        type: 'settings-updated',
        atIso: new Date(this.now()).toISOString(),
        summary: 'Override PIN changed',
      },
    ]);

    return { ok: true, value: toAppSettings(nextSettings) };
  }

  resetPin(): ActionResult<AppSettings> {
    const settings = this.engine.getSettings();
    if (!settings.overridePinHash) {
      return { ok: false, error: 'No override PIN is configured.' };
    }

    const nextSettings = {
      ...settings,
      overridePinHash: null,
    };

    const result = this.engine.replaceSettings(nextSettings, this.now());
    this.store.saveSettings(nextSettings);
    this.commit(result.events);
    this.store.appendEvents([
      {
        id: `${this.now()}-pin-reset`,
        type: 'settings-updated',
        atIso: new Date(this.now()).toISOString(),
        summary: 'Override PIN reset',
      },
    ]);

    return { ok: true, value: toAppSettings(nextSettings) };
  }

  completeOnboarding(input: OnboardingInput): ActionResult<AppSettings> {
    if (input.pin.trim().length < 4) {
      return { ok: false, error: 'PIN must be at least 4 characters.' };
    }

    const nextSettings = {
      ...applySettingsUpdate(this.engine.getSettings(), input),
      overridePinHash: hashPin(input.pin),
    };

    const autostartError = applyAutostart(nextSettings.autostartEnabled);
    if (autostartError) {
      return { ok: false, error: autostartError };
    }

    const result = this.engine.replaceSettings(nextSettings, this.now());
    this.store.saveSettings(nextSettings);
    this.commit(result.events);
    this.store.appendEvents([
      {
        id: `${this.now()}-onboarding`,
        type: 'onboarding-completed',
        atIso: new Date(this.now()).toISOString(),
        summary: 'Initial setup completed',
      },
    ]);

    return { ok: true, value: toAppSettings(nextSettings) };
  }

  updateSettings(input: AppSettingsUpdate): ActionResult<AppSettings> {
    const current = this.engine.getSettings();
    const nextSettings = applySettingsUpdate(current, input);
    const autostartError = applyAutostart(nextSettings.autostartEnabled);
    if (autostartError) {
      return { ok: false, error: autostartError };
    }

    const result = this.engine.replaceSettings(nextSettings, this.now());
    this.store.saveSettings(nextSettings);
    this.commit(result.events);
    return { ok: true, value: toAppSettings(nextSettings) };
  }

  pauseProtection(minutes: number): ActionResult<RuntimeState> {
    const nowMs = this.now();
    const result = this.engine.pause(nowMs, minutes);
    this.commit(result.events);
    return { ok: true, value: this.engine.getSnapshot(nowMs) };
  }

  resumeProtection(): ActionResult<RuntimeState> {
    const nowMs = this.now();
    const result = this.engine.resume(nowMs);
    this.commit(result.events);
    return { ok: true, value: this.engine.getSnapshot(nowMs) };
  }

  postponeBreak(): ActionResult<RuntimeState> {
    const nowMs = this.now();
    const result = this.engine.postponeBreak(nowMs);
    if (!result.changed) {
      return { ok: false, error: 'No postpone is available right now.' };
    }

    this.commit(result.events);
    return { ok: true, value: this.engine.getSnapshot(nowMs) };
  }

  getViolationChallenge(): ActionResult<ViolationMathChallenge> {
    const settings = this.engine.getSettings();
    if (settings.violationMode !== 'math') {
      return { ok: false, error: 'Math challenge mode is not active.' };
    }

    const nowMs = this.now();
    this.pruneExpiredChallenges(nowMs);
    const challenge = this.buildMathChallenge(nowMs);
    this.activeMathChallenges.set(challenge.id, {
      answer: challenge.answer,
      expiresAtMs: challenge.expiresAtMs,
    });

    return {
      ok: true,
      value: {
        id: challenge.id,
        prompt: challenge.prompt,
        expiresAtIso: new Date(challenge.expiresAtMs).toISOString(),
      },
    };
  }

  emergencyUnlock(verification: ViolationVerificationInput, reason: string): ActionResult<RuntimeState> {
    const settings = this.engine.getSettings();
    if (settings.violationMode === 'math') {
      const verificationResult = this.verifyMathChallenge(verification);
      if (!verificationResult.ok) {
        return { ok: false, error: verificationResult.error };
      }
    } else if (typeof verification !== 'string' || !this.verifyPin(verification)) {
      return { ok: false, error: 'Invalid PIN.' };
    }

    if (reason.trim().length < 3) {
      return { ok: false, error: 'Add a short reason before unlocking.' };
    }

    const nowMs = this.now();
    const result = this.engine.emergencyUnlock(nowMs, reason.trim());
    this.commit(result.events);
    return { ok: true, value: this.engine.getSnapshot(nowMs) };
  }

  requestQuit(verification?: ViolationVerificationInput): ActionResult<boolean> {
    const nowMs = this.now();
    const settings = this.engine.getSettings();
    const runtime = this.engine.getSnapshot(nowMs);

    if (!runtime.workHoursActiveNow) {
      return { ok: true, value: true };
    }

    if (settings.violationMode === 'math') {
      const verificationResult = this.verifyMathChallenge(verification);
      if (!verificationResult.ok) {
        return { ok: false, error: verificationResult.error };
      }
      return { ok: true, value: true };
    }

    if (settings.overridePinHash) {
      if (typeof verification !== 'string' || !verifyPinHash(verification, settings.overridePinHash)) {
        return { ok: false, error: 'An override PIN is required during active hours.' };
      }
    }

    return { ok: true, value: true };
  }

  forceBreak(kind: 'short' | 'long'): ActionResult<RuntimeState> {
    if (!this.options.testModeEnabled) {
      return { ok: false, error: 'Test mode is not enabled.' };
    }

    const nowMs = this.now();
    const result = this.engine.forceBreak(nowMs, kind);
    this.commit(result.events);
    return { ok: true, value: this.engine.getSnapshot(nowMs) };
  }

  endBreakNow(): ActionResult<RuntimeState> {
    if (!this.options.testModeEnabled) {
      return { ok: false, error: 'Test mode is not enabled.' };
    }

    const nowMs = this.now();
    const result = this.engine.endBreakNow(nowMs);
    if (!result.changed) {
      return { ok: false, error: 'No active break to end.' };
    }

    this.commit(result.events);
    return { ok: true, value: this.engine.getSnapshot(nowMs) };
  }

  resetPostponeBudget(): ActionResult<RuntimeState> {
    if (!this.options.testModeEnabled) {
      return { ok: false, error: 'Test mode is not enabled.' };
    }

    const nowMs = this.now();
    const result = this.engine.resetPostponeBudget(nowMs);
    this.commit(result.events);
    return { ok: true, value: this.engine.getSnapshot(nowMs) };
  }

  private tick(): void {
    const nowMs = this.now();
    const result = this.engine.tick(nowMs, this.options.getUserActive());
    if (!result.changed && result.events.length === 0) {
      return;
    }

    this.commit(result.events);
  }

  private commit(events: HistoryEvent[]): void {
    const nowMs = this.now();
    this.store.saveState(this.engine.getSettings(), this.engine.getState(), nowMs);
    this.store.appendEvents(events);
    this.emitRuntime();
  }

  private emitRuntime(): void {
    const runtime = this.engine.getSnapshot(this.now());
    this.maybeEmitUpcomingBreakReminder(runtime);
    this.options.onRuntimeState(runtime);
  }

  private maybeEmitUpcomingBreakReminder(runtime: RuntimeState): void {
    const reminderLeadSeconds =
      this.engine.getSettings().upcomingBreakReminderMinutes * 60;
    if (reminderLeadSeconds <= 0) {
      this.upcomingBreakReminderSent = false;
      return;
    }

    const eligible =
      runtime.onboardingComplete &&
      runtime.mode === 'working' &&
      runtime.workHoursActiveNow &&
      runtime.untilNextBreakSeconds > 0;
    if (!eligible) {
      this.upcomingBreakReminderSent = false;
      return;
    }

    if (runtime.untilNextBreakSeconds > reminderLeadSeconds) {
      this.upcomingBreakReminderSent = false;
      return;
    }

    if (this.upcomingBreakReminderSent) {
      return;
    }

    this.upcomingBreakReminderSent = true;
    this.options.onUpcomingBreakReminder?.({
      breakKind: runtime.nextBreakKind,
      startsInSeconds: runtime.untilNextBreakSeconds,
    });
  }

  private buildMathChallenge(nowMs: number): {
    id: string;
    prompt: string;
    answer: number;
    expiresAtMs: number;
  } {
    const settings = this.engine.getSettings();
    const { prompt, answer } = this.buildMathExpression(settings.mathChallengeDifficulty);
    const id = `${nowMs}-${Math.random().toString(36).slice(2, 10)}`;

    return {
      id,
      prompt,
      answer,
      expiresAtMs: nowMs + this.challengeTtlMs,
    };
  }

  private buildMathExpression(
    difficulty: 'easy' | 'normal' | 'hard' | 'expert',
  ): { prompt: string; answer: number } {
    if (difficulty === 'easy') {
      const operators = ['+', '-'] as const;
      const operator = operators[this.randomInt(0, operators.length - 1)];
      let left = this.randomInt(3, 20);
      let right = this.randomInt(2, 18);
      if (operator === '-' && right > left) {
        [left, right] = [right, left];
      }

      return {
        prompt: `Solve ${left} ${operator} ${right}`,
        answer: operator === '+' ? left + right : left - right,
      };
    }

    if (difficulty === 'hard') {
      const template = this.randomInt(0, 2);
      if (template === 0) {
        const left = this.randomInt(8, 26);
        const right = this.randomInt(4, 18);
        const multiplier = this.randomInt(2, 9);
        return {
          prompt: `Solve (${left} + ${right}) * ${multiplier}`,
          answer: (left + right) * multiplier,
        };
      }

      if (template === 1) {
        const left = this.randomInt(7, 22);
        const right = this.randomInt(3, 11);
        const subtract = this.randomInt(8, 28);
        return {
          prompt: `Solve ${left} * ${right} - ${subtract}`,
          answer: (left * right) - subtract,
        };
      }

      const left = this.randomInt(18, 48);
      const right = this.randomInt(3, 14);
      const multiplier = this.randomInt(2, 8);
      return {
        prompt: `Solve (${left} - ${right}) * ${multiplier}`,
        answer: (left - right) * multiplier,
      };
    }

    if (difficulty === 'expert') {
      const template = this.randomInt(0, 2);
      if (template === 0) {
        const base = this.randomInt(9, 24);
        const divisor = this.randomInt(3, 12);
        const offsetMultiplier = this.randomInt(2, 9);
        const offset = divisor * offsetMultiplier;
        return {
          prompt: `Solve (${base} * ${divisor} + ${offset}) / ${divisor}`,
          answer: base + offsetMultiplier,
        };
      }

      if (template === 1) {
        const first = this.randomInt(6, 15);
        const second = this.randomInt(5, 14);
        const leftMultiplier = this.randomInt(3, 9);
        const right = this.randomInt(2, 11);
        return {
          prompt: `Solve (${first} + ${second}) * ${leftMultiplier} - ${right} * ${leftMultiplier}`,
          answer: (first + second - right) * leftMultiplier,
        };
      }

      const final = this.randomInt(14, 42);
      const offset = this.randomInt(4, 13);
      const divisor = this.randomInt(2, 8);
      const dividend = (final + offset) * divisor;
      return {
        prompt: `Solve ${dividend} / ${divisor} - ${offset}`,
        answer: final,
      };
    }

    const operators = ['+', '-', '*'] as const;
    const operator = operators[this.randomInt(0, operators.length - 1)];
    let left = this.randomInt(6, 30);
    let right = this.randomInt(2, 14);
    if (operator === '-' && right > left) {
      [left, right] = [right, left];
    }

    return {
      prompt: `Solve ${left} ${operator} ${right}`,
      answer:
        operator === '+'
          ? left + right
          : operator === '-'
            ? left - right
            : left * right,
    };
  }

  private verifyMathChallenge(verification: ViolationVerificationInput | undefined): ActionResult<void> {
    if (!this.isMathAnswer(verification)) {
      return { ok: false, error: 'Solve the current math challenge before continuing.' };
    }

    const nowMs = this.now();
    this.pruneExpiredChallenges(nowMs);
    const challenge = this.activeMathChallenges.get(verification.challengeId);
    if (!challenge) {
      this.store.appendEvents([
        {
          id: `${nowMs}-math`,
          type: 'math-rejected',
          atIso: new Date(nowMs).toISOString(),
          summary: 'Math challenge rejected',
          metadata: { reason: 'missing-or-expired' },
        },
      ]);
      return { ok: false, error: 'Math challenge expired. Request a new one.' };
    }

    this.activeMathChallenges.delete(verification.challengeId);
    const parsed = Number(verification.answer.trim());
    const valid = Number.isFinite(parsed) && parsed === challenge.answer;
    this.store.appendEvents([
      {
        id: `${nowMs}-math`,
        type: valid ? 'math-verified' : 'math-rejected',
        atIso: new Date(nowMs).toISOString(),
        summary: valid ? 'Math challenge verified' : 'Math challenge rejected',
      },
    ]);

    if (!valid) {
      return { ok: false, error: 'Math answer is incorrect. Request a new challenge.' };
    }

    return { ok: true, value: undefined };
  }

  private pruneExpiredChallenges(nowMs: number): void {
    for (const [challengeId, challenge] of this.activeMathChallenges.entries()) {
      if (challenge.expiresAtMs <= nowMs) {
        this.activeMathChallenges.delete(challengeId);
      }
    }
  }

  private randomInt(min: number, max: number): number {
    const span = max - min + 1;
    return min + Math.floor(Math.random() * span);
  }

  private isMathAnswer(
    verification: ViolationVerificationInput | undefined,
  ): verification is ViolationMathAnswer {
    return Boolean(
      verification &&
      typeof verification !== 'string' &&
      typeof verification.challengeId === 'string' &&
      typeof verification.answer === 'string',
    );
  }

  syncPresence(active: boolean): RuntimeState {
    const nowMs = this.now();
    const result = this.engine.tick(nowMs, active);
    if (result.changed || result.events.length > 0) {
      this.commit(result.events);
    } else {
      this.emitRuntime();
    }

    return this.engine.getSnapshot(nowMs);
  }
}
