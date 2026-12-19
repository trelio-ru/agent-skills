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

export function analyze({ anchors, before, photos }) {
  const required = new Set(anchors.map(key));
  const candidates = [],
    uncertain = [],
    later = [];
  for (const p of photos) {
    const matches = [...new Set(p.landmarks)].filter((a) => required.has(a));
    const item = { id: key(p.id), taken: p.taken, stage: p.stage, matches };
    // Missing capture metadata must not inherit an upload or export date.
    // Repeated labels on one photo still count as a single landmark.
    if (p.taken && before && date(p.taken) >= date(before)) later.push(item.id);
    else if (!p.taken || matches.length < 2 || p.conflict !== false) uncertain.push(item);
    else {
      date(p.taken);
      candidates.push(item);
    }
  }
  return { candidates: candidates.sort((a, b) => a.taken.localeCompare(b.taken)), uncertain, later };
}
