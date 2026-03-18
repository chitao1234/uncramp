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

const solvePrompt = (prompt: string): string => {
  const chained = prompt.match(/^Solve\s+(-?\d+)\s*([+*/-])\s*(-?\d+)\s*([+-])\s*(-?\d+)$/);
  if (chained) {
    const left = Number(chained[1]);
    const firstOp = chained[2];
    const middle = Number(chained[3]);
    const secondOp = chained[4];
    const right = Number(chained[5]);
    const firstValue =
      firstOp === '+'
        ? left + middle
        : firstOp === '-'
          ? left - middle
          : firstOp === '*'
            ? left * middle
            : left / middle;
    return String(secondOp === '+' ? firstValue + right : firstValue - right);
  }

  const plain = prompt.match(/^Solve\s+(-?\d+)\s*([+*/-])\s*(-?\d+)$/);
  if (plain) {
    const left = Number(plain[1]);
    const right = Number(plain[3]);
    const operator = plain[2];
    if (operator === '+') {
      return String(left + right);
    }
    if (operator === '-') {
      return String(left - right);
    }
    if (operator === '*') {
      return String(left * right);
    }
    return String(left / right);
  }

  const bracketMultiply = prompt.match(/^Solve\s+\((-?\d+)\s*([+-])\s*(-?\d+)\)\s*\*\s*(-?\d+)$/);
  if (bracketMultiply) {
    const left = Number(bracketMultiply[1]);
    const right = Number(bracketMultiply[3]);
    const op = bracketMultiply[2];
    const multiplier = Number(bracketMultiply[4]);
    const groupValue = op === '+' ? left + right : left - right;
    return String(groupValue * multiplier);
  }

  const mulMinusMul = prompt.match(
    /^Solve\s+\((-?\d+)\s*\+\s*(-?\d+)\)\s*\*\s*(-?\d+)\s*-\s*(-?\d+)\s*\*\s*(-?\d+)$/,
  );
  if (mulMinusMul) {
    const first = Number(mulMinusMul[1]);
    const second = Number(mulMinusMul[2]);
    const leftMultiplier = Number(mulMinusMul[3]);
    const right = Number(mulMinusMul[4]);
    const rightMultiplier = Number(mulMinusMul[5]);
    return String(((first + second) * leftMultiplier) - (right * rightMultiplier));
  }

  const divideBracket = prompt.match(
    /^Solve\s+\((-?\d+)\s*\*\s*(-?\d+)\s*\+\s*(-?\d+)\)\s*\/\s*(-?\d+)$/,
  );
  if (divideBracket) {
    const left = Number(divideBracket[1]);
    const multiplier = Number(divideBracket[2]);
    const addend = Number(divideBracket[3]);
    const divisor = Number(divideBracket[4]);
    return String(((left * multiplier) + addend) / divisor);
  }

  throw new Error(`Unexpected prompt format: ${prompt}`);
};

