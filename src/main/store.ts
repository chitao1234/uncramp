import { mkdirSync, readFileSync, writeFileSync, appendFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { app } from 'electron';

import {
  createDefaultPersistedState,
  DEFAULT_STORED_SETTINGS,
  normalizePersistedState,
  normalizeStoredSettings,
} from '../shared/defaults';
import type {
  HistoryEvent,
  PersistedState,
  StoredSettings,
} from '../shared/types';
import { getLocalDayKeyFromIso } from './time';

export class AppStore {
  private readonly baseDir: string;
  private readonly settingsPath: string;
  private readonly statePath: string;
  private readonly historyPath: string;

  constructor() {
    this.baseDir = app.getPath('userData');
    this.settingsPath = path.join(this.baseDir, 'settings.json');
    this.statePath = path.join(this.baseDir, 'state.json');
    this.historyPath = path.join(this.baseDir, 'events.ndjson');
    mkdirSync(this.baseDir, { recursive: true });
  }

  loadSettings(): StoredSettings {
    if (!existsSync(this.settingsPath)) {
      return DEFAULT_STORED_SETTINGS;
    }

    try {
      const parsed = JSON.parse(readFileSync(this.settingsPath, 'utf8')) as Partial<StoredSettings>;
      return normalizeStoredSettings(parsed);
    } catch {
      return DEFAULT_STORED_SETTINGS;
    }
  }

  saveSettings(settings: StoredSettings): void {
    writeFileSync(
      this.settingsPath,
      JSON.stringify(normalizeStoredSettings(settings), null, 2),
      'utf8',
    );
  }

  loadState(settings: StoredSettings, nowMs: number): PersistedState {
    if (!existsSync(this.statePath)) {
      return createDefaultPersistedState(nowMs, settings);
    }

    try {
      const parsed = JSON.parse(readFileSync(this.statePath, 'utf8')) as Partial<PersistedState>;
      return normalizePersistedState(parsed, settings, nowMs);
    } catch {
      return createDefaultPersistedState(nowMs, settings);
    }
  }

  saveState(settings: StoredSettings, state: PersistedState, nowMs: number): void {
    writeFileSync(
      this.statePath,
      JSON.stringify(normalizePersistedState(state, settings, nowMs), null, 2),
      'utf8',
    );
  }

  appendEvents(events: HistoryEvent[]): void {
    if (events.length === 0) {
      return;
    }

    const serialized = events.map((event) => JSON.stringify(event)).join('\n') + '\n';
    appendFileSync(this.historyPath, serialized, 'utf8');
  }

  getEventsForDay(dayKey: string): HistoryEvent[] {
    if (!existsSync(this.historyPath)) {
      return [];
    }

    return readFileSync(this.historyPath, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        try {
          return JSON.parse(line) as HistoryEvent;
        } catch {
          return null;
        }
      })
      .filter((event): event is HistoryEvent => Boolean(event))
      .filter((event) => getLocalDayKeyFromIso(event.atIso) === dayKey)
      .sort((left, right) => right.atIso.localeCompare(left.atIso));
  }
}
