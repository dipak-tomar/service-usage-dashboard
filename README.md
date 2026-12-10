# Service usage dashboard

The page an operations lead opens first thing in the morning: which service needs attention today, and why.

Built on 30 days of usage data for 8 services (`data/service-usage.json`).

## Run it

```sh
npm start        # http://localhost:3000  (PORT=4000 npm start to change port)
npm test         # 7 tests, using Node's built-in test runner
```

You need Node 20 or newer. There are no dependencies, so there's nothing to install and no build step.

## What the page shows

1. **One sentence at the top saying what changed.** With all 30 days selected, it reads *"search is getting worse"*: over the last 7 days compared with the 23 before, its error rate went from 0.69% to 2.70% and its p95 latency from 253 ms to 1,102 ms. Every other service is steady.
2. **Three numbers to act on:** how many services are getting worse, the latest day's error rate against the rate across the whole range, and cost per day.
3. **A table of services, worst first.** Each row has error-rate and latency lines, with the last 7 days shaded. The latency column shows the latest day (with the median underneath), so a spike isn't hidden by a month of normal days. Clicking a service name filters the page to it.
4. **Data notes:** every problem found in the source data, and what the dashboard did about it.

Filters: service, date range and search (by service or region). Filters are kept in the URL, so a view can be bookmarked or shared.

### How "getting worse" is decided

For each service, the last 7 days are compared with the days before them:

- **Getting worse:** error rate, or median p95 latency, is at least **1.5×** the earlier level.
- **Watch:** at least **1.15×**.
- Ranges under 14 days don't get a trend, because there's too little history to compare. The page says so instead of guessing.

## Problems in the data, and what I did

The file has 241 rows, not the 240 you'd expect from 8 services × 30 days. After cleaning there are 240 rows, one per service per day, with no gaps.

| Problem | Row | What the dashboard does |
|---|---|---|
| Exact duplicate | payments-api, 12 Oct | Keeps one copy |
| Row under the wrong name | `"Payments-API"`, 19 Oct | Counts it as **web-gateway** (see below) |
| Negative cost (`-130.28`) | search, 9 Oct | Leaves it out of cost totals; keeps the row's other numbers |
| Missing p95 latency (`null`) | media-resize 5 Oct, auth-api 15 Oct | Leaves it out of latency figures; the line chart shows a gap |

**The mislabelled row.** The obvious fix is to lowercase `"Payments-API"` into `payments-api`. But payments-api already has a row for 19 Oct, and web-gateway is the one service with no row that day. This row's numbers (588k requests, 46 ms p95) match web-gateway's usual profile (about 620k requests, 45 ms), not payments-api's (about 93k requests, 180 ms). Merging it into payments-api would have made it look 18% worse over the last week (error rate 0.35% → 0.41%), enough to get a "watch" flag. With the row correctly placed, payments-api is flat (0.41% → 0.41%).

This is an inference, so the code only moves a row when all of these hold:
- it clashes with another row for the same service and day;
- exactly one service is missing that day and shares its region;
- its requests and latency are within 30% of that service's medians.

Otherwise the row is dropped and listed in the data notes. Both cases are covered by tests.

**The negative cost.** It's probably a sign typo (search's usual cost is about $121 a day), but I left it out rather than flipping the sign, because a guess would end up in the totals without anyone seeing it.

The cleaning code also handles problems this file doesn't have, such as service names that differ only in capitals or spaces, non-numeric values, errors greater than requests, and days with no row (gaps).

## How it's built

```
server.js         API and static files (node:http only)
src/clean.js      turns raw rows into trusted rows, and records every change
src/stats.js      headline numbers, per-service figures, the trend check
public/           one HTML page, plain JS, hand-drawn SVG sparklines
test/             cleaning rules, the real file, and the trend check
```

API:

- `GET /api/usage?service=&from=YYYY-MM-DD&to=YYYY-MM-DD&q=` returns the headline numbers, per-service figures, the data notes for the selection, and the cleaned rows. Bad input (an unknown service, a malformed date, a start date after the end date) gets a `400` with a message.
- `GET /api/services` lists the services.
- `GET /api/issues` lists every data note.

Data is cleaned once, when the server starts. With one file this size, a database or cache would only add moving parts.

## Choices I made

- **No framework.** "One command" and "can we follow it" mattered more than tooling. The whole app, page included, is about 700 lines.
- **No region filter.** Each service runs in exactly one region, so a region filter would just be a second service filter. Search matches regions instead.
- **Fixed thresholds** (1.5× and 1.15×) because they're easy to explain to the person reading the page. See below for what I'd do instead.

## What I'd change with more time

Compare each service against **its own normal day-to-day variation** rather than a fixed 1.5×. For example, flag a day that sits more than 3 standard deviations outside the service's trailing 14 days. reports runs at about 1% errors and media-resize swings a lot from day to day, so a single cut-off is too sensitive for some services and too slow for others. That change would also let the page say **when** a problem started (search began to climb on 21 Oct), not only that it's happening.
