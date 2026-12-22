# Deploying the info server

[Install](#service-installation) · [Configure FAA access](#faa-credentials) ·
[Switch releases](#release-and-rollback) · [Check the API](#deployment-readiness)

Run one collector behind the app's HTTPS reverse proxy. Keep hostnames,
accounts, secrets, build receipts and rollout records in
[private operations](../../docs/development/deployment.md#public-configuration-and-private-operations).
Deploy only the compiled bundle and private qualification evidence. Never
publish server revisions or implementation archives.

## Service installation

For an existing installation, read [release and rollback](#release-and-rollback)
before starting a replacement. For a new service, choose systemd or Docker.
Both need persistent storage, Linux `flock` and time to prepare the first
complete forecast before opening public traffic.

### systemd

Build from the repository root.

```bash
npm ci
npm run info:build
```

Install Node 24 at `/opt/zlayer-info/node` or adjust the [unit](zlayer-info.service).
Copy **all** of `tools/info-server/dist/` to `/opt/zlayer-info/releases/<release>/`.
Atomically point `/opt/zlayer-info/current` at it. Keep previous releases.
[build.mjs](build.mjs) bundles `main.js`, reusable `server.js`, workers,
shared modules, licenses, metadata, the probe and replay tools. Production
needs no npm install. Configure the environment before starting the unit.

```bash
sudo install -m 644 tools/info-server/zlayer-info.service /etc/systemd/system/zlayer-info.service
sudo systemctl daemon-reload
sudo systemctl enable --now zlayer-info
curl --fail http://127.0.0.1:8787/info-server/healthz
```

The dynamic unprivileged service starts at boot after networking. Listener
failure stops background work and exits unsuccessfully. The unit retries
every five seconds without a start limit. It lowers CPU and I/O priority and
caps the service at four CPUs and 4 GiB.

### Docker

Build from the repository root. Whenever [bundle inputs](build.mjs) change,
verify the [Dockerfile](Dockerfile) and restricted [.dockerignore](../../.dockerignore)
include the probe and all replay entries. A local build alone missed omitted
replay scripts in a previous release.

```bash
docker build -f tools/info-server/Dockerfile -t zlayer-info .
docker run -d --name zlayer-info --restart unless-stopped --stop-timeout=350 --memory=4g --cpus=4 \
  -p 127.0.0.1:8787:8787 -v zlayer-weather:/var/lib/weather \
  -v zlayer-notams:/var/lib/notams zlayer-info
```

The image includes util-linux. Its listener binds inside the container.
Publish the port only on loopback. The Docker health check tests liveness.
Run the [artifact probe](#deployment-readiness) separately.

### Settings and sizing

[main.ts](main.ts) reads the environment. The systemd unit also reads
`/etc/zlayer-info.env` if present. Restart after changing settings.

| Setting | Default and limits |
| --- | --- |
| `INFO_HOST`, `INFO_PORT` | `127.0.0.1`, `8787` (1–65535). The container sets `INFO_HOST=0.0.0.0`. |
| `INFO_USER_AGENT` | `ZLayer-info-server/0.1`. Operators may append contact information. |
| `INFO_CORS_ORIGIN` | Unset for same-origin delivery. Accepts one exact HTTP(S) origin. |
| `WEATHER_CACHE_DIR` | `.cache/weather` locally, `/var/lib/zlayer-weather` under systemd, `/var/lib/weather` in Docker |
| `WEATHER_CACHE_MIB` | 16384 MiB (8–1,048,576) for combined source and prepared payloads |
| `WEATHER_CACHE_ENTRIES` | 5000 (1–1,000,000) independent of the byte limit |
| `NOTAMS_STATE_DIR` | `.cache/notams` locally, `/var/lib/zlayer-notams` under systemd, `/var/lib/notams` in Docker |

Size the [cache filesystem](weather.md#cache-pressure) for concurrent generations,
metadata and temporary writes. Allow another 1 GiB plus the SQLite WAL for
[station history](weather.md#station-history). Keep the database and its sidecars
together across releases. Copy them with the service stopped or use a consistent
filesystem snapshot. Budget separately for durable FAA state.
Two forecast workers, radar and chart workers and resident NOTAM generations
share the memory limit. Run the [captured-input replay](maintenance.md#captured-input-capacity-replay)
under the intended limits. Keep the workload and measurements with the release.
Check `MemoryCurrent`, `MemoryPeak` and cgroup `memory.events` during actual
forecast replacement, radar backfill and NMS full sync after rollout.

### FAA credentials

NMS defaults to disabled. Set `NOTAMS_ENABLED=true` for one environment,
`staging` or qualified `production`. Use private readable client ID and
secret files. The FAA workbook's Key is the OAuth client ID. Tokens stay in
memory. Keep credentials out of `VITE_*`, command arguments, images and version
control. Mount credentials read-only for the Docker user. For systemd, use
a private drop-in like this one.

```ini
[Service]
LoadCredential=notams-client-id:/etc/zlayer/notams-client-id
LoadCredential=notams-client-secret:/etc/zlayer/notams-client-secret
Environment=NOTAMS_ENABLED=true
Environment=NOTAMS_ENVIRONMENT=staging
Environment=NOTAMS_CLIENT_ID_FILE=/run/credentials/zlayer-info.service/notams-client-id
Environment=NOTAMS_CLIENT_SECRET_FILE=/run/credentials/zlayer-info.service/notams-client-secret
```

These paths assume `zlayer-info.service` and work on systemd 249, where
`Environment` cannot expand the newer `%d` credential path. `EnvironmentFile`
overrides `Environment`. If an earlier file disables NMS, use a later private
file for the enabled and environment settings. See the [NMS source contract](../../src/layers/notams/collection.md#nms-source-contract)
and [previous production verification](../../src/layers/notams/collection.md#production-verification-october-5-2026).

### Durable state

**Never delete or roll back a request journal to repair data.** A local
kernel lock prevents concurrent writers on one host. Enforce one credential
owner across hosts and directories too. Replicas cannot share a cache or
multiply a source allowance.

- NMS partitions state by environment. `budget.json` reserves requests before
  dispatch. Failed attempts consume their slots. Data and token attempts each
  wait at least three minutes, bulk attempts 24 hours, all requests one second
  apart. Interruption preserves the dispatch margin. Completion anchors normal
  cooldowns to response headers. Numeric and HTTP-date `Retry-After` survive restart.
  [Admission rules](../../src/layers/notams/collection.md#sync-policy) apply independently
  of weather and browser reads.
- Version 2 serializes and checksums reservation, completion and backoff writes.
  Version 1 deadlines survive upgrade on the next write. Lost ownership or
  uncertain writes stop new requests and drain outstanding work. NMS and TFR
  retry initialization after three minutes, one restore at a time, rereading
  journals under lock. Missing or corrupt journals on provisioned state still
  block collection. Check `nextAttemptAt`.
- [NMS storage](../../src/layers/notams/collection.md#storage-and-query-indexes)
  retains current, one complete checkpoint and one candidate. Verify checksums
  before upgrading validity or revisions. Version 2 covers resolved and unresolved
  records together. Version 1 remains readable, but rollback after a v2 write
  needs a v2-capable backend. Failed replacements preserve live continuity and
  resume eligible deltas. Do not erase [unresolved records](../../src/layers/notams/collection.md#unresolved-source-records)
  to start older code.
- [TFR recovery](maintenance.md#tfr-recovery) needs the entire `tfrs/` directory,
  including progress, admission and provisioning files. A snapshot
  alone loses cooldowns. Disabling NMS leaves this collector active.

## Release and rollback

1. Review the diff, run [focused checks](maintenance.md#focused-qualification)
   and verify persisted formats. For a compatible update, test candidate and
   rollback builds on independent copies of both state directories. Use
   `createInfoServer` from `server.js` with `startUpdates: false` and a `fetch`
   that rejects source calls. Never supply production credentials. Use
   [frozen replay](maintenance.md#retained-state-release-replay) for NMS changes.
2. Keep `NOTAMS_ENABLED=false` during candidate warming. Live preparation for
   first publication or converter migration needs an isolated cache and a single
   source owner. If no TFR collector exists, one candidate may prepare the
   first snapshot. Stop it cleanly before transferring the whole directory.
3. Retain exact build and source hashes privately. [Drain the old owner](#shutdown-and-ownership)
   and require a successful stop. Switch `current` and start the new unit or
   replace the container using the latest durable state. Keep public traffic
   off a cold backend until preparation and checks pass.
4. [Probe](#deployment-readiness) the listener and proxy before cutover, then
   public HTTPS after activation. For rollback, drain the replacement and
   select compatible previous code. Keep the latest NMS and TFR journals.
   Forensic backups cannot restore spent quota.

### Shutdown and ownership

[server.ts](server.ts) drains initialized producers and releases locks on
startup failure. On normal shutdown (`lifecycle.protocol: 1`), `phase` moves
from `running` through `quiescing` and `draining` to `stopped` or `failed`.
Before waiting it stops scheduling and closes both FAA admission gates. It
stops accepting connections and cancels disposable weather work. Remaining
clients close after five seconds.

TFR finishes and saves its admitted request, leaving pending members explicit.
NMS finishes its round and saves the verified generation or pending bulk.
Completed downloads remain available for authenticated replay under original
source times and admission. Both collectors hold their locks until work
settles and recheck ownership before completion. A lost lock fails handoff
even if data survived. Only older binaries without this protocol use idle polling.

Allow `graceMs` plus at least 20 seconds for cleanup. The default 330 seconds
covers 120 s download, 180 s bulk parsing and 30 s publication. On expiry,
shutdown aborts work, preserves reservations, drains writes and reports
`forced`. Forced or failed cleanup logs failure and exits unsuccessfully.
Never proceed after a failed stop.

Update existing supervisors too. Allow **350 seconds** and use systemd
`KillMode=mixed` so SIGTERM reaches the main process while its `flock` helpers
remain alive to checkpoint. The default `control-group` kills helpers too early.
The final SIGKILL covers the whole group if dependencies stall. Process-group
tests in `info-server-handoff.test.ts` exercise both paths.

## Deployment readiness

Run the bundled [probe](../check-info-api.ts) against loopback and the
candidate proxy or tunnel before switching traffic. Repeat on public HTTPS
after activation. Replace the origin and NMS mode with the intended values.

```bash
node tools/info-server/dist/check-info-api.js https://your-app.example production
```

The default check requires [fresh sources](maintenance.md#freshness-limits)
and no active refresh failures. A warm cache or a running conversion cannot
substitute for a current publication. Review the probe's `warnings` and
`notices` even on success.

| Product | What the probe reads |
| --- | --- |
| Reports | Current METAR and TAF indexes and their KSFO queries, plus a nonempty airport station catalog checked within 6 h and published at most 1 min ahead. This demand-driven catalog is outside aggregate readiness. |
| Station weather history | GET `/api/weather/station-history.json?id=KSFO`. Require a valid KSFO response within 2 MiB, `asOf` within the last minute (up to 30 s of clock skew ahead) and a null `historyError` for both report writers. |
| Advisories and PIREPs | All three advisory families with no unresolved members, plus the complete aircraft-report source snapshot. The probe rechecks the delivered issues after reading health. |
| Forecasts | Each model catalog and a current or future native slice, wind terrain and a regional block when advertised. |
| Progs and coverage | Both chart catalogs, all referenced chart files, all 25 global pressure frames and a referenced coverage PNG. File lengths and hashes must match. Unpublished NDFD stops may remain. |
| Radar and motion | National contours and the latest motion snapshot with a current scan. Individual site gaps are allowed. |
| TFRs | The delivered national snapshot in every NMS mode. Only [fresh validity conflicts](maintenance.md#tfr-alerts) may remain as warnings. |
| NMS | `disabled` requires disabled status and 503 for airport, navaid and regional queries. `staging` and `production` require the expected environment, complete continuity, no blocking issues, valid results for all three routes and current reconciliation without an active error. |

The KSFO query can start an AWC [backfill](weather.md#station-history). A cold
archive can pass while filling. A partial or failed import without an active
retry produces a warning. Check again once the import finishes.

A pending NMS full sync can pass while live data remains healthy. Missing history
status, a failed attempt or stale deltas cannot. Check selector echoes and
verify repeated reads and restart hits preserve source times and bytes for the
same publication. Inspect failures with `journalctl -u zlayer-info`.

### Reviewed exceptions

Use these only for a previously captured condition. Keep the exact baseline
and independent checks with the private release record. Each retained failure
must appear in probe warnings. These options leave public health and collection
policy unchanged. Run the strict probe again to verify recovery.

- `--allow-overdue-full-sync` permits only an overdue completion time. Missing
  diagnostic status, failed or interrupted reconciliation, damaged history,
  future timestamps, lost continuity and stale deltas still fail.
- `--allow-unresolved-notams=N` permits up to N blocking source issues. Compare
  actual source IDs against the stopped baseline independently. Matching counts
  alone cannot establish equivalence. Proved metadata requires no allowance and
  appears in `notices` as `notam-association-metadata:N`. Other historical issues
  remain warnings.

For an incident repair, supply one `--retained-failures=/private/reviewed.json`.
Only the following fields qualify. Changed evidence, new failures, transport
errors and missing or damaged files still block release.

- `staleAnalysisAt` pins the old surface analysis time. Verify that the live
  AWC catalog still advertises it. Checks must remain current.
- `missingAnalysis` pins `analysisTime`, `analysisCheckedAt` and
  `coverageCheckedAt`. Only retained, available artifacts matching the exact
  times and `AWC catalog has no surface analysis` error qualify.
- `reconciliation` pins `fullSyncAt`, `attemptedAt`, `at` and `code`
  (`parse-failed` or `parse-timeout`). Qualify the parser separately, even if
  an earlier release deleted the failed bulk. A new attempt or failure
  invalidates the baseline. Overdue age needs its own option.
- `gairmetGeometry.issues` lists up to five distinct `id` and
  `sourceFeatureSha256` pairs over the exact UTF-8 `sourceFeature`. Before
  freezing, compare boundaries with official AWC products and replay the same
  bulk in deployed and candidate builds. Accepted advisories and issue identities
  must agree. Check the canonical package at staging and activation. Only a
  subset of those exact untruncated `invalid-geometry` issues may remain, with
  fresh acquisitions and snapshots. The warning is `retained-gairmet-geometry:N`.
- `mrmsGap` pins `observedAt`, `source`, `sourceHash` and `artifactSha256`
  during a verified MRMS S3 distribution outage. Require the exact national
  scan under two hours old, a current catalog check and the missing-current-
  composite error. Before and after handoff fetch complete, bounded S3 listings
  for the observation and current UTC days. Verify the newest object still
  matches. The warning is `radar:retained-mrms-gap:<observedAt>`. Public
  readiness still applies the 15-minute limit.

## Proxy and compatibility

Publish `/info-server/healthz` and `/info-server/api` on the app's HTTPS origin.
The [Caddy configuration](../hosting/Caddyfile) maps them and the API's
`weather/` and `notams/` routes to the existing private listener. Install the
routes before updating the PWA. A proxy change needs no new collector or state transfer.

Redirect public `/api/weather/healthz` to `/info-server/healthz` with HTTP 308,
preserving the query. Keep serving the old `/api/weather/` and `/api/notams/`
data URLs directly for installed clients. The private listener still accepts the
original health path for older probes. Both route sets use the same cache.

For a remote backend install the [tunnel unit](zlayer-info-tunnel.service)
on the proxy host with a restricted `/etc/zlayer-info-tunnel/id_ed25519`,
verified `/etc/zlayer-info-tunnel/known_hosts` and `INFO_SSH_TARGET=user@host`
in `/etc/zlayer-info-tunnel.env`. Restrict forwarding to `127.0.0.1:8787` on
the backend. Enable the reconnecting systemd tunnel and probe local port 8788
before adding [the nginx snippet](../../docs/development/info-api.nginx.conf)
inside the TLS server block. Run `sudo nginx -t` before reloading.

- Retire direct `/weather/` proxies. Neither side has a raw fallback. Pre-native
  PWAs depend on removed interpolated wind URLs and need a coordinated cutover
  with **Update now** for existing tabs. Native-pressure PWAs support the
  [regional wind rollout](../../docs/development/deployment.md#weather-rollout).
- Backend releases do not publish the frontend. Remove ignored `INFO_SOURCE_URL`
  during rollout and rollback. Keep source downloads out of the API and status
  page. The web host returns 410 and `Cache-Control: no-store` for `/source`
  and `/source/*`. See [FAA and chart hosting](../../docs/development/deployment.md).
- Migrating `weather-server` installations must stop and disable the old
  service and tunnel before enabling replacements. Copy runtime and release
  to `/opt/zlayer-info/`, move settings to `/etc/zlayer-info.env`, migrate
  credential drop-ins and adopt the tunnel paths above. Rename shared
  `WEATHER_` settings to `INFO_` for host, port, CORS origin, user agent,
  API origin and SSH target. Vite still falls back to `WEATHER_API_ORIGIN`.
  Keep `WEATHER_CACHE_*`, `NOTAMS_*`, existing ports, API routes and volumes
  including journals. A repository rename leaves deployed services untouched.
