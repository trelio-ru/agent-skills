// Analyze normalized observations in memory. No provider requests or
// user files are needed to compare the rows after the agent has read them.
function invalid() {
  throw new TypeError('INVALID_OBSERVATIONS');
}
function key(v) {
  if (typeof v !== 'string' || !v.trim()) invalid();
  return v;
}
function number(v) {
  if (!Number.isFinite(v) || v < 0) invalid();
  return v;
}
function money(v) {
  if (!Number.isSafeInteger(v)) invalid();
  return v;
}

export function analyze({ viewers, maxMinutes, count, films }) {
  if (!money(viewers) || viewers < 1 || money(count) < 1) invalid();
  const shortlist = [],
    uncertain = [],
    seenIds = new Set();
  for (const film of films) {
    if (seenIds.has(key(film.id))) invalid();
    seenIds.add(film.id);
    if (film.included === false || film.seen.includes(true) || film.minutes > number(maxMinutes)) continue;
    if (
      film.included !== true ||
      film.seen.length !== viewers ||
      !film.seen.every((v) => v === false) ||
      !Number.isFinite(film.minutes) ||
      film.minutes <= 0 ||
      film.score.length !== viewers ||
      !film.score.every((v) => Number.isFinite(v) && v >= 0 && v <= 10)
    ) {
      uncertain.push(film.id);
      continue;
    }
    // Prioritize the least enthusiastic viewer. A single high rating should
    // not hide the other person's dislike when picking a joint film.
    shortlist.push({
      id: film.id,
      minutes: film.minutes,
      minimum: Math.min(...film.score),
      average: film.score.reduce((x, y) => x + y, 0) / viewers,
    });
  }
  shortlist.sort((a, b) => b.minimum - a.minimum || b.average - a.average || a.minutes - b.minutes);
  return { picks: shortlist.slice(0, count), uncertain };
}
