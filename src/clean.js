// Turns the raw usage rows into rows the dashboard can trust, and records
// every change it made so the page (and the README) can say what happened.

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const METRICS = ['requests', 'errors', 'p95_ms', 'cost_usd'];
const LABEL = { requests: 'requests', errors: 'errors', p95_ms: 'p95 latency', cost_usd: 'cost' };

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

function median(values) {
  const v = values.filter(isNum).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = v.length >> 1;
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

// True when `value` is within `tolerance` (0.3 = ±30%) of `typical`.
function near(value, typical, tolerance = 0.3) {
  if (!isNum(value) || !isNum(typical) || typical === 0) return false;
  return Math.abs(value - typical) / typical <= tolerance;
}

export function cleanUsage(raw) {
  if (!Array.isArray(raw)) throw new TypeError('usage data must be an array');
  const issues = [];
  const note = (type, row, detail, action) =>
    issues.push({ type, date: row?.date ?? null, service: row?.service ?? null, detail, action });

  // 1. Shape checks: drop rows we cannot place on the chart at all.
  const shaped = [];
  for (const row of raw) {
    if (!row || typeof row !== 'object' || !DATE_RE.test(row.date) || typeof row.service !== 'string' || !row.service.trim()) {
      note('invalid_row', row, `Row has no usable date or service: ${JSON.stringify(row)}`, 'dropped');
      continue;
    }
    shaped.push({ ...row, rawService: row.service, service: row.service.trim().toLowerCase() });
  }

  // 2. Metric checks: bad values become null so they are left out of sums
  //    and averages, but the rest of the row still counts.
  for (const row of shaped) {
    for (const key of METRICS) {
      const v = row[key];
      if (v === null || v === undefined) {
        row[key] = null;
        note('missing_value', row, `${LABEL[key]} is missing`, `left out of ${LABEL[key]} figures`);
      } else if (!isNum(v)) {
        row[key] = null;
        note('invalid_value', row, `${LABEL[key]} is not a number (${JSON.stringify(v)})`, `left out of ${LABEL[key]} figures`);
      } else if (v < 0) {
        row[key] = null;
        note('negative_value', row, `${LABEL[key]} is negative (${v})`, `left out of ${LABEL[key]} figures`);
      }
    }
    if (isNum(row.errors) && isNum(row.requests) && row.errors > row.requests) {
      note('invalid_value', row, `errors (${row.errors}) exceed requests (${row.requests})`, 'errors left out');
      row.errors = null;
    }
  }

  // 3. Exact duplicates (same values after normalising the name): keep one.
  const seen = new Set();
  const unique = [];
  for (const row of shaped) {
    const key = JSON.stringify([row.date, row.service, row.region, ...METRICS.map((k) => row[k])]);
    if (seen.has(key)) {
      note('duplicate', row, 'Exact duplicate of another row', 'dropped');
      continue;
    }
    seen.add(key);
    unique.push(row);
  }

  // The usual spelling of each service is its most common raw spelling.
  const spellings = {};
  for (const row of unique) {
    const s = (spellings[row.service] ??= {});
    s[row.rawService] = (s[row.rawService] ?? 0) + 1;
  }
  const canonical = Object.fromEntries(
    Object.entries(spellings).map(([svc, counts]) => [svc, Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0]]),
  );
  const isOddSpelling = (row) => row.rawService !== canonical[row.service];

  // 4. Two different rows for the same service and day. Keep the one with the
  //    usual spelling. Try to give the other one to the service that is missing
  //    that day, but only if its numbers look like that service's.
  const byKey = new Map();
  for (const row of unique) {
    const key = `${row.date}|${row.service}`;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(row);
  }
  const services = Object.keys(canonical);
  const dates = [...new Set(unique.map((r) => r.date))].sort();
  const profile = Object.fromEntries(
    services.map((svc) => {
      const rows = unique.filter((r) => r.service === svc && !isOddSpelling(r));
      return [svc, { region: rows[0]?.region, requests: median(rows.map((r) => r.requests)), p95_ms: median(rows.map((r) => r.p95_ms)) }];
    }),
  );

  const kept = [];
  for (const group of byKey.values()) {
    if (group.length === 1) {
      const [row] = group;
      if (isOddSpelling(row)) note('renamed', row, `Service written as "${row.rawService}"`, `counted as ${row.service}`);
      kept.push(row);
      continue;
    }
    const ordered = [...group].sort((a, b) => Number(isOddSpelling(a)) - Number(isOddSpelling(b)));
    kept.push(ordered[0]);
    for (const extra of ordered.slice(1)) {
      const taken = new Set(kept.concat(unique).filter((r) => r.date === extra.date).map((r) => r.service));
      const candidates = services.filter((svc) => {
        const p = profile[svc];
        return !taken.has(svc) && p.region === extra.region && near(extra.requests, p.requests) && near(extra.p95_ms, p.p95_ms);
      });
      if (candidates.length === 1) {
        const target = candidates[0];
        note(
          'relabelled',
          extra,
          `A second ${extra.service} row for this day, written "${extra.rawService}". ${target} has no row that day, and the numbers match ${target}'s usual traffic and latency`,
          `counted as ${target}`,
        );
        kept.push({ ...extra, service: target });
        taken.add(target);
      } else {
        note('conflict', extra, `A second, different ${extra.service} row for this day, written "${extra.rawService}"`, 'dropped');
      }
    }
  }

  // 5. Gaps that are still left.
  const have = new Set(kept.map((r) => `${r.date}|${r.service}`));
  for (const svc of services) {
    for (const date of dates) {
      if (!have.has(`${date}|${svc}`)) note('gap', { date, service: svc }, 'No data for this day', 'shown as a gap');
    }
  }

  const rows = kept
    .map(({ rawService, ...row }) => row)
    .sort((a, b) => a.date.localeCompare(b.date) || a.service.localeCompare(b.service));
  issues.sort((a, b) => String(a.date).localeCompare(String(b.date)));
  return { rows, issues, services: services.sort(), dates };
}
