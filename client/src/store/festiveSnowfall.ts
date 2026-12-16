import { atomWithStorage } from 'jotai/utils';
import type { WritableAtom } from 'jotai';

/**
 * The festive snowfall opt-out is stored per user account rather than under a
 * single shared key: on browsers used by several accounts, one user's choice
 * must not follow the next user in. Until an account is known (login screen),
 * the anonymous bucket applies.
 */
export function getFestiveSnowfallKey(userId?: string): string {
  return `festiveSnowfall:${userId ?? 'anonymous'}`;
}

type SnowfallAtom = WritableAtom<boolean, [boolean], void>;

const atomCache = new Map<string, SnowfallAtom>();

export function getFestiveSnowfallAtom(userId?: string): SnowfallAtom {
  const key = getFestiveSnowfallKey(userId);
  let cached = atomCache.get(key);
  if (!cached) {
    cached = atomWithStorage<boolean>(key, true, undefined, { getOnInit: true });
    atomCache.set(key, cached);
  }
  return cached;
}
