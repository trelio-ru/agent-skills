// Analyze normalized observations in memory. No provider requests or
// user files are needed to compare the rows after the agent has read them.
function invalid() {
  throw new TypeError('INVALID_OBSERVATIONS');
}
function key(v) {
  if (typeof v !== 'string' || !v.trim()) invalid();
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

export function analyze({ payments, documents }) {
  function identity(row) {
    const fields = [row.org, row.party, row.currency, row.basis, row.period];
    return fields.every((x) => typeof x === 'string' && x.trim()) ? JSON.stringify(fields) : null;
  }
  const docs = groups(documents, identity),
    paid = groups(payments, identity);
  for (const list of [documents, payments]) {
    if (new Set(list.map((r) => key(r.id))).size !== list.length) invalid();
  }
  const used = new Set();
  const rows = payments.map((p) => {
    const id = identity(p),
      matches = id ? (docs.get(id) ?? []) : [];
    const base = { payment: p.id, documents: matches.map((d) => d.id), advance: p.advance };
    // Equal amounts alone never bind unrelated obligations. Do not reuse a
    // combined act for each payment or choose between multiple corrections.
    if (
      !id ||
      p.advance == null ||
      matches.length > 1 ||
      paid.get(id).length > 1 ||
      !Number.isSafeInteger(p.amount) ||
      p.amount <= 0
    )
      return { ...base, state: 'ambiguous' };
    const [d] = matches;
    if (!d) return { ...base, state: p.advance ? 'advance' : 'not_found' };
    if (!['signed', 'pending'].includes(d.status) || !Number.isSafeInteger(d.amount) || d.amount <= 0)
      return { ...base, state: 'ambiguous' };
    used.add(d.id);
    const difference = p.amount - d.amount;
    return {
      ...base,
      difference,
      signature: d.status,
      state:
        d.status === 'pending'
          ? 'pending'
          : difference < 0
            ? 'partial_payment'
            : difference > 0
              ? 'partial_coverage'
              : 'matched',
    };
  });
  return { rows, unallocated: documents.map((d) => d.id).filter((id) => !used.has(id)) };
}
