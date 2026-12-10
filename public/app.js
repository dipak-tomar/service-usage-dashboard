const $ = (sel) => document.querySelector(sel);
const form = $('#filters');

const pct = (x) => (x == null ? '—' : `${(x * 100).toFixed(2)}%`);
const ms = (x) => (x == null ? '—' : `${Math.round(x).toLocaleString()} ms`);
const usd = (x) => `$${Math.round(x).toLocaleString()}`;
const compact = (x) => new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(x);
const day = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v);
  }
  node.append(...children.filter((c) => c != null));
  return node;
}

// Small line chart. Gaps (null) break the line. The last 7 days are shaded.
function spark(series, key, fmt) {
  const W = 120, H = 28;
  const values = series.map((p) => p[key]);
  const known = values.filter((v) => v != null);
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'spark');
  svg.setAttribute('width', W);
  svg.setAttribute('height', H);
  svg.setAttribute('role', 'img');
  if (!known.length) { svg.setAttribute('aria-label', 'No data'); return svg; }

  // Scale from zero to at least twice the median, so normal day-to-day noise
  // stays small and only a real change makes the line climb.
  const sorted = [...known].sort((a, b) => a - b);
  const median = sorted[sorted.length >> 1];
  const lo = Math.min(...known), hi = Math.max(...known);
  const min = 0, max = Math.max(hi, median * 2);
  const x = (i) => (series.length === 1 ? W / 2 : (i / (series.length - 1)) * W);
  const y = (v) => (max === min ? H / 2 : H - ((v - min) / (max - min)) * H);

  if (series.length >= 14) {
    const r = document.createElementNS(svg.namespaceURI, 'rect');
    r.setAttribute('class', 'recent');
    r.setAttribute('x', x(series.length - 7));
    r.setAttribute('width', W - x(series.length - 7));
    r.setAttribute('y', -2);
    r.setAttribute('height', H + 4);
    svg.append(r);
  }
  let run = [];
  const flush = () => {
    if (run.length) {
      const line = document.createElementNS(svg.namespaceURI, 'polyline');
      line.setAttribute('points', run.join(' '));
      svg.append(line);
    }
    run = [];
  };
  values.forEach((v, i) => (v == null ? flush() : run.push(`${x(i).toFixed(1)},${y(v).toFixed(1)}`)));
  flush();

  const first = known[0], last = known.at(-1);
  svg.setAttribute('aria-label', `From ${fmt(first)} to ${fmt(last)}, low ${fmt(lo)}, high ${fmt(hi)}`);
  return svg;
}

function statusLabel(s) {
  return { worse: 'Getting worse', watch: 'Watch', ok: 'Steady' }[s] ?? 'Too few days';
}

function renderLead(data) {
  const lead = $('.lead');
  const worse = data.services.filter((s) => s.status === 'worse');
  const watch = data.services.filter((s) => s.status === 'watch');
  lead.classList.toggle('is-worse', worse.length > 0);

  if (!data.services.length) {
    $('#headline').textContent = 'Nothing to show for these filters.';
    $('#reason').textContent = 'Clear the search or widen the dates.';
  } else if (worse.length) {
    const names = worse.map((s) => s.service);
    $('#headline').textContent =
      names.length === 1 ? `${names[0]} is getting worse.` : `${names.length} services are getting worse: ${names.join(', ')}.`;
    const w = worse[0];
    const parts = worse.map((s) => (worse.length > 1 ? `${s.service}: ` : '') + s.reasons.join(', ')).join('. ');
    $('#reason').textContent = `Last ${w.recentDays} days compared with the ${w.priorDays} before: ${parts}.`;
  } else if (data.services.every((s) => s.status == null)) {
    $('#headline').textContent = 'Pick at least 14 days to see trends.';
    $('#reason').textContent = 'Trends compare the last 7 days with the days before them.';
  } else {
    $('#headline').textContent = 'Nothing is getting worse.';
    $('#reason').textContent = watch.length
      ? `Keep an eye on ${watch.map((s) => s.service).join(', ')}: ${watch.flatMap((s) => s.reasons).join('; ')}.`
      : 'Error rates and latency over the last 7 days are in line with the days before.';
  }
}