const advanceController = (
  controller: ProtectionController,
  nowRef: { value: number },
  seconds: number,
  active: boolean,
): void => {
  for (let step = 0; step < seconds; step += 1) {
    nowRef.value += 1000;
    controller.syncPresence(active);
  }
};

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

  it('requires a solved math challenge to quit in math mode', () => {
    const now = Date.parse('2026-03-17T10:00:00');
    const store = new FakeStore();
    const controller = new ProtectionController(
      store as never,
      {
        ...DEFAULT_STORED_SETTINGS,
        violationMode: 'math',
        overridePinHash: hashPin('2468'),
      },
      {
        getUserActive: () => true,
        onRuntimeState: () => undefined,
        now: () => now,
      },
    );

    const challenge = controller.getViolationChallenge();
    expect(challenge.ok).toBe(true);
    if (!challenge.ok) {
      throw new Error(challenge.error);
    }

    expect(controller.requestQuit().ok).toBe(false);
    expect(
      controller.requestQuit({
        challengeId: challenge.value.id,
        answer: solvePrompt(challenge.value.prompt),
      }).ok,
    ).toBe(true);
  });

  it('verifies math challenge before emergency unlock in math mode', () => {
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
        violationMode: 'math',
        overridePinHash: hashPin('2468'),
      },
      {
        getUserActive: () => false,
        onRuntimeState: () => undefined,
        now: () => now,
      },
    );

    const wrongChallenge = controller.getViolationChallenge();
    expect(wrongChallenge.ok).toBe(true);
    if (!wrongChallenge.ok) {
      throw new Error(wrongChallenge.error);
    }

    const wrongAnswer = String(Number(solvePrompt(wrongChallenge.value.prompt)) + 1);

    const rejected = controller.emergencyUnlock(
      {
        challengeId: wrongChallenge.value.id,
        answer: wrongAnswer,
      },
      'Urgent deploy',
    );
    expect(rejected.ok).toBe(false);

    const challenge = controller.getViolationChallenge();
    expect(challenge.ok).toBe(true);
    if (!challenge.ok) {
      throw new Error(challenge.error);
    }

    const result = controller.emergencyUnlock(
      {
        challengeId: challenge.value.id,
        answer: solvePrompt(challenge.value.prompt),
      },
      'Urgent deploy',
    );

    expect(result.ok).toBe(true);
    expect(store.events.map((event) => event.type)).toEqual([
      'math-rejected',
      'math-verified',
      'emergency-unlock',
    ]);
  });

  it('supports easy, normal, hard, and expert math challenge levels', () => {
    const levels = ['easy', 'normal', 'hard', 'expert'] as const;
    for (const level of levels) {
      const now = Date.parse('2026-03-17T10:00:00');
      const store = new FakeStore();
      const controller = new ProtectionController(
        store as never,
        {
          ...DEFAULT_STORED_SETTINGS,
          violationMode: 'math',
          mathChallengeDifficulty: level,
          overridePinHash: hashPin('2468'),
        },
        {
          getUserActive: () => true,
          onRuntimeState: () => undefined,
          now: () => now,
        },
      );

      const challenge = controller.getViolationChallenge();
      expect(challenge.ok).toBe(true);
      if (!challenge.ok) {
        throw new Error(challenge.error);
      }

      const solved = controller.requestQuit({
        challengeId: challenge.value.id,
        answer: solvePrompt(challenge.value.prompt),
      });

      expect(solved.ok).toBe(true);
    }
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

  it('emits an upcoming break reminder once when entering the lead window', () => {
    const nowRef = { value: Date.parse('2026-03-17T09:00:00') };
    const store = new FakeStore();
    const reminders: Array<{ breakKind: 'short' | 'long'; startsInSeconds: number }> = [];
    const controller = new ProtectionController(
      store as never,
      {
        ...DEFAULT_STORED_SETTINGS,
        workIntervalMinutes: 7,
        shortBreakMinutes: 1,
        overridePinHash: hashPin('2468'),
      },
      {
        getUserActive: () => true,
        onUpcomingBreakReminder: (reminder) => {
          reminders.push(reminder);
        },
        onRuntimeState: () => undefined,
        now: () => nowRef.value,
      },
    );

    controller.syncPresence(true);
    advanceController(controller, nowRef, 119, true);
    expect(reminders).toHaveLength(0);

    advanceController(controller, nowRef, 1, true);
    expect(reminders).toHaveLength(1);
    expect(reminders[0]?.breakKind).toBe('short');
    expect(reminders[0]?.startsInSeconds).toBeLessThanOrEqual(5 * 60);

    advanceController(controller, nowRef, 60, true);
    expect(reminders).toHaveLength(1);
  });

  it('re-arms the upcoming break reminder after a break completes', () => {
    const nowRef = { value: Date.parse('2026-03-17T09:00:00') };
    const store = new FakeStore();
    const reminders: Array<{ breakKind: 'short' | 'long'; startsInSeconds: number }> = [];
    const controller = new ProtectionController(
      store as never,
      {
        ...DEFAULT_STORED_SETTINGS,
        workIntervalMinutes: 7,
        shortBreakMinutes: 1,
        overridePinHash: hashPin('2468'),
      },
      {
        getUserActive: () => true,
        onUpcomingBreakReminder: (reminder) => {
          reminders.push(reminder);
        },
        onRuntimeState: () => undefined,
        now: () => nowRef.value,
      },
    );

    controller.syncPresence(true);
    advanceController(controller, nowRef, 120, true);
    expect(reminders).toHaveLength(1);

    advanceController(controller, nowRef, 300, true);
    expect(controller.getRuntimeSnapshot().mode).toBe('break');

    advanceController(controller, nowRef, 61, false);
    expect(controller.getRuntimeSnapshot().mode).toBe('working');

    advanceController(controller, nowRef, 121, true);
    expect(reminders).toHaveLength(2);
  });

  it('uses the configured reminder lead time', () => {
    const nowRef = { value: Date.parse('2026-03-17T09:00:00') };
    const store = new FakeStore();
    const reminders: Array<{ breakKind: 'short' | 'long'; startsInSeconds: number }> = [];
    const controller = new ProtectionController(
      store as never,
      {
        ...DEFAULT_STORED_SETTINGS,
        workIntervalMinutes: 7,
        shortBreakMinutes: 1,
        upcomingBreakReminderMinutes: 1,
        overridePinHash: hashPin('2468'),
      },
      {
        getUserActive: () => true,
        onUpcomingBreakReminder: (reminder) => {
          reminders.push(reminder);
        },
        onRuntimeState: () => undefined,
        now: () => nowRef.value,
      },
    );

    controller.syncPresence(true);
    advanceController(controller, nowRef, 359, true);
    expect(reminders).toHaveLength(0);

    advanceController(controller, nowRef, 1, true);
    expect(reminders).toHaveLength(1);
    expect(reminders[0]?.startsInSeconds).toBeLessThanOrEqual(60);
  });

  it('does not emit reminders when reminder lead is disabled', () => {
    const nowRef = { value: Date.parse('2026-03-17T09:00:00') };
    const store = new FakeStore();
    const reminders: Array<{ breakKind: 'short' | 'long'; startsInSeconds: number }> = [];
    const controller = new ProtectionController(
      store as never,
      {
        ...DEFAULT_STORED_SETTINGS,
        workIntervalMinutes: 7,
        shortBreakMinutes: 1,
        upcomingBreakReminderMinutes: 0,
        overridePinHash: hashPin('2468'),
      },
      {
        getUserActive: () => true,
        onUpcomingBreakReminder: (reminder) => {
          reminders.push(reminder);
        },
        onRuntimeState: () => undefined,
        now: () => nowRef.value,
      },
    );

    controller.syncPresence(true);
    advanceController(controller, nowRef, 420, true);
    expect(controller.getRuntimeSnapshot().mode).toBe('break');
    expect(reminders).toHaveLength(0);
  });
});
