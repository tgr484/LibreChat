/**
 * Window for the New Year celebration decorations: active from December 15
 * (inclusive) through January 15 (inclusive), evaluated in the user's local
 * time. The range wraps the year boundary, so it is expressed as two
 * month/day checks rather than a single date span.
 */
export function isFestiveSeason(date: Date = new Date()): boolean {
  const month = date.getMonth();
  const day = date.getDate();

  if (month === 11 && day >= 15) {
    return true;
  }
  if (month === 0 && day <= 15) {
    return true;
  }
  return false;
}