function renderNumbers(data) {
  $('#numbers').hidden = !data.services.length;
  const h = data.headline;
  const lastDay = data.range.to ? day(data.range.to) : '';
  const items = [
    ['Services getting worse', `${h.needAttention.length} of ${data.services.length}`, h.watch.length ? `${h.watch.length} to watch` : null],
    [`Error rate on ${lastDay}`, pct(h.errorRateLastDay), `${pct(h.errorRate)} across the range`],
    ['Cost per day', h.costPerDay == null ? '—' : usd(h.costPerDay), `${usd(h.cost)} in total`],
  ];
  $('#numbers').replaceChildren(
    ...items.map(([label, value, sub]) =>
      el('div', {}, el('dt', {}, label), el('dd', {}, value, sub ? el('small', {}, ` ${sub}`) : null)),
    ),
  );
}

function renderTable(data) {
  $('#rows').replaceChildren(
    ...data.services.map((s) =>
      el(
        'tr',
        { class: s.status ?? 'none' },
        el('td', {},
          el('button', { class: 'svc', type: 'button', title: `Show only ${s.service}`, onclick: () => setFilter('service', s.service) }, s.service),
          el('span', { class: 'region' }, s.region)),
        el('td', {}, el('span', { class: `status ${s.status ?? 'none'}`, title: s.reasons.join('; ') }, statusLabel(s.status))),
        el('td', { class: 'num' }, pct(s.errorRate)),
        el('td', {}, spark(s.series, 'errorRate', pct)),
        el('td', { class: 'num' }, ms(s.p95Latest), el('span', { class: 'region' }, `median ${ms(s.p95Median)}`)),
        el('td', {}, spark(s.series, 'p95_ms', ms)),
        el('td', { class: 'num' }, compact(s.requests)),
        el('td', { class: 'num' }, usd(s.cost)),
      ),
    ),
  );
  $('#empty').hidden = data.services.length > 0;
}

function renderNotes(issues) {
  const list = $('#notes');
  if (!issues.length) {
    list.replaceChildren(el('li', {}, el('span', { class: 'what' }, 'No problems in the data for this selection.')));
    return;
  }
  list.replaceChildren(
    ...issues.map((i) =>
      el('li', {},
        el('span', { class: 'when' }, [i.date && day(i.date), i.service].filter(Boolean).join(', ')),
        el('span', { class: 'what' }, i.detail, el('span', { class: 'did' }, `Action: ${i.action}`))),
    ),
  );
}

// Filters live in the URL so a view can be bookmarked or shared.
function currentFilters() {
  const params = new URLSearchParams();
  for (const [k, v] of new FormData(form)) if (v) params.set(k, v);
  return params;
}

function setFilter(name, value) {
  form.elements[name].value = value;
  load();
}

let controller;
async function load() {
  const params = currentFilters();
  history.replaceState(null, '', params.size ? `?${params}` : location.pathname);
  controller?.abort();
  controller = new AbortController();
  try {
    const res = await fetch(`/api/usage?${params}`, { signal: controller.signal });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
    $('#range').textContent = data.range.from ? `${day(data.range.from)} to ${day(data.range.to)} (${data.range.days} days)` : 'no days selected';
    renderLead(data);
    renderNumbers(data);
    renderTable(data);
    renderNotes(data.issues);
  } catch (err) {
    if (err.name === 'AbortError') return;
    $('#headline').textContent = 'Could not load the data.';
    $('#reason').textContent = `${err.message}. Check the filters, or that the server is running.`;
  }
}

async function init() {
  const { services } = await fetch('/api/services').then((r) => r.json());
  form.elements.service.append(...services.map((s) => el('option', { value: s }, s)));
  for (const [k, v] of new URLSearchParams(location.search)) if (form.elements[k]) form.elements[k].value = v;

  let timer;
  form.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(load, 200); });
  form.addEventListener('reset', () => setTimeout(load));
  form.addEventListener('submit', (e) => { e.preventDefault(); load(); });
  load();
}

init();
