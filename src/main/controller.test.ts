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
});
