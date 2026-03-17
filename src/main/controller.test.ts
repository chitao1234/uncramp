import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
  },
}));

import { createDefaultPersistedState, DEFAULT_STORED_SETTINGS } from '../shared/defaults';
import type { HistoryEvent, PersistedState, StoredSettings } from '../shared/types';
import { hashPin } from './security';
import { ProtectionController } from './controller';

class FakeStore {
  public events: HistoryEvent[] = [];
  public savedState: PersistedState | null = null;
  public savedSettings: StoredSettings | null = null;
  private readonly initialState: PersistedState | undefined;

  constructor(initialState?: PersistedState) {
    this.initialState = initialState;
  }

  loadState(settings: StoredSettings, nowMs: number): PersistedState {
    return this.initialState ?? createDefaultPersistedState(nowMs, settings);
  }

  saveSettings(settings: StoredSettings): void {
    this.savedSettings = settings;
  }

  saveState(_settings: StoredSettings, state: PersistedState): void {
    this.savedState = state;
  }

  appendEvents(events: HistoryEvent[]): void {
    this.events.push(...events);
  }

  getEventsForDay(): HistoryEvent[] {
    return this.events;
  }
}

describe('ProtectionController', () => {
  it('requires a valid PIN to quit during protected hours', () => {
    const now = Date.parse('2026-03-17T10:00:00');
    const store = new FakeStore();
    const controller = new ProtectionController(
      store as never,
      {
        ...DEFAULT_STORED_SETTINGS,
        overridePinHash: hashPin('2468'),
      },
      {
        getUserActive: () => true,
        onRuntimeState: () => undefined,
        now: () => now,
      },
    );

    expect(controller.requestQuit().ok).toBe(false);
    expect(controller.requestQuit('bad-pin').ok).toBe(false);
    expect(controller.requestQuit('2468').ok).toBe(true);
  });

  it('changes the override PIN when the current PIN is valid', () => {
    const now = Date.parse('2026-03-17T10:00:00');
    const store = new FakeStore();
    const controller = new ProtectionController(
      store as never,
      {
        ...DEFAULT_STORED_SETTINGS,
        overridePinHash: hashPin('2468'),
      },
      {
        getUserActive: () => true,
        onRuntimeState: () => undefined,
        now: () => now,
      },
    );

    const result = controller.changePin('2468', '1357');

    expect(result.ok).toBe(true);
    expect(controller.requestQuit('2468').ok).toBe(false);
    expect(controller.requestQuit('1357').ok).toBe(true);
    expect(store.savedSettings?.overridePinHash).not.toBeNull();
  });

  it('rejects override PIN change when the current PIN is invalid', () => {
    const now = Date.parse('2026-03-17T10:00:00');
    const store = new FakeStore();
    const controller = new ProtectionController(
      store as never,
      {
        ...DEFAULT_STORED_SETTINGS,
        overridePinHash: hashPin('2468'),
      },
      {
        getUserActive: () => true,
        onRuntimeState: () => undefined,
        now: () => now,
      },
    );

    const result = controller.changePin('bad-pin', '1357');

    expect(result.ok).toBe(false);
    expect(controller.requestQuit('2468').ok).toBe(true);
  });

  it('resets the override PIN without current PIN and requires onboarding again', () => {
    const now = Date.parse('2026-03-17T10:00:00');
    const store = new FakeStore();
    const controller = new ProtectionController(
      store as never,
      {
        ...DEFAULT_STORED_SETTINGS,
        overridePinHash: hashPin('2468'),
      },
      {
        getUserActive: () => true,
        onRuntimeState: () => undefined,
        now: () => now,
      },
    );

    const result = controller.resetPin();

    expect(result.ok).toBe(true);
    expect(controller.getRuntimeSnapshot().onboardingComplete).toBe(false);
    expect(controller.requestQuit().ok).toBe(true);
    expect(store.savedSettings?.overridePinHash).toBeNull();
  });

  it('logs both PIN verification and emergency unlock events', () => {
    const now = Date.parse('2026-03-17T10:00:00');
    const initialState: PersistedState = {
      ...createDefaultPersistedState(now, DEFAULT_STORED_SETTINGS),
      mode: 'break',
      blockerVisible: true,
      currentBreakKind: 'short',
      pendingBreakKind: 'short',
      breakEndsAtMs: now + (10 * 60 * 1000),
    };
    const store = new FakeStore(initialState);
    const controller = new ProtectionController(
      store as never,
      {
        ...DEFAULT_STORED_SETTINGS,
        overridePinHash: hashPin('2468'),
      },
      {
        getUserActive: () => false,
        onRuntimeState: () => undefined,
        now: () => now,
      },
    );

    const result = controller.emergencyUnlock('2468', 'Urgent deploy');

    expect(result.ok).toBe(true);
    expect(store.events.map((event) => event.type)).toEqual([
      'pin-verified',
      'emergency-unlock',
    ]);
  });

  it('blocks test actions unless test mode is enabled', () => {
    const now = Date.parse('2026-03-17T10:00:00');
    const store = new FakeStore();
    const controller = new ProtectionController(
      store as never,
      DEFAULT_STORED_SETTINGS,
      {
        getUserActive: () => false,
        onRuntimeState: () => undefined,
        now: () => now,
      },
    );

    expect(controller.forceBreak('short').ok).toBe(false);
    expect(controller.endBreakNow().ok).toBe(false);
    expect(controller.resetPostponeBudget().ok).toBe(false);
  });

  it('forces and ends a break in test mode', () => {
    const now = Date.parse('2026-03-17T10:00:00');
    const store = new FakeStore();
    const controller = new ProtectionController(
      store as never,
      DEFAULT_STORED_SETTINGS,
      {
        getUserActive: () => false,
        onRuntimeState: () => undefined,
        now: () => now,
        testModeEnabled: true,
      },
    );

    const forced = controller.forceBreak('long');
    expect(forced.ok).toBe(true);
    expect(forced.ok && forced.value.mode).toBe('break');
    expect(forced.ok && forced.value.currentBreakKind).toBe('long');

    const ended = controller.endBreakNow();
    expect(ended.ok).toBe(true);
    expect(ended.ok && ended.value.mode).toBe('working');
  });

  it('resets the postpone budget in test mode', () => {
    const now = Date.parse('2026-03-17T10:00:00');
    const initialState: PersistedState = {
      ...createDefaultPersistedState(now, DEFAULT_STORED_SETTINGS),
      remainingPostponesToday: 0,
    };
    const store = new FakeStore(initialState);
    const controller = new ProtectionController(
      store as never,
      DEFAULT_STORED_SETTINGS,
      {
        getUserActive: () => false,
        onRuntimeState: () => undefined,
        now: () => now,
        testModeEnabled: true,
      },
    );

    const result = controller.resetPostponeBudget();
    expect(result.ok).toBe(true);
    expect(result.ok && result.value.remainingPostponesToday).toBe(
      DEFAULT_STORED_SETTINGS.dailyPostponeBudget,
    );
  });
});
