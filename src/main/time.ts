import type { DayKey, StoredSettings } from '../shared/types';

const formatPart = (value: number): string => String(value).padStart(2, '0');

export const getLocalDayKey = (nowMs: number): string => {
  const date = new Date(nowMs);
  return `${date.getFullYear()}-${formatPart(date.getMonth() + 1)}-${formatPart(
    date.getDate(),
  )}`;
};

export const getLocalDayKeyFromIso = (isoTimestamp: string): string => {
  const parsed = Date.parse(isoTimestamp);
  return getLocalDayKey(Number.isNaN(parsed) ? Date.now() : parsed);
};

export const getWeekday = (nowMs: number): DayKey => {
  const day = new Date(nowMs).getDay();
  const mapped = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;
  return mapped[day];
};

export const timeStringToMinutes = (value: string): number => {
  const [hours, minutes] = value.split(':').map((part) => Number(part));
  return hours * 60 + minutes;
};

export const isWithinWorkHours = (
  settings: StoredSettings,
  nowMs: number,
): boolean => {
  const now = new Date(nowMs);
  const minutes = now.getHours() * 60 + now.getMinutes();
  const today = settings.workSchedule[getWeekday(nowMs)];

  if (!today.enabled) {
    return false;
  }

  const start = timeStringToMinutes(today.start);
  const end = timeStringToMinutes(today.end);

  if (start === end) {
    return true;
  }

  if (start < end) {
    return minutes >= start && minutes < end;
  }

  return minutes >= start || minutes < end;
};
