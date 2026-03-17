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
  now?: () => number;
  testModeEnabled?: boolean;
}

export class ProtectionController {
  private readonly store: AppStore;
  private readonly engine: ProtectionEngine;
  private readonly options: ControllerOptions;
  private readonly now: () => number;
  private timer: NodeJS.Timeout | null = null;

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

  emergencyUnlock(pin: string, reason: string): ActionResult<RuntimeState> {
    if (!this.verifyPin(pin)) {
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

  requestQuit(pin?: string): ActionResult<boolean> {
    const nowMs = this.now();
    const settings = this.engine.getSettings();
    const runtime = this.engine.getSnapshot(nowMs);

    if (runtime.workHoursActiveNow && settings.overridePinHash) {
      if (!pin || !verifyPinHash(pin, settings.overridePinHash)) {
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
    this.options.onRuntimeState(this.engine.getSnapshot(this.now()));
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
