// Analyze normalized observations in memory. No provider requests or
// user files are needed to compare the rows after the agent has read them.
function invalid() {
  throw new TypeError('INVALID_OBSERVATIONS');
}
function key(v) {
  if (typeof v !== 'string' || !v.trim()) invalid();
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

export function analyze({ model, color, by, orders, offers }) {
  const history = orders.filter((o) => o.model === key(model));
  const kept = history.filter((o) => o.status === 'kept');
  const sizes = new Set(kept.map((o) => o.size));
  // A second line with a pending return can change the answer even when one
  // size already shows "kept". Refuse to infer fit from a delivery alone.
  if (sizes.size !== 1 || !kept[0]?.size || history.some((o) => !['kept', 'returned'].includes(o.status))) {
    return { state: 'confirm_size', lines: history.map((o) => o.id) };
  }
  const size = kept[0].size;
  const matches = offers.filter(
    (o) =>
      o.model === model &&
      o.size === size &&
      o.color === key(color) &&
      o.available === true &&
      o.delivery &&
      date(o.delivery) <= date(by) &&
      money(o.price) >= 0,
  );
  return {
    state: 'compared',
    size,
    source: kept.map((o) => o.id),
    offers: matches.sort((a, b) => a.price - b.price).map((o) => o.id),
  };
}
