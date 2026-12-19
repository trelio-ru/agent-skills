// Analyze normalized observations in memory. No provider requests or
// user files are needed to compare the rows after the agent has read them.
function invalid() {
  throw new TypeError('INVALID_OBSERVATIONS');
}
function number(v) {
  if (!Number.isFinite(v) || v < 0) invalid();
  return v;
}

export function analyze({ start, deadline, routes }) {
  const ranked = routes.map(({ id, stops }) => {
    let clock = number(start);
    const schedule = [];
    // Waiting for the next opening counts toward the deadline. Service must
    // fit entirely inside a single interval, even across a lunch break.
    if (!stops.length) invalid();
    for (const stop of stops) {
      if (!Array.isArray(stop.windows) || !stop.windows.length || stop.travel == null || stop.stay == null)
        return { id, blocked: stop.id, reason: 'missing_data', schedule };
      const arrival = clock + number(stop.travel);
      const from = Math.min(
        ...stop.windows.map(([a, b]) => {
          const begin = Math.max(arrival, number(a));
          return begin + number(stop.stay) <= number(b) ? begin : Infinity;
        }),
      );
      if (!Number.isFinite(from)) return { id, blocked: stop.id, reason: 'closed', schedule };
      clock = from + stop.stay;
      schedule.push({ id: stop.id, travel: stop.travel, arrival, wait: from - arrival, departure: clock });
      if (clock > number(deadline))
        return { id, blocked: stop.id, reason: 'late', lateBy: clock - deadline, schedule };
    }
    return { id, schedule, slack: deadline - clock };
  });
  return {
    options: ranked.filter((r) => !r.reason).sort((a, b) => b.slack - a.slack),
    blocked: ranked.filter((r) => r.reason),
  };
}
