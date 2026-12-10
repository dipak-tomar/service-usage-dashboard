import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanUsage } from './src/clean.js';
import { filterRows, summarise } from './src/stats.js';

const root = fileURLToPath(new URL('.', import.meta.url));
const dataFile = process.env.DATA_FILE ?? join(root, 'data', 'service-usage.json');
const port = Number(process.env.PORT ?? 3000);

const { rows, issues, services } = cleanUsage(JSON.parse(await readFile(dataFile, 'utf8')));

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

function send(res, status, body, type = 'application/json') {
  res.writeHead(status, { 'content-type': `${type}; charset=utf-8` });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
}

// Reads ?service=&from=&to=&q= and rejects anything we can't use.
function readFilters(params) {
  const f = {
    service: params.get('service') || undefined,
    from: params.get('from') || undefined,
    to: params.get('to') || undefined,
    q: params.get('q') || undefined,
  };
  if (f.service && !services.includes(f.service)) return { error: `unknown service "${f.service}"` };
  for (const k of ['from', 'to']) if (f[k] && !DATE_RE.test(f[k])) return { error: `${k} must be YYYY-MM-DD` };
  if (f.from && f.to && f.from > f.to) return { error: 'from is after to' };
  return { filters: f };
}

export const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname === '/api/services') return send(res, 200, { services });
    if (url.pathname === '/api/issues') return send(res, 200, { issues });
    if (url.pathname === '/api/usage') {
      const { filters, error } = readFilters(url.searchParams);
      if (error) return send(res, 400, { error });
      const filtered = filterRows(rows, filters);
      // Issues shown alongside are the ones inside the current selection.
      const shown = new Set(filtered.map((r) => r.service));
      const relevant = issues.filter(
        (i) =>
          shown.has(i.service) &&
          (!filters.from || i.date >= filters.from) &&
          (!filters.to || i.date <= filters.to),
      );
      return send(res, 200, { filters, ...summarise(filtered), issues: relevant, rows: filtered });
    }

    // Static files from public/.
    const path = normalize(url.pathname === '/' ? '/index.html' : url.pathname);
    if (path.includes('..')) return send(res, 400, 'bad path', 'text/plain');
    const file = join(root, 'public', path);
    const body = await readFile(file).catch(() => null);
    if (!body) return send(res, 404, 'not found', 'text/plain');
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
    res.end(body);
  } catch (err) {
    console.error(err);
    send(res, 500, { error: 'internal error' });
  }
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  server.listen(port, () => {
    console.log(`Dashboard on http://localhost:${port}  (${rows.length} rows, ${issues.length} data issues handled)`);
  });
}
