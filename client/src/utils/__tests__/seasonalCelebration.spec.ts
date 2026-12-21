import { isFestiveSeason } from '../seasonalCelebration';

describe('isFestiveSeason', () => {
  it.each([
    ['2025-12-14T23:59:59', false],
    ['2025-12-15T00:00:00', true],
    ['2025-12-15T12:30:00', true],
    ['2025-12-31T23:59:59', true],
    ['2026-01-01T00:00:00', true],
    ['2026-01-15T12:00:00', true],
    ['2026-01-15T23:59:59', true],
    ['2026-01-16T00:00:00', false],
    ['2026-06-01T12:00:00', false],
    ['2026-11-30T23:00:00', false],
  ])('returns %s for %s', (iso, expected) => {
    expect(isFestiveSeason(new Date(iso))).toBe(expected);
  });

  it('uses the local calendar, not UTC', () => {
    const local = new Date();
    local.setHours(0, 0, 0, 0);
    local.setMonth(11, 15);
    expect(isFestiveSeason(local)).toBe(true);
    local.setMonth(11, 14);
    expect(isFestiveSeason(local)).toBe(false);
  });
});
