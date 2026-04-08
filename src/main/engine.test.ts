import { describe, expect, it } from 'vitest';

import {
  createDefaultPersistedState,
  DEFAULT_STORED_SETTINGS,
} from '../shared/defaults';
import { ProtectionEngine } from './engine';

const advance = (
  engine: ProtectionEngine,
  startMs: number,
  seconds: number,
  active: boolean,
): number => {
  let now = startMs;
  for (let step = 0; step < seconds; step += 1) {
    now += 1000;
    engine.tick(now, active);
  }
  return now;
};

describe('ProtectionEngine', () => {
  it('counts only active work time toward the next break', () => {
    const start = Date.parse('2026-03-17T09:00:00');
    const engine = new ProtectionEngine(
      DEFAULT_STORED_SETTINGS,
      createDefaultPersistedState(start, DEFAULT_STORED_SETTINGS),
      start,
    );

    let now = start;
    engine.tick(now, true);
    now = advance(engine, now, 20 * 60, false);
    now = advance(engine, now, 20 * 60, true);

    expect(engine.getSnapshot(now).activeWorkSeconds).toBe((20 * 60) - 1);

    now = advance(engine, now, (30 * 60) + 1, true);

    expect(engine.getSnapshot(now).mode).toBe('break');
  });

  it('uses a postpone budget and returns to work mode', () => {
    const start = Date.parse('2026-03-17T09:00:00');
    const engine = new ProtectionEngine(
      DEFAULT_STORED_SETTINGS,
      createDefaultPersistedState(start, DEFAULT_STORED_SETTINGS),
      start,
    );

    let now = start;
    engine.tick(now, true);
    now = advance(engine, now, 50 * 60, true);

    const postponed = engine.postponeBreak(now);
    const snapshot = engine.getSnapshot(now);

    expect(postponed.changed).toBe(true);
    expect(snapshot.mode).toBe('working');
    expect(snapshot.remainingPostponesToday).toBe(
      DEFAULT_STORED_SETTINGS.dailyPostponeBudget - 1,
    );
    expect(snapshot.nextBreakKind).toBe('short');
  });

  it('promotes every fourth short break to a long break', () => {
    const start = Date.parse('2026-03-17T09:00:00');
    const engine = new ProtectionEngine(
      DEFAULT_STORED_SETTINGS,
      createDefaultPersistedState(start, DEFAULT_STORED_SETTINGS),
      start,
    );

    let now = start;
    for (let index = 0; index < 3; index += 1) {
      engine.tick(now, true);
      now = advance(engine, now, (50 * 60) + 1, true);
      now = advance(engine, now, 10 * 60, true);
    }

    now = advance(engine, now, (50 * 60) + 1, true);

    expect(engine.getSnapshot(now).currentBreakKind).toBe('long');
  });

  it('resets the postpone budget after the local day changes', () => {
    const start = Date.parse('2026-03-17T17:55:00');
    const engine = new ProtectionEngine(
      DEFAULT_STORED_SETTINGS,
      {
        ...createDefaultPersistedState(start, DEFAULT_STORED_SETTINGS),
        remainingPostponesToday: 0,
      },
      start,
    );

    const nextMorning = Date.parse('2026-03-18T09:00:00');
    engine.tick(nextMorning, false);

    expect(engine.getSnapshot(nextMorning).remainingPostponesToday).toBe(
      DEFAULT_STORED_SETTINGS.dailyPostponeBudget,
    );
  });

  it('returns to working mode after a manual pause expires', () => {
    const start = Date.parse('2026-03-17T09:00:00');
    const engine = new ProtectionEngine(
      DEFAULT_STORED_SETTINGS,
      createDefaultPersistedState(start, DEFAULT_STORED_SETTINGS),
      start,
    );

    engine.pause(start, 1);
    const resumedAt = start + (61 * 1000);
    engine.tick(resumedAt, false);

    expect(engine.getSnapshot(resumedAt).mode).toBe('working');
  });

  it('resets the work timer after a full inactive short break', () => {
    const start = Date.parse('2026-03-17T09:00:00');
    const engine = new ProtectionEngine(
      DEFAULT_STORED_SETTINGS,
      createDefaultPersistedState(start, DEFAULT_STORED_SETTINGS),
      start,
    );

    let now = start;
    engine.tick(now, true);
    now = advance(engine, now, 20 * 60, true);
    now = advance(engine, now, DEFAULT_STORED_SETTINGS.shortBreakMinutes * 60, false);

    expect(engine.getSnapshot(now).activeWorkSeconds).toBe(0);
    expect(engine.getSnapshot(now).untilNextBreakSeconds).toBe(
      DEFAULT_STORED_SETTINGS.workIntervalMinutes * 60,
    );
  });

  it('resets the work timer after a large wall-clock jump', () => {
    const start = Date.parse('2026-03-17T09:00:00');
    const engine = new ProtectionEngine(
      DEFAULT_STORED_SETTINGS,
      createDefaultPersistedState(start, DEFAULT_STORED_SETTINGS),
      start,
    );

    let now = start;
    engine.tick(now, true);
    now = advance(engine, now, 20 * 60, true);
    now += 31 * 1000;
    engine.tick(now, false);

    expect(engine.getSnapshot(now).activeWorkSeconds).toBe(0);
    expect(engine.getSnapshot(now).untilNextBreakSeconds).toBe(
      DEFAULT_STORED_SETTINGS.workIntervalMinutes * 60,
    );
  });
});
