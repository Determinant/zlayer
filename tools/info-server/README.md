# Info server

One Node service supplies the PWA with weather (`/info-server/api/weather/`) and FAA
notices (`/info-server/api/notams/`). For FAA chart and approach plate effective dates,
check the [separate chart feed](../../docs/data/chart-feed.md#date-discovery-and-selection)
and its `cycles.json`.

## Check the service

Open the [status page](https://zlayer.fly/info-server/healthz) or read the
[same snapshot as JSON](https://zlayer.fly/info-server/api). Neither request
contacts an upstream source. For a local server, set `origin=http://127.0.0.1:8787`.

```bash
origin=https://zlayer.fly
curl -fsS "$origin/info-server/api" | jq '.readiness | {ready, problems, warnings, notices}'
```

**Check `readiness.ready` first.** `ok` only tells you the process is alive.
A saved chart can still return HTTP 200 while its source is stale.

| What you see | Where to look |
| --- | --- |
| Needs attention | Start with `readiness.problems`. Every entry blocks readiness, even an overdue [NOTAM full sync](maintenance.md#notam-alerts). |
| Stale after a successful poll | Check [which timestamp expired](maintenance.md#freshness-limits) in `readiness.sources[product].freshness`. A recent poll can return an old analysis. |
| TFRs show Attention | Check `tfrs.error`, then [look up the failed notices](maintenance.md#tfr-alerts). |
| Ready with warnings | Read `readiness.warnings`. [Self-crossing G-AIRMET boundaries](maintenance.md#weather-failures) leave gaps on the map. If FAA validity dates disagree, neither interval is confirmed. |
| Partial source metadata | These NOTAM discrepancies affect no supported query. Check `notams.blockingRecords` separately. |

## Run locally

Use Node 24+ and Linux `flock` (util-linux). From the repository root with
dependencies installed, start the backend in one terminal and Vite in another.

```bash
npm run info:serve
```

```bash
INFO_API_ORIGIN=http://127.0.0.1:8787 npm run dev
```

Plain `npm run dev` proxies to `https://zlayer.fly`. The local backend starts
live weather and graphical TFR updates even with NMS disabled. Use
[isolated copies with updates off](deployment.md#release-and-rollback) for offline tests.

## Source and cache contract

The scheduler checks for due work every 30 seconds. Each source has its own
clock. Upstream backoff can delay any attempt. Reloading the PWA never forces
an FAA collection or a forecast build.

| Data | Normal update | What an HTTP read does |
| --- | --- | --- |
| FAA NMS | Deltas at least 3 min apart, full downloads at least 24 h apart | Queries the local dataset |
| Graphical TFRs | Index every 3 min, each XML detail due within 15 min of its own check | Reads the latest published snapshot |
| Latest METAR and TAF by ID | Separate full AWC files every minute | Selects requested stations from memory |
| Station history | Records changes in each accepted METAR or TAF index | Reads the past 24 h for one station and [fills collection gaps on demand](weather.md#station-history) |
| Direct METAR lookback, report area queries, airport stations | On demand, cached for 30 s for METAR, 60 s for TAF and 6 h for stations | Shares a cache fill on a miss |
| SIGMET, CWA, G-AIRMET | First two checked on the 30 s tick, G-AIRMET every minute | Can also fill a cold or expired cache |
| PIREPs, radar, storm motion | PIREPs and radar every minute, motion 2 min after a successful round | Reads saved reports, catalogs and scans |
| Progs, NDFD coverage, global pressure | Every 5 min | Reads published catalogs and files |
| Clouds, icing, winds | Next check 6 min after publication | Reads the last complete generation while its replacement builds |

The [weather cache](weather.md) defaults to 16 GiB and 5,000 entries in `.cache/weather`.
**Keep `.cache/notams` separate.** It holds the FAA request journals. Deleting
or rolling them back can block collection or lose track of quota already spent.

## NOTAM collection

NMS is off by default. [Configure credentials](deployment.md#faa-credentials)
for one environment and one collector. Check `/info-server/api/notams/healthz` for NMS
alone. Graphical TFRs use a separate FAA source, lock and journal.

| GET or HEAD under `/info-server/api/notams/` | Scope |
| --- | --- |
| [`airports?faaId=SFO&icaoId=KSFO`](../../src/layers/notams/collection.md#airport-query-contract) | Supply at least one airport identifier. |
| [`navaids?navaidId=SAU`](../../src/layers/notams/collection.md#navaid-query-contract) | Exact domestic affected station. Excludes airport filings and procedure dependencies. |
| [`regions?artccId=ZOA&firId=KZOA`](../../src/layers/notams/collection.md#regional-query-contract) | Supply either or both filing locations. Results combine both sets. FIR-only coverage is incomplete. |
| [`tfrs`](../../src/layers/notams/README.md#persistent-tfr-chart) | National graphical snapshot with boundaries, schedules, text and any unresolved details. |

The first three return 503 when NMS is disabled, misconfigured or still
building its first complete baseline. TFRs return 503 until the first snapshot.
For retained data, read the timestamps, continuity and issues even on a 200.
Filing location alone cannot establish whether a notice applies to a flight.

## Deployment

Forward both API prefixes to the private listener. Follow the
[installation and handoff guide](deployment.md) before changing owners.

Run the [artifact probe](deployment.md#deployment-readiness) on the candidate
and again through the PWA's public HTTPS origin. Use the actual NMS mode
(`disabled`, `staging` or `production`). The probe reads the same routes as the
PWA and can trigger weather cache fills.

```bash
npm run info:build
node tools/info-server/dist/check-info-api.js http://127.0.0.1:8787 disabled
```

For a failed check, use the [diagnostic guide](maintenance.md#health-and-diagnostics)
or [replay saved inputs offline](maintenance.md#focused-qualification).
