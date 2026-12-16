import { getFestiveSnowfallAtom, getFestiveSnowfallKey } from '../festiveSnowfall';

describe('getFestiveSnowfallKey', () => {
  it('keys the preference by user id', () => {
    expect(getFestiveSnowfallKey('user-1')).toBe('festiveSnowfall:user-1');
  });

  it('falls back to an anonymous bucket without a user', () => {
    expect(getFestiveSnowfallKey()).toBe('festiveSnowfall:anonymous');
    expect(getFestiveSnowfallKey(undefined)).toBe('festiveSnowfall:anonymous');
  });
});

describe('getFestiveSnowfallAtom', () => {
  it('returns the same atom for the same user', () => {
    expect(getFestiveSnowfallAtom('user-a')).toBe(getFestiveSnowfallAtom('user-a'));
  });

  it('returns distinct atoms for distinct users', () => {
    expect(getFestiveSnowfallAtom('user-b')).not.toBe(getFestiveSnowfallAtom('user-c'));
    expect(getFestiveSnowfallAtom('user-d')).not.toBe(getFestiveSnowfallAtom());
  });
});
