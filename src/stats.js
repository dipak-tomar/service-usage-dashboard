// Figures the page shows. Everything here works on cleaned rows only.

const sum = (rows, key) => rows.reduce((s, r) => s + (r[key] ?? 0), 0);

// Error rate over the rows that have both numbers.
function errorRate(rows) {
  const ok = rows.filter((r) => r.requests != null && r.errors != null);
  const req = sum(ok, 'requests');
  return req ? sum(ok, 'errors') / req : null;
}

function median(values) {
  const v = values.filter((x) => x != null).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = v.length >> 1;
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

const RECENT_DAYS = 7;

// Compare the last 7 days with the days before them.
// "worse"  : error rate or p95 at least 1.5x the earlier level
// "watch"  : at least 1.15x
// "ok"     : otherwise; null when there is too little history to say
export function trend(rows) {
  const dates = [...new Set(rows.map((r) => r.date))].sort();
  if (dates.length < RECENT_DAYS * 2) return { status: null, reasons: [], recentDays: null, priorDays: null };
  const cutoff = dates[dates.length - RECENT_DAYS];
  const recent = rows.filter((r) => r.date >= cutoff);
  const before = rows.filter((r) => r.date < cutoff);

  const checks = [
    { label: 'error rate', then: errorRate(before), now: errorRate(recent), fmt: (x) => `${(x * 100).toFixed(2)}%` },
    { label: 'p95 latency', then: median(before.map((r) => r.p95_ms)), now: median(recent.map((r) => r.p95_ms)), fmt: (x) => `${Math.round(x)} ms` },
  ];
  let status = 'ok';
  const reasons = [];
  for (const c of checks) {
    if (c.then == null || c.now == null || c.then === 0) continue;
    const ratio = c.now / c.then;
    const level = ratio >= 1.5 ? 'worse' : ratio >= 1.15 ? 'watch' : 'ok';
    if (level !== 'ok') reasons.push(`${c.label} ${c.fmt(c.then)} → ${c.fmt(c.now)}`);
    if (level === 'worse' || (level === 'watch' && status === 'ok')) status = level;
  }
  return { status, reasons, recentDays: RECENT_DAYS, priorDays: dates.length - RECENT_DAYS };
}

export function filterRows(rows, { service, from, to, q } = {}) {
  const needle = q?.trim().toLowerCase();
  return rows.filter(
    (r) =>
      (!service || r.service === service) &&
      (!from || r.date >= from) &&
      (!to || r.date <= to) &&
      (!needle || r.service.includes(needle) || r.region.toLowerCase().includes(needle)),
  );
}

export function summarise(rows) {
  const dates = [...new Set(rows.map((r) => r.date))].sort();
  const services = [...new Set(rows.map((r) => r.service))].sort();

  const perService = services.map((service) => {
    const own = rows.filter((r) => r.service === service);
    const latest = own.at(-1);
    return {
      service,
      region: own[0].region,
      days: own.length,
      requests: sum(own, 'requests'),
      errorRate: errorRate(own),
      p95Median: median(own.map((r) => r.p95_ms)),
      p95Latest: latest?.p95_ms ?? null,
      cost: sum(own, 'cost_usd'),
      ...trend(own),
      series: own.map((r) => ({
        date: r.date,
        errorRate: r.requests && r.errors != null ? r.errors / r.requests : null,
        p95_ms: r.p95_ms,
        requests: r.requests,
      })),
    };
  });

  const rank = { worse: 0, watch: 1, ok: 2, null: 3 };
  perService.sort((a, b) => rank[a.status] - rank[b.status] || (b.errorRate ?? 0) - (a.errorRate ?? 0));

  const lastDay = dates.at(-1);
  const lastDayRows = rows.filter((r) => r.date === lastDay);
  return {
    range: { from: dates[0] ?? null, to: lastDay ?? null, days: dates.length },
    headline: {
      needAttention: perService.filter((s) => s.status === 'worse').map((s) => s.service),
      watch: perService.filter((s) => s.status === 'watch').map((s) => s.service),
      errorRate: errorRate(rows),
      errorRateLastDay: errorRate(lastDayRows),
      cost: sum(rows, 'cost_usd'),
      costPerDay: dates.length ? sum(rows, 'cost_usd') / dates.length : null,
      requests: sum(rows, 'requests'),
    },
    services: perService,
  };
}
