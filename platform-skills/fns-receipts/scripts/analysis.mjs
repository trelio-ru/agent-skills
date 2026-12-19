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

export function analyze({ before, after }) {
  const units = new Map([
    ['g', ['kg', 1000]],
    ['kg', ['kg', 1]],
    ['ml', ['l', 1000]],
    ['l', ['l', 1]],
    ['pc', ['pc', 1]],
  ]);
  const seen = new Set(),
    unmatched = [];
  function period(rows) {
    const items = new Map(),
      stores = new Map(),
      categories = new Map();
    let total = 0;
    for (const row of rows) {
      if (seen.has(key(row.id)) || typeof row.refund !== 'boolean') invalid();
      seen.add(row.id);
      const sign = row.refund ? -1 : 1;
      const value = sign * number(money(row.amount));
      total += value;
      for (const [index, name] of [
        [stores, row.store],
        [categories, row.category],
      ]) {
        index.set(key(name), (index.get(name) ?? 0) + value);
      }
      const unit = units.get(row.unit);
      if (!unit || !row.sku || !row.size || !row.packs) {
        unmatched.push(row.id);
        continue;
      }
      const id = JSON.stringify([key(row.sku), unit[0]]);
      const item = items.get(id) ?? { sku: row.sku, unit: unit[0], amount: 0, qty: 0, refs: [] };
      item.amount += value;
      item.qty += (sign * number(row.packs) * number(row.size)) / unit[1];
      item.refs.push(row.id);
      items.set(id, item);
    }
    return {
      items,
      totals: { total, stores: Object.fromEntries(stores), categories: Object.fromEntries(categories) },
    };
  }
  const a = period(before),
    b = period(after),
    products = [];
  let price = 0,
    volume = 0,
    composition = 0,
    base = 0;
  for (const id of new Set([...a.items.keys(), ...b.items.keys()])) {
    const old = a.items.get(id),
      next = b.items.get(id);
    const delta = (next?.amount ?? 0) - (old?.amount ?? 0);
    // A net return may belong to an earlier purchase. Its negative quantity
    // cannot establish a comparable unit price for this reporting period.
    if ([old, next].some((x) => x && (x.qty <= 0 || x.amount < 0))) {
      unmatched.push(...(old?.refs ?? []), ...(next?.refs ?? []));
      continue;
    }
    if (!old || !next) {
      composition += delta;
      products.push({ old, next, composition: delta });
      continue;
    }
    const was = old.amount / old.qty,
      now = next.amount / next.qty;
    const effect = Math.round((now - was) * old.qty);
    // Round once per product. Assign the remaining cents to quantity so
    // subtotals always reconcile to the exact receipt amounts.
    price += effect;
    volume += delta - effect;
    base += old.amount;
    products.push({ old, next, was, now, price: effect, volume: delta - effect });
  }
  const delta = b.totals.total - a.totals.total;
  return {
    before: a.totals,
    after: b.totals,
    products,
    price,
    volume,
    composition,
    pricePercent: base ? (100 * price) / base : null,
    delta,
    residual: delta - price - volume - composition,
    unmatched,
  };
}
