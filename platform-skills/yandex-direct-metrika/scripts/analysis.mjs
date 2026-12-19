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
function groups(rows, identity) {
  const index = new Map();
  for (const row of rows) {
    const id = identity(row);
    if (!index.has(id)) index.set(id, []);
    index.get(id).push(row);
  }
  return index;
}

export function analyze({ period, model, spend, leads, orders }) {
  const index = new Map(),
    byLead = new Map(),
    unmatched = { spend: [], leads: [], orders: [] };
  const pair = (r) => (r.campaign && r.query ? JSON.stringify([key(r.campaign), key(r.query)]) : null);
  // Cost belongs to the query, so joining a flat row per order first would
  // multiply spend when one lead has several purchases.
  for (const s of spend) {
    const k = pair(s);
    if (!k) {
      unmatched.spend.push(s);
      continue;
    }
    if (index.has(k)) invalid();
    index.set(k, {
      campaign: s.campaign,
      query: s.query,
      cost: number(money(s.cost)),
      goals: number(money(s.goals)),
      leads: 0,
      paid: 0,
      revenue: 0,
    });
  }
  for (const [id, versions] of groups(leads, (l) => key(l.id))) {
    const keys = new Set(versions.map(pair)),
      row = index.get(pair(versions[0]));
    if (keys.size !== 1 || !row) {
      unmatched.leads.push(id);
      continue;
    }
    row.leads++;
    byLead.set(id, row);
  }
  for (const [id, versions] of groups(orders, (o) => key(o.id))) {
    const o = versions[0],
      row = byLead.get(o.lead);
    if (
      !row ||
      typeof o.paid !== 'boolean' ||
      versions.some((v) => v.paid !== o.paid || v.lead !== o.lead || v.revenue !== o.revenue) ||
      (o.paid && !Number.isSafeInteger(o.revenue))
    ) {
      unmatched.orders.push(id);
      continue;
    }
    if (o.paid) {
      row.paid++;
      row.revenue += o.revenue;
    }
  }
  const rows = [...index.values()].map((r) => ({ ...r, cpa: r.paid ? Math.round(r.cost / r.paid) : null }));
  return { period: key(period), model: key(model), rows, unmatched };
}
