import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const HASH_PREFIX = 'scrypt:';

export const hashPin = (pin: string): string => {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(pin, salt, 64).toString('hex');
  return `${HASH_PREFIX}${salt}:${derived}`;
};

export const verifyPinHash = (pin: string, encoded: string | null): boolean => {
  if (!encoded || !encoded.startsWith(HASH_PREFIX)) {
    return false;
  }

  const [, payload] = encoded.split(HASH_PREFIX);
  const [salt, expectedHex] = payload.split(':');
  if (!salt || !expectedHex) {
    return false;
  }

  const derived = scryptSync(pin, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');

  if (derived.length !== expected.length) {
    return false;
  }

  return timingSafeEqual(derived, expected);
};
