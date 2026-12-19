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

export function analyze({ previous, current }) {
  if (key(previous.account) !== key(current.account) || key(previous.period) === key(current.period))
    invalid();
  const index = (bill) => {
    const result = new Map();
    for (const line of bill.lines) {
      if (result.has(key(line.id))) invalid();
      money(line.amount);
      result.set(line.id, line);
    }
    return result;
  };
  const a = index(previous),
    b = index(current);
  const delta = money(current.total) - money(previous.total);
  const lines = [];
  let residual = delta;
  for (const id of new Set([...a.keys(), ...b.keys()])) {
    const old = a.get(id),
      next = b.get(id);
    const change = (next?.amount ?? 0) - (old?.amount ?? 0);
    // Preserve the unexplained part when only one determinant is visible.
    // A new service has no base tariff and must stay outside the price index.
    const effects = {};
    if (old && next) {
      if ([old.rate, next.rate, old.quantity].every(Number.isFinite))
        effects.tariff = Math.round((next.rate - old.rate) * old.quantity);
      if ([old.quantity, next.quantity, next.rate].every(Number.isFinite))
        effects.volume = Math.round((next.quantity - old.quantity) * next.rate);
      for (const k of ['adjustment', 'other']) {
        if ([old[k], next[k]].every(Number.isSafeInteger)) effects[k] = next[k] - old[k];
      }
    } else effects.composition = change;
    const explained = Object.values(effects).reduce((x, y) => x + y, 0);
    residual -= explained;
    lines.push({ id, change, effects, residual: change - explained });
  }
  return { delta, lines, residual, outsideLines: delta - lines.reduce((sum, r) => sum + r.change, 0) };
}
