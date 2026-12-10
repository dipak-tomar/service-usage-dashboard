import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cleanUsage } from '../src/clean.js';
import { trend } from '../src/stats.js';

const row = (date, service, extra = {}) => ({
  date, service, region: 'ap-south-1', requests: 1000, errors: 10, p95_ms: 100, cost_usd: 5, ...extra,
});

test('drops exact duplicates', () => {
  const { rows, issues } = cleanUsage([row('2026-10-01', 'a'), row('2026-10-01', 'a')]);
  assert.equal(rows.length, 1);
  assert.equal(issues.filter((i) => i.type === 'duplicate').length, 1);
});

test('negative and missing values are left out, the row is kept', () => {
  const { rows, issues } = cleanUsage([
    row('2026-10-01', 'a', { cost_usd: -5 }),
    row('2026-10-02', 'a', { p95_ms: null }),
  ]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].cost_usd, null);
  assert.equal(rows[1].p95_ms, null);
  assert.deepEqual(issues.map((i) => i.type).sort(), ['missing_value', 'negative_value']);
});

test('odd spelling on its own is merged into the usual name', () => {
  const { rows } = cleanUsage([row('2026-10-01', 'auth'), row('2026-10-02', 'auth'), row('2026-10-03', 'Auth')]);
  assert.deepEqual([...new Set(rows.map((r) => r.service))], ['auth']);
  assert.equal(rows.length, 3);
});

test('a clashing row is moved only to a missing service it looks like', () => {
  const days = ['2026-10-01', '2026-10-02', '2026-10-03'];
  const raw = [
    ...days.map((d) => row(d, 'small', { requests: 100, p95_ms: 200 })),
    ...days.slice(0, 2).map((d) => row(d, 'big', { requests: 9000, p95_ms: 40 })),
    row('2026-10-03', 'Small', { requests: 9100, p95_ms: 41 }), // big's numbers, wrong name
  ];
  const { rows, issues } = cleanUsage(raw);
  assert.equal(rows.filter((r) => r.service === 'small').length, 3);
  assert.equal(rows.filter((r) => r.service === 'big').length, 3);
  assert.equal(issues.find((i) => i.type === 'relabelled').action, 'counted as big');
});

test('a clashing row that matches nobody is dropped, not guessed', () => {
  const raw = [row('2026-10-01', 'a'), row('2026-10-01', 'A', { requests: 50000 })];
  const { rows, issues } = cleanUsage(raw);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].requests, 1000);
  assert.ok(issues.some((i) => i.type === 'conflict'));
});

test('real data: 8 services x 30 days, every rough edge accounted for', () => {
  const raw = JSON.parse(readFileSync(new URL('../data/service-usage.json', import.meta.url)));
  const { rows, issues, services } = cleanUsage(raw);
  assert.equal(services.length, 8);
  assert.equal(rows.length, 240);
  for (const s of services) assert.equal(rows.filter((r) => r.service === s).length, 30, s);
  const types = issues.map((i) => i.type).sort();
  assert.deepEqual(types, ['duplicate', 'missing_value', 'missing_value', 'negative_value', 'relabelled']);
  assert.equal(issues.find((i) => i.type === 'relabelled').action, 'counted as web-gateway');
});

test('trend flags a service that is getting worse and leaves steady ones alone', () => {
  const days = Array.from({ length: 20 }, (_, i) => `2026-10-${String(i + 1).padStart(2, '0')}`);
  const steady = days.map((d) => row(d, 's'));
  const worse = days.map((d, i) => row(d, 'w', i >= 13 ? { errors: 40, p95_ms: 400 } : {}));
  assert.equal(trend(steady).status, 'ok');
  assert.equal(trend(worse).status, 'worse');
  assert.equal(trend(steady.slice(0, 5)).status, null);
});
