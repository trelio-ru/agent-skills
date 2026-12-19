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
function date(v) {
  if (
    !/^\d{4}-\d{2}-\d{2}$/u.test(v) ||
    !Number.isFinite(Date.parse(v)) ||
    new Date(v).toISOString().slice(0, 10) !== v
  )
    invalid();
  return v;
}

export function analyze({ by, quotes }) {
  const accepted = [],
    excluded = [];
  for (const q of quotes) {
    // A range is usable only by its upper end. Keep unknown dates visible
    // instead of sorting the corresponding zero/partial cost to the top.
    const reason =
      !['door', 'pickup'].includes(q.mode) || q.eligible !== true
        ? 'unverified_conditions'
        : !q.latest || q.total == null
          ? 'incomplete'
          : date(q.latest) > date(by)
            ? 'late'
            : null;
    if (reason) excluded.push({ id: q.id, reason });
    else accepted.push({ id: key(q.id), mode: q.mode, total: number(money(q.total)), latest: q.latest });
  }
  accepted.sort((a, b) => a.total - b.total || a.latest.localeCompare(b.latest));
  return { accepted, excluded, draftTariff: accepted[0]?.id ?? null };
}
