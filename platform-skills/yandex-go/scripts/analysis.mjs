// Analyze normalized observations in memory. No provider requests or
// user files are needed to compare the rows after the agent has read them.
function invalid() {
  throw new TypeError('INVALID_OBSERVATIONS');
}
function key(v) {
  if (typeof v !== 'string' || !v.trim()) invalid();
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
function groups(rows, identity) {
  const index = new Map();
  for (const row of rows) {
    const id = identity(row);
    if (!index.has(id)) index.set(id, []);
    index.get(id).push(row);
  }
  return index;
}

export function analyze({ trips }) {
  const rows = [],
    disputed = [],
    missing = [];
  let total = 0,
    documented = 0;
  // A single receipt attached under two trip IDs could otherwise be
  // counted twice even when both amounts happen to agree.
  const owners = groups(
    trips.filter((t) => t.receipt),
    (t) => key(t.receipt),
  );
  const disputedReceipts = new Set(
    [...owners].filter(([, items]) => new Set(items.map((t) => t.id)).size > 1).map(([ref]) => ref),
  );
  for (const [id, versions] of groups(trips, (t) => key(t.id))) {
    const t = versions[0];
    const fields = ['date', 'route', 'status', 'charge', 'refund', 'business'];
    const receipts = new Set(versions.map((r) => r.receipt).filter(Boolean));
    // Multiple exports can supply the same ride and one missing receipt.
    // Conflicting amounts cannot be resolved by taking the newest file.
    if (
      versions.some((v) => fields.some((k) => v[k] !== t[k])) ||
      receipts.size > 1 ||
      [...receipts].some((r) => disputedReceipts.has(r)) ||
      !['completed', 'cancelled'].includes(t.status) ||
      t.business !== true ||
      !t.date ||
      !t.route ||
      !Number.isSafeInteger(t.charge) ||
      !Number.isSafeInteger(t.refund) ||
      t.charge < 0 ||
      t.refund < 0 ||
      t.refund > t.charge
    ) {
      disputed.push(id);
      continue;
    }
    const net = t.charge - t.refund;
    const receipt = receipts.values().next().value ?? null;
    if (net && !receipt) missing.push(id);
    if (receipt) documented += net;
    total += net;
    rows.push({ id, date: date(t.date), route: t.route, status: t.status, net, receipt });
  }
  return { rows: rows.sort((a, b) => a.date.localeCompare(b.date)), total, documented, disputed, missing };
}
