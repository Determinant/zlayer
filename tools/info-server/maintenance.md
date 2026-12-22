# Info server diagnostics and tests

[Quick check](README.md#check-the-service) · [TFR alerts](#tfr-alerts) ·
[NOTAM alerts](#notam-alerts) · [Weather failures](#weather-failures) ·
[Tests and replay](#focused-qualification) · [Release checks](deployment.md#deployment-readiness)

## Health and diagnostics

Take one snapshot before investigating. These examples use `jq` and the
listener from the [local setup](README.md#run-locally). Substitute the app's
HTTPS origin to check the public path.

```bash
origin=http://127.0.0.1:8787
health=$(curl -fsS "$origin/info-server/api")
echo "$health" | jq '.readiness | {ready, problems, warnings, notices}'
```

Look up the product in `readiness.sources`. For `notams.reconciliation`,
go straight to [NOTAM alerts](#notam-alerts). Check availability, coverage,
`error` and `nextAttemptAt` together. If a surface analysis looks old despite
a recent poll, compare the check time with the analysis time.

```bash
echo "$health" | jq '.readiness.sources["progs.analysis"] | {checkedAt, freshness}'
```

### Freshness limits

[Health policy](health.ts) and the [release probe](../check-info-api.ts)
use strict age limits. At the limit the timestamp is stale. The probe also
checks the files the PWA receives. [Delivery lifetimes](weather.md#weather-routes)
can be shorter than the health limit.

| Source | Age must be below | Additional requirements |
| --- | --- | --- |
| Clouds, icing, winds | Check 90 min, run 3 h | Forecast horizon reaches now. |
| Progs analysis and forecast | Check 10 min, analysis 6 h | Forecast horizon reaches now. |
| NDFD coverage | Check 10 min, analysis 6 h | At least one saved image. Published and unpublished stops both count toward the horizon. Even an unpublished analysis must be current. |
| Global pressure | Check 10 min, run 18 h | Forecast horizon reaches now. |
| National radar and motion | Check and observation 15 min | Require CONUS and a current published motion scan. The probe also checks collection time. A scan may have zero tracks. |
| METAR and TAF | Checks 90 s and 5 min respectively, AWC file ages 3 min and 6 min | Both station indexes must be available. See [report recovery](weather.md#reports-and-stations) for delivery limits. |
| Advisories and PIREPs | Check 10 min | Each family must be available. PIREP delivery covers the complete source, including reports the PWA cannot plot. |
| TFRs | Index 6 min, details 15 min | Check per-notice errors even when the index is fresh. |
| Enabled NMS | Check 6 min, full sync 24 h 10 min | Complete collection continuity, no blocking records or active reconciliation error. |

Source-check metadata normally allows 30 seconds of clock skew. Model runs,
analysis and observation times cannot be in the future. The probe also rejects
future NMS checks and full syncs. For station publication see the
[deployment checks](deployment.md#deployment-readiness).

### TFR alerts

```bash
echo "$health" | jq '.tfrs'
curl -fsS "$origin/info-server/api/notams/tfrs" |
  jq '{checkedAt, error, issues: [(.issues // .recheckIssues // [])[] | {id, reason, retainedCheckedAt, validityConflict}]}'
```

The two requests can straddle a publication. Compare timestamps before
drawing conclusions. Each successful XML download can update the snapshot
while the index `checkedAt` stays fixed.

| Signal | What to check |
| --- | --- |
| `index-empty-unconfirmed` | A previously populated index went empty. Keep the old snapshot until a second scheduled empty result confirms withdrawal. A failed poll or restart breaks the sequence. |
| `refresh-failed` | Check logs for transport, storage or a regressed index revision. The collector rejects the whole regressed index, including apparent withdrawals. |
| `detail-recheck-due` | At least one XML check is overdue or unknown. Compare `detailCheckedAt` with the 15 min limit and check the queue's next attempt. |
| `incomplete-details` | Check `sourceConflictOnly`. A warning requires a fresh index, fresh validity conflict evidence for every issue and fresh XML for every unaffected notice. Other failures block readiness. |
| `saved-data-invalid` | The saved snapshot failed validation. Check file integrity and the next scheduled acquisition. Keep the admission journal. |
| `storage-unavailable` | Check ownership, permissions, free space and the admission journal. Restore retries after three minutes. Preserve the journal. |

For **FAA validity dates disagree**, compare the XML times and raw NOTAM
footer in `validityConflict`. Neither interval is confirmed. See the
[captured 6/3083 example](../../src/layers/notams/README.md#tfr-validity-conflicts-and-health).

#### TFR recovery

The collector saves snapshots and partial progress under `<NOTAMS_STATE_DIR>/tfrs/`.
It spaces sequential downloads by at least one second. A long queue yields to
index checks. [XML rechecks](../../src/layers/notams/README.md#tfr-index-and-xml-updates)
may start earlier to meet their own deadlines.
A failed index leaves the last check time intact. Independent successes and
withdrawals survive failed details. The HTTP JSON/gzip cache follows each
publication, including same-index updates.

[Private storage](notams/tfr-state.ts) keeps every issue for retry. If retained
XML postdates the index, `retainedClocks` carries those times inside the same
checksum. Older collectors read those ages as unknown and retry. Current ones
restore times only for matching notices and issues. A progress write includes
the new XML and any other detail newer than the committed snapshot. Restore
also reads older full progress files and ignores withdrawn members.

The [HTTP and offline format](../../docs/data/contracts.md#tfr-chart-snapshots)
uses `recheckIssues` for the whole list in that case. Older PWAs see the error
and retained notices but lack per-notice details. Upgrade readers first.

### NOTAM alerts

```bash
echo "$health" | jq '{notams, notamReconciliation, notamIngestion, notamSourceIssues}'
```

1. **Check collection.** Look at `checkedAt`, `collectionContinuity` and
   `notamIngestion`. A gap or rejected member can interrupt collection even
   with a recent check. A source disagreement can leave collection complete
   while `continuity` and content coverage remain partial.
2. **Check the full sync separately.** `notamReconciliation` reports the last
   completion, age, pending replacement, attempt, failure and next eligible
   attempt. The daily budget plus ten minutes for download and bridging sets
   the limit. Fresh deltas cannot clear a failed or overdue sync. An entry
   for `notams.reconciliation` in `problems` blocks readiness even when its
   severity is `warning`. A new full generation must finish its delta bridge.
3. **Check which queries are affected.** `blockingRecords` drives the feed
   error and strict probe. On older feeds without it, count all unresolved
   records as blocking. Use `notamSourceIssues` to investigate examples.
   Its samples never determine readiness.

The October 9 capture illustrates the distinction. `49D` and `PA49D` had
matching content and filing location. Neither disputed alias fits a supported
four-letter ICAO/FIR query. That pair needs no action. `PJOH` and `PACV` can
select different queries, so their disagreement blocks readiness. Preserve
both variants until a newer reconciled revision or qualified full-snapshot
withdrawal clears the issue. Never choose an alias by spelling.

[Issue impact over time](../../src/layers/notams/collection.md#issue-impact-over-time)
defines when complete, agreeing fixed intervals can become historical.
Proved association metadata with no affected query stays informational, including
`historicalMetadataIssues`. Other historical issues produce warnings. Incomplete
evidence or current uncertainty about content or query membership still blocks.

#### Reading a source comparison

`notamSourceIssues` is null before the first generation. It counts total,
association-only, unresolved content, historical, unscoped, blocking and
nonblocking issues. Up to 16 samples and a truncation flag accompany the totals.
Each sample identifies affected queries, alternatives, revision, source kinds,
first/latest observations, applicability, next transition and possible remedies.

- `comparisons` checks up to seven variants against the first retained one.
  `equivalent` and `compatible-evidence` describe supported agreement.
  `contradictory` establishes a difference in supplied fields or recognized
  content. FAA intent remains unknown. `unproven` means evidence was insufficient.
- [`nativeFields`](../../src/layers/notams/source-comparison.md#native-field-evidence)
  assesses eight fields for identity, validity, schedule, body, conversion
  identity/location/qualifiers and syntax. `omitted` alone proves no conflict.
  An individual field cannot establish the full `native-field-evidence` proof.
- [`association`](../../src/layers/notams/source-comparison.md#complementary-station-and-fir-scopes)
  appears for differing supplied scopes. A `proved` result names the domestic
  or ICAO witness and supplied scopes. For `unproven`, inspect up to two
  [attempts](notams/association-scopes.ts). Each stops at its first
  failed check, beginning with shared `supplied-scopes` prerequisites.
  `scope-roles-unproven` leaves the station/FIR relationship open.
  `icao-rendering-or-body-unproven` cannot distinguish an unfamiliar rendering
  from an unmatched body. Neither authorizes rewriting the source.

Use the [comparison rules](../../src/layers/notams/source-comparison.md#conflict-resolution-priority)
for identity, lifecycle, cancellation, omissions, rendering and Q-line proofs.
Only precise [NMS update time](../../src/layers/notams/source-comparison.md#nms-revision-ordering)
orders revisions. Never break ties with counters, arrival order or endpoint.
The [collector](../../src/layers/notams/collection.md#collection-and-delivery)
applies the same proofs on authenticated restore, including `fdc-continuation`.
It keeps original translations and spellings in the records. A proved
association cannot override conflicting identity, content or lifecycle.
For example, `icao-distribution-annotation` explains qualified
[USNOF distribution text](../../src/layers/notams/source-comparison.md#distribution-material).
It cannot establish the accuracy of every operational fact in the notice.

#### Recovery history

[Reconciliation history](notams/reconciliation.ts) lives in checksummed
`reconciliation.json`. Older releases may lack it. A failed or interrupted
attempt without a pending candidate stays visible. Corrupt or unwritable
history affects diagnostics and readiness but cannot invalidate authenticated
records, advance source times or grant quota. An orphaned history file is
evidence of prior provisioning. If the admission journal and provisioning
marker are missing, follow the [state rules](deployment.md#durable-state).

### Weather failures

- **Advisories.** Check each family in `advisories`. An active refresh failure
  takes precedence in `errorDetail`. Otherwise look at `unresolvedRecords`,
  `interpretation` and `evidenceId`. See [advisory validation](weather.md#advisories).
  A G-AIRMET warning with `incomplete-advisories` means every missing record
  has a verified crossing in the source boundary. Check the hazard and valid time in
  `interpretation.issueSamples`. A tag can occur in multiple hazards and frames.
  Compare the coordinates in the [published issues](https://zlayer.fly/info-server/api/weather/advisories/gairmet-v3.json)
  with the same [AWC GeoJSON](https://aviationweather.gov/data/api/) frame.
  Keep [ambiguous boundaries](../../src/layers/weather-awc/geometry.md#fidelity-and-limits)
  out of the map even when both sources agree on the crossing.
  Restarting retains the same gap. A complete replacement clears it automatically.
- **Radar.** Terminal gaps can coexist with current national coverage.
  Storm motion keeps up to 160 station diagnostics with first/latest failures,
  counts and reasons for stale, future or invalid products, transport/backoff,
  storage and processing. Logs record changes and recovery. A retained station
  count includes old scans. `newestObservedAt` comes only from the published
  file, including on restore. Pending scans cannot advance it.
- **Forecasts and charts.** Compare `candidateRunTime`, `sourceMirrors` and
  the committed times. Check `nextAttemptAt` before assuming a stalled job.
  Chart and grid logs suppress repeated identical errors. If a file is
  missing, check [publication and recovery](weather.md#publication-and-recovery)
  before increasing capacity. Ordinary evictions and a full cache are expected.

#### Saved weather evidence

Rejected G-AIRMET and PIREP downloads, unsupported G-AIRMET members and
rejected surface catalogs (including missing analysis) retain the complete
download in `<WEATHER_CACHE_DIR>/source-failures/`. Private directories use
0700 and files 0600. There is no HTTP route. Each sidecar records SHA-256,
byte count, URL, request/check times, available headers, validation phase and
rule, and release source URL (null for current private releases).

The store keeps seven distinct downloads up to 4 MiB each (28 MiB outside the
cache budget). It deduplicates by URL, bytes and phase, serializes writes, queues at
most four buffers and prunes interrupted files. Storage errors are logged
without hiding the source failure or suppressing usable records. Published
issues also keep original member evidence.

Verify size and SHA-256 before offline replay. Use the original release and
check time with `readGairmetCache` then `normalizeAdvisories(..., true)`,
`readPirepCache` or `parseSurfaceCatalog` as applicable. These parsers make
no requests. Keep replay away from live state. See `info-source-evidence.test.ts`.

### Delivery and runtime

[server.ts](server.ts) allows 512 connections. It reserves separate slots for
32 weather and 16 NOTAM responses, through cache fills, encoding and slow
clients. Saturation returns 503 with `Retry-After: 1`. Health bypasses both
limits. [Local NOTAM queries](notams/http.ts) share up to 128 entries or
32 MiB of JSON and gzip. Any feed-status change invalidates them. Construction
stops at 16 MiB per response. No query or overload can start FAA work.

`runtime` reports process memory, peak RSS, event-loop delay sampled at 20 ms
and HTTP, forecast and NMS timings. Percentiles are bucket upper bounds. Check
`incomplete` and `serverErrors` for unfinished responses and completed 5xx
responses respectively. `runtime.weather` groups queries, catalogs and files.
Early refusals count toward latency and failures but never reach cache lookup.
Compare acquisition, parsing, merge, persistence and index timings with
[cache counters](weather.md#cache-pressure). Counters reset on restart.
Collect cgroup memory separately.

### Status page

At `/info-server/healthz`, an explicit `Accept: text/html` preference selects
[HTML](status-page.ts). Other clients and `?format=json` get JSON.
`/info-server/api` always returns JSON. Both formats send `Vary: Accept` and
`Cache-Control: no-store`. Visible tabs refresh every 30 seconds with an
8 second timeout. Failed requests and snapshots older than 45 seconds hide
the previous result. Returning from a hidden tab or browser history rechecks
it. Without JavaScript, check the timestamp and use **Refresh**.

The status page opens in dark mode regardless of system appearance. It uses
the shared B612 fonts, controls and date formatting without reading the PWA's
theme preference. Changed styles or scripts force a full reload to match
the hash-based security policy. The script opts out of Cloudflare Rocket
Loader. Verify script and policy through public HTTPS after proxy changes.

## Focused qualification

Run from the repository root. Follow the [server verification rules](../../docs/development/local-development.md#verification)
and choose tests for the changed behavior. Run `npm run check:imports`,
the applicable TypeScript checks and `npm run info:build`. When bundle entries
change, also build the [container](deployment.md#docker) with its restricted
context. These tests cannot establish device behavior or live upstream availability.

| Change | Start with |
| --- | --- |
| NMS ingestion, identity, reconciliation or recovery | `npm run test:info:notams` and [cross-rule cases](../../src/layers/notams/source-comparison.md#decision-acceptance-criteria) |
| TFR collection or clocks | `notams-tfr-*.test.ts` including repeated 90-notice rounds, near-timeout queues, restart and validity conflicts |
| Advisories | `npm run test:info:advisories` including partial delivery and G-AIRMET rollover |
| Health | `info-health.test.ts`, `info-status-page.test.ts` and `info-api-readiness.test.ts` |
| HTTP, cache and ownership | `info-server.test.ts`, `info-server-delivery.test.ts`, `info-server-lifecycle.test.ts` and `info-server-handoff.test.ts` |
| Grids | `weather-discovery.test.ts`, `weather-processing.test.ts` and `weather-warming.test.ts` with independent GDAL references |

Run the health checks with the repository's asset loader.

```bash
node --import=tsx --import=./test/helpers/assets.ts --test \
  test/info-health.test.ts test/info-status-page.test.ts test/info-api-readiness.test.ts
```

When changing health decisions, follow retained evidence through feed status,
HTTP health, scoped reads, aggregate readiness and the artifact probe. Include
metadata-only, disputed queries, substantive conflicts, truncated and unscoped
evidence, a blocking issue beyond the sample limit and independent failures of
continuity, freshness and reconciliation. Replaying known conflicts alone
cannot establish that new combinations are safe.

Exercise successive refreshes under load. For Progs, cover malformed input,
outage, retry deadlines, regression, same-cycle corrections and restart. For
cache changes, cover shared quarantine, a late rejection after replacement,
concurrent publications, failed retention writes, repeated restart with the
original deadline and startup repair under smaller byte and entry limits.
Move the clock back to check reacquisition, rejection of older runs, bounded
failure delays and elapsed-time request spacing and backoff.

### Where to change the code

- [server.ts](server.ts) starts and stops collectors and handles HTTP admission.
  [Weather routes](weather-resources.ts) define validation and cache identities.
  Flight planning stays in the PWA. Workers and the PWA share parsers.
- [NMS collection](notams/service.ts) owns transitions. The [index](notams/index.ts)
  answers local queries, the [store](notams/store.ts) verifies generations and
  manages admission, and [reconciliation](notams/reconciliation.ts) records
  full-sync history. See the [module map](../../src/layers/notams/collection.md#module-and-lifecycle-boundaries).
- [TFR scheduling](notams/tfr-scheduling.ts) plans requests. The [collector](notams/tfr-service.ts)
  publishes snapshots. Weather retention, NMS and TFR share [atomic file writes](state-file.ts)
  with fsync and rename. Each owns its own limits and recovery rules.

### Raw bulk investigation

Each NMS environment keeps the last seven complete `bulk-archive/` downloads
(up to 448 MiB) before parsing, separate from the one automatic replay file.
The sidecar records request time, environment, length, checksum and acquisition
release URL if known. Success, rejection and automatic replay expiry leave this
archive intact. Copy a matching `.json` and `.bin` privately before rotation.
See [storage and crash recovery](../../src/layers/notams/collection.md#storage-and-query-indexes)
and `notams-bulk-source.test.ts`.

```bash
node tools/info-server/dist/replay-notam-bulk.js /private/bulk-archive/REQUEST-SHA.json /tmp/notam-debug-new
```

The command also accepts `delta-failures` sidecars. It verifies the bytes,
parses at the original times and writes `records.ndjson` and `result.json` to
a new directory. Identifiable member failures yield a partial report listing
every rejection. Envelope or processing failure rejects the parse and saves
diagnostics. No credentials, network, live state, writer lock or journal are
involved. Never promote this historical output. Retention cannot recover a
download an older release deleted.

### Retained-state release replay

Freeze an environment directory containing `current.json`, authenticated
NDJSON and admission/provisioning journals. Symlinks are rejected. The two
builds restore independent temporary copies with the same clock, fake
credentials, disabled updates and rejected source requests.

```bash
node tools/info-server/dist/replay-notams.js /private/frozen/production production \
  --baseline=/private/previous/server.js --at=2026-10-16T21:52:26.208Z \
  --output=/tmp/notam-replay.json --report-only
```

Review source boundaries, completeness, records, issues, resolution proofs,
query impact, diagnostics and health changes. The tool hashes content and
membership for every supported single-selector airport, navaid, ARTCC and FIR
query. HTTP tests cover combined selectors.

Rerun with the same frozen input, baseline and clock. Replace `--report-only`
with `--expect=/private/reviewed-notam-replay.json` and choose a new output.
Require an exact match. A report alone cannot qualify a release. Source
requests, changed clocks, input checksums or journal bytes always fail.
Keep reports private, outside the frozen directory and separate from the
expected review. The private deployment helper binds review to activation.
Replay never restarts production or resets admission.

### Captured-input capacity replay

Use a private independent copy of `weather/` and `notams/` including records,
raw bulk archives and TFR state. Pin immutable files before copying. Never
restore against live files or hard links to production. Add
`.capacity-replay.json` with `purpose: "isolated-info-capacity"`, UTC capture
time in milliseconds (`capturedAt`), `maxBytes` and `maxEntries`. Let the tool
create `replay/`. It refuses an existing directory. Apply the target CPU and memory limits, disable
external networking and allow writes only to the isolated workspace and report.

```bash
node tools/info-server/dist/replay-info-capacity.js /private/isolated-copy /private/capacity-result.json 600
```

Two forecast workers repeatedly convert native grids and prepare regional
pressure/terrain archives alongside full CONUS radar and a national NMS bulk
parse, reconciliation, publication and delta bridge. An independent HTTP reader
measures stalls. Older pressure-only captures are supported. Missing source
dependencies fail the run. The fixture uses a new private journal and synthetic
schedule, fixed source clock and monotonic elapsed time.

Retain the exact bundle hash, input hashes, completion counts, regional
identities, HTTP failures/latency, unchanged original admission bytes, process
memory and service-manager peak, anonymous/file memory and OOM counters.
This measures overlap for these inputs. Measure complete generation time,
disk footprint and live source scheduling separately.

### Smaller workload and live profiling

To compare responsiveness on an otherwise idle host, repeat this identical
workload before and after a change. It uses invented notices, fake credentials,
fixture sources, the real parser, bridge, workers, disk cache and concurrent
reads. Small grids limit its usefulness for sizing memory.

```bash
node --import tsx tools/replay-info-workload.ts /tmp/info-overlap.json 90000
```

During a normal full sync overlapping weather updates, sample the live
listener and collect service memory peak, restart count and memory events.

```bash
node --import tsx tools/profile-info-server.ts http://127.0.0.1:8787 /tmp/info-profile.json 60 2
```

The profiler reads health and local NOTAMs only with 1–8 readers at up to
ten requests per second each. Never spend another daily allowance to profile.

## Past incidents

These observations explain the regression cases. Check the running service
for current status.

- On October 9, the old five-query G-AIRMET adapter returned 502 after upstream
  504s. A single passing retry missed the recurring outage. After changes,
  verify successive minute-paced acquisitions from the deployment host and
  advancing public source times. Exercise legacy restore under cache pressure
  through expiry and replacement.
- The [October 21, 2026 overlap](../../test/fixtures/gairmet-cycle-overlap-2026-10-21/provenance.json)
  had 143 TANGO/ZULU records at 03Z and 18 current SIERRA records at 21Z.
  The old single-cycle parser rejected all 161. Choosing only 03Z lost all
  SIERRA. Parsing each cycle accepted every member. The fix spans normalization,
  regression checks, snapshot validation and client frame selection. A separate
  synthetic cache passed at 399 records and failed at 400 under the old API
  limit. That threshold did not cause this incident.
- The same audit reproduced stuck NMS and TFR initialization after lock
  contention. Releasing the lock helped only new instances. This was never
  established as the production alert cause. Both owners now retry restore
  without resetting quota. A production bulk after the earlier timeout fix
  parsed in 61.5 s, above the old 60 s deadline and within 180 s. The raw file
  and delta bridge were verified. One observation gives no worst-case bound.
- Two chart alerts shared an old AWC analysis time despite successful polls.
  A [later catalog](../../test/fixtures/wpc-missing-analysis-2026-10-21/)
  contained eleven forecasts and no analysis. Forecasts can now publish
  independently. Missing or stale analysis still needs upstream recovery.
  The combined repair required parser, collector, lifecycle and client checks,
  builds, diff review, isolated restore and rollback, and live artifact checks.

## Forecast conversion measurements

Run `node --import=tsx tools/benchmark-forecast-conversion.ts 10` from the repository
root for a bounded, offline conversion benchmark. It uses the retained full-size
NOAA HRRR 850 hPa and IFI 8,000 ft fixtures with synthetic sea-level terrain,
checks every packed-output byte against the preceding converter's digest, and
reports median conversion, packing and gzip times after two warm-up iterations.
The source fixtures also retain independent GDAL decoder/projection references.
It makes no source requests and does not use service state.

On 2026-10-25, Node 24.15.0 on an AMD Ryzen AI MAX+ 395 (x86_64), alternating
the preceding implementation (`46fae4b`) and the optimized implementation for ten
measured iterations after four warm-ups gave the following medians.

| Full CONUS slice | Before | After | Reduction |
| --- | ---: | ---: | ---: |
| Wind, height and temperature | 557 ms | 444 ms | 20% |
| Icing probability, severity and SLD | 200 ms | 166 ms | 17% |

Packed digests and compressed lengths matched. Wind packing fell from 133 to
67 ms and icing packing from 63 to 44 ms. Terrain validation and wind rotation
reuse account for the remaining savings. See [worker memory](weather.md#conversion-workers).
Local fixtures exclude upstream latency, disk publication, concurrent services
and full cycle time. A rollout still needs cycle-duration and cgroup-memory
observations to assess the freshness deadline.
