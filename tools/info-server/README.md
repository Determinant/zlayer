# Info server

One TypeScript service for ZLayer weather and NOTAM data. It shares AWC
reports/advisories, NOMADS IFI and Google HRRR acquisition, normalizes advisories,
prepares compact numeric grids, surface charts and radar products, and maintains
local FAA NMS and graphical TFR snapshots. The PWA keeps altitude interpolation,
validation, rendering, point inspection and offline storage. The HTTPS reverse
proxy owns TLS; the portable hosting setup uses Caddy, with an optional nginx example.

Forecast delivery has two paths: the background updater discovers and prepares
native fields; HTTP only reads published catalogs and saved files. A new catalog
becomes visible after every file is saved. The preceding complete generation stays
available during preparation and for at least six minutes after replacement.
Winds retain 37 pressure levels; the PWA interpolates selected MSL/flight levels.
Regional wind blocks group four neighboring levels for route sampling; the
[regional delivery contract](../../src/layers/weather-awc/grids/README.md#regional-wind-delivery)
defines their shared source identity, indexed storage and compatibility.
Weather uses one bounded disk cache, without a database or separate publishing
process. Optional FAA NMS collection has separate durable state and admission.

## NOTAM collection

The [NOTAM guide](../../src/layers/notams/README.md#info-server-integration)
describes the collector, local-query API and integration into this listener,
build and deployment. Its [collection policy](../../src/layers/notams/README.md#collection-and-delivery)
keeps a full local dataset and durable FAA quota history outside the weather cache.
The cache warm/swap procedure must preserve that state and one active collector.
Collection defaults to disabled for new deployments. Staging and production
full-load and delta paths were exercised; see the NOTAM guide's
[production verification](../../src/layers/notams/README.md#production-verification-october-5-2026).
Capacity qualification uses the [captured-input overlap replay](maintenance.md#captured-input-capacity-replay)
under the intended deployment limits. Keep its measured workload and limits with
the release; default settings alone are not capacity evidence.

`GET`/`HEAD /api/notams/airports?faaId=…&icaoId=…` reads the local dataset, accepting
at least one named selector. `GET`/`HEAD /api/notams/navaids?navaidId=…` reads exact
domestic affected-station locations from the same generation. Navaid snapshots
keep a separate query namespace and complete station-location association coverage;
source issues and collection gaps still qualify content coverage. Airport-filed
notices and procedure dependencies are outside that query's scope.
`GET`/`HEAD /api/notams/regions?artccId=…&firId=…` requires at least one published
selector and unions domestic ARTCC and ICAO FIR locations without inventing aliases.
Regional snapshots preserve all source classifications and relevant issues, with
a separate cache namespace. Coverage describes filing membership, not flight
applicability; FIR-only reads retain incomplete association coverage. These requests
never contact FAA. `/api/notams/healthz`
reports NOTAM readiness; `/api/weather/healthz` includes the same `notams` summary.
Disabled/misconfigured collection or no bridged baseline returns 503 for airport
and navaid/regional queries. Retained snapshots return 200 with explicit source time and continuity.

`GET`/`HEAD /api/notams/tfrs` reads a separately prepared national FAA graphical
TFR snapshot. Its background adapter runs independently of NMS enablement and
credentials, normalizing published boundaries, per-area UTC schedules and raw
text. Its next round waits at least three minutes and it persists a bounded,
checksummed snapshot and partial-detail cache under `<NOTAMS_STATE_DIR>/tfrs/`.
A separate writer lock and checksummed admission journal preserve restart cooldowns
and `Retry-After`. Detail downloads run sequentially with one-second spacing;
already completed details survive a failed round. A validated index publishes
independent updates and withdrawals despite failed details, with explicit issues
and any previously published detail at its original check time. HTTP performs no upstream work
and shares the current JSON/gzip representation. Cold reads
return 503, failed index checks preserve the previous snapshot's check time, and the shared weather
health response exposes `tfrs` status. See the owning
[TFR chart contract](../../src/layers/notams/README.md#persistent-tfr-chart) for
source limits, timing, geometry, retention and local validation evidence.

Enable only the chosen environment with `NOTAMS_ENABLED=true` and
`NOTAMS_ENVIRONMENT=staging` (or qualified production). Set
`NOTAMS_CLIENT_ID_FILE` and `NOTAMS_CLIENT_SECRET_FILE` to private readable files.
The FAA workbook's Key is the OAuth client ID. Tokens stay in memory; these values
must never enter `VITE_*`, command arguments, images or source control.
For systemd, use a private credential drop-in such as:

```ini
[Service]
LoadCredential=notams-client-id:/etc/zlayer/notams-client-id
LoadCredential=notams-client-secret:/etc/zlayer/notams-client-secret
Environment=NOTAMS_ENABLED=true
Environment=NOTAMS_ENVIRONMENT=staging
Environment=NOTAMS_CLIENT_ID_FILE=/run/credentials/zlayer-info.service/notams-client-id
Environment=NOTAMS_CLIENT_SECRET_FILE=/run/credentials/zlayer-info.service/notams-client-secret
```

These credential paths assume the unit is named `zlayer-info.service`. An explicit
path also works on systemd 249, which supports `LoadCredential` but does not resolve
the newer `%d` credential-directory specifier in `Environment`. An existing
`EnvironmentFile` overrides `Environment` assignments; if it sets collection to
disabled, put the enabled/environment settings in a later private environment file.

`NOTAMS_STATE_DIR` defaults locally to `.cache/notams`; systemd uses
`/var/lib/zlayer-notams`, separate from `/var/lib/zlayer-weather`. Docker includes
util-linux `flock` and declares a separate `/var/lib/notams` volume; mount that
durably and mount credential files read-only, readable by the container user.
State is partitioned by environment. `budget.json` is a durable pre-request journal;
do not delete or roll it back to repair dataset files. A corrupt/missing journal
blocks collection instead of replenishing quota. Checksummed NDJSON generations
and current/previous/candidate manifests provide independent dataset recovery.
Version 2 admission journals are checksummed, serialize reservation/completion/
backoff writes and preserve token-request cooldowns across restart. Legacy version
1 journals retain their existing deadlines and upgrade on the next write. An
uncertain durable write prevents further source calls from stale in-memory state.
NOTAM and TFR initialization failures retry after their three-minute collection
interval. Only one restore runs at a time; shutdown waits for it and releases its
lock. Lost ownership or uncertain admission writes drain before reinitialization.
Recovery rereads the checksummed journal under the lock; missing/corrupt journals
remain blocked, and retry never grants new quota. Status exposes the retry deadline.
Version 2 generations include resolved records and explicit unresolved source
records in one checksum. Known-record disagreements do not stop independent
updates; blocking disagreements degrade global health, while airport responses
identify relevant issues and separate collection continuity from content coverage. Version 1 is
readable, but rollback after publication needs a version-2-capable backend; never
restore an older quota journal or erase issues to start an old binary. The
[collector contract](../../src/layers/notams/README.md#unresolved-source-records)
owns evidence bounds, scope uncertainty and resolution rules.
Unchanged deltas update only the manifest and reuse records/indexes. The lock owner
collects unreferenced datasets at startup and after publication/candidate disposal;
it retains current, one complete recovery checkpoint and one candidate. A transition
to partial collection preserves the latest complete manifest even when record
contents are unchanged; the [storage contract](../../src/layers/notams/README.md#storage-and-query-indexes)
defines retention and recovery.
Failed replacement syncs preserve live continuity and resume live deltas when eligible.
Completed bulk downloads also retain their exact raw bytes in the latest seven
private `bulk-archive/` entries per environment, with checksums, request times and
acquisition-release identity. Successful publication or parser failure does not
delete that debug archive. It is bounded to 448 MiB of committed raw payloads and
remains separate from the one-file automatic replay checkpoint. Use the bundled
`replay-notam-bulk.js` against a selected sidecar and a new output directory for
offline parsing; it never opens live state or makes source requests. The
[raw retention contract](../../src/layers/notams/README.md#storage-and-query-indexes)
describes rotation, crash recovery and quota independence.
Saved records are checksummed before derived validity/revision upgrades; upgrades
preserve source times and the separate quota journal.

Keep candidate-release warming at `NOTAMS_ENABLED=false`. Stop/drain the old
collector before starting its replacement against the same state. A local kernel
lock prevents concurrent writers on one host; enforce one credential owner across
hosts and separate state directories as well. Data requests are at least three
minutes apart, bulk attempts at least 24 hours apart; failed attempts consume their
reserved slots. Token attempts also wait at least three minutes and all NMS
requests have one-second spacing. Pre-request reservations include a bounded
dispatch window, retained after interruption; successful completion durably
anchors normal cooldowns to response headers. Numeric and HTTP-date `Retry-After`
survive restart. Browser refresh
and weather test spacing never change those allowances. See the owning guide for
size bounds, recovery, staging evidence and remaining source qualifications.

The graphical TFR collector is independent of `NOTAMS_ENABLED`. Candidate checks
must also avoid a second TFR source owner: use the reusable server entry with
`startUpdates: false` to restore and read an isolated saved snapshot. If no live
TFR collector exists, one candidate may prepare its initial snapshot. Stop/drain
that candidate before handing its whole `tfrs/` directory, including admission
and provisioning files, to production. Preserve that journal on later rollouts;
copying only the snapshot would lose the source cooldown.

TFR index checks and XML detail acquisition have separate ages. The collector
revalidates unchanged details before their 15-minute freshness deadline and preserves `detailCheckedAt`
through reuse, failure and restart. Saved schema-1 details without that timestamp
remain readable with unknown age and are reacquired at the next admitted round.
Work is replanned after each download against the complete deferred queue, including
required current-round acquisitions, next admission, the scheduler tick, the index
request and every queued detail deadline. Expiring reusable details move ahead of
required work when that work would exhaust their headroom. Failed rechecks remain
required even after the index shrinks. Each member receives at most one attempt per
round per ID/revision; slow/failed work never extends the freshness limit. A validated
index publishes immediately, with explicit issues for pending details and immediate
withdrawals. Its three-minute clock starts at index acquisition, is serviced between
detail requests, and is independent of the conservative durable restart cooldown.
Healthy detail queues can start before the next index deadline when their complete
queued workload needs the headroom, without polling the index early. Completed
rounds durably admit restart at the next index/spacing boundary; interrupted
requests retain the provisional crash margin and source backoff.
Each verified detail saves and publishes immediately without advancing index time
or changing membership. Failed work cannot undo already committed evidence.
The HTTP encoding cache follows publication identity so independent detail updates
cannot remain hidden behind the previous index timestamp.
`detail-recheck-due` qualifies overdue/unknown detail even between index checks;
per-notice failures retain their original detail time and do not block other
validated index updates. An index containing an older revision than published,
unresolved or privately saved detail is rejected as a whole: it cannot establish
withdrawals or advance the snapshot's check time. This guard survives restart;
the retained snapshot reports `refresh-failed` until a valid round succeeds.
An otherwise valid detail with conflicting XML and NOTAM-text validity retains
both as `issues[].validityConflict`, without asserting either activation window.
Fresh conflicts alone set `tfrs.sourceConflictOnly`: health reports partial
coverage and a warning, and the artifact probe independently validates the
evidence. Unknown/missing detail, stale evidence, and collection or storage
failures still block readiness. Retries and restart admission use the existing
budget; no per-notice waiver or extra FAA request is introduced.
See the [TFR chart contract](../../src/layers/notams/README.md#persistent-tfr-chart)
for the wire and PWA review behavior.

AWC advisory envelope validation is independent of member interpretation. A
complete source envelope can publish valid advisories alongside explicit issues;
health reports `coverage: partial`, `unresolvedRecords` and `incomplete-advisories`
without mislabeling the source as unavailable. Validation errors preserve
`invalid-source` through the cache boundary. Saved partial coverage survives
restart and clears only when a successful replacement resolves those issues.
Availability, source-check time and coverage describe the same committed cache
publication, whether a background refresh or an HTTP miss initiated acquisition.
Authenticated restoration recovers that publication's coverage without freshening
it; late reads and refresh completions cannot overwrite a newer summary. Failed
refreshes remain visible until successful acquisition, including HTTP-triggered work.
Missing advisory classification metadata is not itself incomplete coverage when
the native bulletin proves the required display category. Source properties remain
unchanged; conflicting or unproven classifications still block readiness as explicit
issues. The [AWC guide](../../src/layers/weather-awc/README.md#acquisition-freshness-and-persistence)
describes classification evidence, date-line geometry normalization and versioned partial delivery.
Each family's health `interpretation` summarizes accepted records, classification
bases, unsupported SIGMET bulletins and legacy records without provenance. It also
reports issue counts by reason/detail and at most five bounded issuer/identifier
examples, including the geometry validation rule when recorded; raw evidence stays
in the advisory artifact. Older issues without that optional rule remain readable.
Partial-publication `errorDetail` gives a bounded count and example on the HTML
health page; an active refresh failure takes precedence over that explanation.
Unexpected geometry-library exceptions report `processing-failed` and retain the
prior publication at its original age. They cannot publish a partial replacement
claiming source-geometry errors or quarantine otherwise valid source inputs.
The summary derives from
the authenticated committed publication on both acquisition and restart, clears
on invalid publications, and cannot imply a newer check time or complete coverage.
Recovered/unspecified classification is diagnostic information, not a readiness
failure. Missing coverage and conflicting evidence remain blocking.
An unavailable/invalid advisory publication has unknown coverage, never a complete
empty result inferred from the absence of an issue count.

Airport HTTP delivery uses a 128-entry/32 MiB bounded cache for JSON and shared
gzip output, invalidated on any source-status change. The 16 MiB response limit
is enforced while constructing it. At most 16 NOTAM responses can be encoding or
waiting on clients; excess demand returns local 503/`Retry-After: 1`. NOTAM health
remains outside that delivery limit. Neither local overload nor an uncached query
initiates FAA work.

Weather delivery has its own limit of 32 responses, held through upstream misses,
encoding and slow clients. Excess demand returns local 503/`Retry-After: 1`.
Health checks bypass both delivery limits; the HTTP server accepts at most 512
connections. Weather readers cannot occupy the NOTAM delivery slots.

## Run locally

`npm run dev` forwards weather and NOTAM reads to `https://zlayer.tedyin.com`, reusing
its prepared data over HTTPS. It starts no local backend. To develop this
service, use Node 24+ with Linux `flock` (util-linux) and run `npm run info:serve`
separately from the repository root. The graphical TFR collector needs its lock
even when NMS is disabled. It listens on
`127.0.0.1:8787` with `.cache/weather/`. Start the PWA with
`INFO_API_ORIGIN=http://127.0.0.1:8787 npm run dev` to opt into that local backend.

`/api/weather/healthz` separates process status from each product's readiness,
source times, preparation progress and failures. Use the
[deployment readiness checklist](#deployment-readiness) before serving a release;
`ok: true` alone is insufficient.

Open `/api/weather/healthz` in a browser for a compact, automatically refreshed
view of that assessment, including source freshness and NOTAM conflicts. Clients
without an explicit HTML preference continue to receive JSON; the page's JSON
link opens `?format=json`. See
[status-page behavior](maintenance.md#health-and-diagnostics) for refresh and
connection-failure handling.

The [maintenance guide](maintenance.md) describes the aggregate readiness policy,
durable full-sync history, bounded source diagnostics, runtime measurements and
focused workload replay. Expected source coverage gaps and ordinary cache eviction
remain distinct from failures of freshness, publication or collection continuity.

Restart and unchanged-source reuse authenticate referenced prepared files,
including both stored HTTP encodings. Readiness requires the catalog and its
required artifacts to remain present. Progs and grids require complete families;
NDFD's explicit unpublished stops remain valid gaps; radar requires the national
scan and prunes unavailable terminal/history files. Detected disk damage is
repaired by the background updater even when upstream bytes are unchanged.

HTTP delivery is classified once in `weather-resources.ts` as query, catalog or immutable
artifact. Only queries can enter on-demand acquisition. Catalog marker checks and
missing-resource responses use that classification, not repeated URL inspection.
Worker replies distinguish invalid bytes, future source timestamps and retryable
processing failures; only explicit source failures suppress an unchanged radar
digest. MRMS and NDFD PNG validation share a bounded scanline preflight and reject
unsupported compressed metadata before pixel decoding. Upstream admission uses
a bounded FIFO with one spacing timer, woken by completion or cancellation.
Spacing and admitted backoff durations use a monotonic clock; wall-clock
corrections neither stall requests nor shorten a source-requested backoff.

## Source and cache contract

| Request | Content | Cache age |
| --- | --- | --- |
| `/api/weather/metars.geojson?ids=…` or `?bbox=…` | Original AWC METAR GeoJSON | 30 seconds |
| `/api/weather/tafs.json?ids=…` or `?bbox=…` | Original AWC TAF JSON | 60 seconds |
| `/api/weather/airport-stations.json` | AWC daily station reference: international map entries plus US METAR/TAF service references | Six hours, shared across queries and restarts |
| `/api/weather/advisories/gairmet-v3.json` | Complete normalized G-AIRMET package, including independent cycle overlap | One-minute bulk checks; retained for at most ten minutes from source publication, with original time and visible refresh errors |
| `/api/weather/advisories/gairmet.json` | Legacy single-cycle projection; omitted overlapping members are explicit issues | Same acquisition and original timestamps |
| `/api/weather/advisories/{sigmet,cwa}.json` | Normalized advisories | 60 seconds |
| `/api/weather/pireps.json` | Complete original PIREP/AIREP XML members in a source snapshot | Background minute checks; retained for ten minutes from source publication; HTTP never acquires upstream |
| `/api/weather/radar/latest.json` and `/api/weather/radar/<site>/<time>-<hash>.json` | MRMS/NEXRAD composite and TDWR numerical contours, with recent history | Background checks every minute; immutable prepared scans, two-hour history and 15-minute observation-age limit |
| `/api/weather/radar/motion/latest.json` and `/api/weather/radar/motion/<hash>.json` | NOAA STI projected cell tracks, with individual station observation times | Independent background rounds; prepared snapshots with accumulated two-hour history |
| `/api/weather/progs/{analysis,forecast}.json` | Small catalogs of complete prepared AWC/WPC chart families | Source checks every five minutes |
| `/api/weather/progs/{analysis,forecast}/<sha256>.json` | Immutable native-vector pressure chart | Protected while referenced; released files expire at ten minutes within the shared byte budget |
| `/api/weather/progs/global-pressure.json` and `/api/weather/progs/global-pressure/<sha256>.json` | Complete GFS 0–72h global pressure catalog and immutable 4 hPa contours | Five-minute source checks; selected-frame PWA loading |
| `/api/weather/progs/coverage.json` and `/api/weather/progs/coverage/<sha256>.png` | Independent NDFD weather-image catalog with explicit unpublished stops, and authenticated AWC PNGs | Source checks every five minutes; 30-second failure retry; immutable images retained within the shared budget |
| `/api/weather/grids/{clouds,icing,winds}.json` | Latest complete prepared generation | Up to 24 hours; original source times retained |
| `/api/weather/grids/<product>/<run>-<lead>-<level>-<identity>.zwp.gz` | Immutable native numeric grid; wind levels use `p<pressure-hPa>` or `agl10` | Protected while referenced; released files expire at one hour within the shared byte budget |
| `/api/weather/grids/winds/<run>-terrain-<identity>.zwt.gz` | Same-run model terrain for PWA masking | Protected while referenced; released files expire at one hour within the shared byte budget |
| `/api/weather/grids/winds/<run>-<lead>-<level>-<identity>.zwb/<tile>.gz` | Regional terrain, surface anchor or four-pressure-level block read from a prepared indexed archive | Same generation protection and one-hour released-file retention as native planes |

The airport-station route admits no query parameters or ranges. It bounds upstream
gzip and normalized JSON to 2 MiB each, decompressed input to 8 MiB and source records
to 20,000. It retains source publication/check times and a source hash, excludes
non-reporting stations, and exposes invalid-coordinate identifiers separately.
`stations` preserves the international map list; `usStations` supplies domestic
service references for nearby weather. The transformed cache identity changes
when this projection changes, so older international-only responses cannot mask
the US extension after a server update.
Cold concurrent reads share one acquisition; failed refreshes do not replace the
saved response. This optional reference is demand-driven and does not gate weather
readiness or start a background warmer. The
[Navigation guide](../../src/layers/navigation/README.md#international-airport-weather-stations)
owns the PWA projection and retention behavior.

The [PIREP guide](../../src/layers/weather-awc/pireps/README.md) owns aircraft-report
source delivery, bounds and PWA interpretation. The server validates the complete
XML envelope and publishes every original entry without field interpretation,
location filtering or deduplication. `pireps` health reports publication freshness,
source record count and refresh failures; the release probe checks the source
snapshot and readiness. The PWA owns decoding, location recovery and the list of
reports it cannot plot. Those display outcomes do not affect delivery health.

Raw AWC and model index/range acquisition is internal; the API exposes no upstream
proxy routes. G-AIRMET reads the official minute-updated `gairmets.cache.xml.gz`
once for all 0/3/6/9/12 h leads, validates the complete envelope and each supplied cycle,
and preserves freezing contours and original XML fields. Last-Modified caps the
source-check time; stale/future/undated publications, older retained-source times
and per-issuer cycle regressions fail visibly. The captured source comparison and XML
representation rules live in the [AWC guide](../../src/layers/weather-awc/README.md#acquisition-freshness-and-persistence).
METAR/TAF batching, nearby reference selection and report interpretation remain in their plugin.
Station requests allow up to 100 IDs or one bounding box. Unknown hosts, paths,
parameters and multipart ranges fail locally. Only METAR/TAF 204 responses become
empty report results. Advisory GeoJSON requires a successful document, including
an explicit empty feature collection. Atomic G-AIRMET bulk files have declared
member counts and a 2,000-record bound; the 400-record rejection threshold remains
limited to API query results. Unsupported bulk members are retained as explicit issues.
METAR features and TAF records pass the same shared document guards used by the
PWA before caching or delivery. Valid source bytes and extra source properties
are preserved on pass-through queries; malformed records reject the complete response.

Latest METAR station requests (without `hours`) additionally share individual
station results and in-flight checks across different ID lists. A new viewport
requests only its unchecked stations from AWC. Successful empty checks also
participate. The station index retains at most 5,000 entries and 16 MiB of estimated
UTF-16 report/key weight; it is disposable, process-local and separate from the
disk response cache. It evicts least recently used entries and rejects expired or
future check times. Complete responses still use the existing 4 MiB delivery bound,
32-fill admission, upstream queue, disk cache and shutdown lifetime.
Merged responses retain every original feature and source property for the
requested stations; unidentified or unexpected stations fail the response.
Their `X-Weather-Checked-At` is the oldest contributing source check, including
empty results, and reuse never extends the 30-second lifetime. History (`hours`),
area and TAF requests retain their original query path and semantics.

The server discovers the newest complete horizon within six preceding hourly
cycles. Clouds/winds cover F00–F18; IFI covers F001–F018 at all 60 native altitudes.
Wind catalogs contain 37 native pressure levels and one 10 m wind anchor per hour.
The anchor selects UGRD/VGRD from the same pressure-file index and derives its MSL
height from the shared model terrain; it acquires no additional temperature field.
All anchors are prepared before the new catalog is published. Pressure levels support all 71 PWA
altitude/flight-level selections without producing 71 derived grids on the server.
Each candidate must supply every required index, selected field and same-cycle
terrain before it is accepted. For HRRR, publication gaps or invalid indexes try
the same run once on NOAA's AWS mirror before trying an older cycle. The entire
accepted horizon, including terrain, is validated on that mirror; index hashes,
object validators and mirror identity remain pinned through conversion. IFI fields
have no alternate source, but their same-cycle HRRR terrain independently tries
the AWS mirror after a publication or validation gap. Accepted catalog check times
include only the selected dependencies; a rejected terrain observation cannot age
the replacement. Outages and rate limits fail without probing more cycles or
mirrors. Expected missing index probes do not produce error logs; invalid indexes
log the rejected cycle, provider and rule even when an older run is usable.
Exhausted discovery and failed pinned preparation errors are also logged.
Artifacts stay pinned to their cycle, lead,
altitude and converter/source identity. A missing HTTP artifact returns 404;
it never starts discovery or conversion.
HRRR normally uses Google's bucket and falls back to the
[NOAA-managed AWS HRRR bucket](https://registry.opendata.aws/noaa-hrrr-pds/) after
a publication/validation gap. Each run uses indexes and ranges from the same
provider, including model terrain; IFI fields use NOMADS and pin their separately
qualified HRRR terrain provider. Pinned selections never switch providers. The
[October 21 truncated-object fixture](../../test/fixtures/hrrr-truncated-2026-10-21/provenance.json)
captures a complete index beside an 80 MiB Google object, while NOAA's alternate
object contains 419,917,396 bytes. The mirror indexes also differ in unselected
parameter spellings, so borrowing an index or ETag across providers is forbidden.
Health reports the committed `sourceMirrors` and in-progress `candidateRunTime`.
An index is limited to 512 KiB, a GRIB range to 8 MiB, and a prepared
plane artifact to 16 MiB. Regional wind archives are bounded to 128 MiB; each
served compressed block and its decoded body to 2 MiB. Exact HTTP 206 range/length and GRIB envelope checks precede
model/field/level/geometry validation. A source-index change cannot satisfy an older artifact identity.
Discovery also reads the model object's HEAD metadata with intermediary
revalidation. Strong ETags pin HRRR; IFI currently supplies Last-Modified and
object length instead. Those versions enter catalog, artifact and raw-range
identities. Range requests carry If-Match or If-Unmodified-Since, and the response
validator and complete-object length must agree. A precondition failure triggers
rediscovery. The IFI fallback relies on the publisher changing Last-Modified with
content, cannot detect changes preserving both time and length, and excludes
modifications within the preceding minute. Previously prepared catalogs without
versions remain usable during replacement and offline restoration. The optional
version `mirror` field identifies the qualified HRRR alternate. Existing artifact
identities without it are unchanged. Previous code can restore the newly prepared
files because their complete frame identity already includes the version object;
it may discard alternate raw inputs and rediscover its own supported sources.
Internal ranges without an index hash have a 60-second cache lifetime.
Adjacent model records from the same index share downloads of at most 8 MiB through
the existing source cache. Each GRIB envelope in the combined range is validated;
the processor extracts exact indexed records before decoding. Gaps, changed index
or object identities and open-ended final records start separate downloads. Preparing other
altitudes reuses those blocks instead of requesting each field separately.
Explicit GRIB decoder failures carry the rejected record back from the worker.
The processor quarantines that exact cached block and shares its retry backoff;
it cannot delete a newer replacement. Worker crashes and local processing failures
do not implicate source bytes. The prior published generation remains available.

The updater has one job per product. A running preparation keeps its pinned
candidate, and short transport failures resume it after thirty seconds while the
previous catalog remains available. A retry rediscovers once the candidate's
source check is six minutes old, its forecast horizon has ended, or its check
time is in the future. Clock rollback also resets the retry deadline. Rediscovery
reuses authenticated artifacts with unchanged source identities and nonfuture
check times; completed conversions remain reusable. Changed, removed or invalid
source data, including malformed GRIB envelopes and incorrect ranges, trigger
discovery on the next attempt. Discovery cannot replace a published run with an older
one, including after restart; same-run source corrections remain eligible. A
publication whose check time became future dated after clock rollback cannot
block a valid replacement. Progs and advisory schedulers also reset their source
check deadlines on rollback, and cached failures remain bounded by their retry delay.
Rejected older runs leave the catalog's source-check time unchanged and report an
update error. After a complete publication, the next source check is
six minutes later, covering the PWA's five-minute refresh and request lifetime.
Restart authenticates the saved generation and waits out the remaining six-minute
interval from its source-check time instead of immediately rediscovering a fresh
generation. Repeated identical preparation errors log only on a change; health
continues reporting the active error and next attempt.
SIGMET/CWA refresh independently every thirty seconds when their cache age expires.
G-AIRMET checks the bulk file once per minute after success, with 30-second failure
retry and upstream backoff. Its source and prepared output are retained within the
existing ten-minute freshness bound; acquisition cadence and delivery lifetime
are independent. Reads preserve the publication timestamp and do not trigger more
acquisition while that package remains available. Refresh errors still fail health
and the strict probe; at the age limit, the retained package becomes unavailable.
The three published advisory files are protected from raw-input capacity eviction.
Restoring the former G-AIRMET API source forces immediate bulk acquisition while
protecting the prior complete file through the transition and its legacy TTL.
Advisory preparation normalizes declared polygon closure before strict topology
validation, preserving raw evidence and deriving fill/outline from the same rings;
the [owning guide](../../src/layers/weather-awc/README.md#acquisition-freshness-and-persistence)
defines the supported source forms and limits.
Progs opts its catalog, chart and coverage-image resources into upstream cache
revalidation. This affects acquisition headers only; shared local cache reuse,
source cadence and backoff are unchanged. Revalidation does not authorize an
older catalog or renew a rejected publication's age; see
[Progs acquisition](../../src/layers/weather-awc/progs/README.md#acquisition-and-recovery).

Up to two Node workers, capped by the host CPU count, acquire and convert native
fields. Updaters submit bounded batches to that shared pool; one remaining product
can use the whole pool without increasing overall concurrency. Each job has a 150-second deadline and bounded GRIB inputs; idle workers
exit after thirty seconds. Each worker reuses geometry/terrain, and the source
block plan is computed once per candidate. Fields within one admitted conversion
share a single authenticated read per block, including disk-cache hits. Those
buffers are released with the job, rather than retained across conversions.
Terrain is decoded and validated once per retained source identity, then shared
as an already checked view of its artifact. Each worker retains at most two terrain
artifacts and one sampling map. Wind rotation reuses Float64 coefficients for that
map, invalidating them when source geometry, target geometry or vector orientation
changes. The rotation table costs 16 bytes per output cell (25.4 MiB for CONUS)
per worker. Packing validates and encodes each band in one pass, then copies it
into the existing little-endian artifact; nonrepresentable bands keep Float32.
Temporary compact bands add at most 12.7 MiB for a CONUS wind slice. These bounds
replace repeated arithmetic and validation without increasing worker admission.
No selected-altitude slices or full vertical cubes are produced here.
After native preparation, wind jobs group up to four already prepared pressure
planes into 128-cell regional blocks. They reuse the same worker pool and acquire
no NOAA records. One indexed file per group/hour stores precompressed regional
members, with a separate same-run terrain archive and hourly surface-anchor
archives. HTTP streams a member by authenticated offset/length/checksum; it never
decodes or assembles a wind response. Both full planes and regional archives must
be saved before a `windBlocks: 1` catalog is published or restored.
The [grid guide](../../src/layers/weather-awc/grids/README.md#browser-source-and-cache-contract)
describes numeric formats and validation.

The default **16 GiB / 5,000-entry** cache covers prepared artifacts and disposable
source responses together. The former 8 GiB default replaced 4 GiB after concurrent
forecast replacement and radar retention filled it. Regional wind views add roughly
another copy of wind payloads; the 16 GiB default gives published and replacement
generations room alongside other products. Indexed groups add 210 files per full
surface-capable wind generation, rather than 21,840 separate regional cache entries.
Explicit smaller deployment overrides remain unchanged and must be reassessed
before enabling the new server. Defaults are not a capacity
qualification: the entry limit can evict useful files even with byte headroom.
Size deployments with `WEATHER_CACHE_MIB` (8–1,048,576 MiB) and
`WEATHER_CACHE_ENTRIES` (1–1,000,000); both limits apply independently. Provision
headroom for all useful source inputs, prepared runs and concurrent replacement
on the filesystem backing `WEATHER_CACHE_DIR`, not merely elsewhere on the host.
Disk capacity does not increase the worker pool or process memory allowance;
entry metadata remains in memory. Host-specific budgets and mounts belong in
private operations.
Published, preceding and building generations are protected;
raw inputs and older runs are evicted first. A replacement that cannot fit fails
without deleting the published generation. Files are atomic and checksummed;
serialized publication reserves space before writing. Completed catalogs carry
`X-Weather-Catalog: complete-native-v2`; compatible v1 publications remain readable
and restorable. The version change makes an older backend reject the expanded
publication on rollback and rediscover a generation it can serve, rather than
advertise regional files its cache restore removes. Installed PWAs do not interpret
this server marker. Startup authenticates their listed files
before accepting them; malformed cache metadata and incomplete catalogs are discarded and rebuilt in the
background. A cold installation has no ready catalog until initial preparation
finishes. It must be prepared before production cutover.

Immutable artifact availability is independent of source freshness. Referenced
files remain readable beyond their product's ordinary retention age, including
across restart; unchanged source checks do not rewrite their bytes or timestamps.
Catalogs and raw responses still expire at their original TTLs. Unprotected grid
artifacts expire one hour after their original source check, allowing reuse within
a model cycle; WPC Progs and coverage artifacts expire at ten minutes, and radar and
motion artifacts at six minutes. Current/building generations, published radar
history and each owner's preceding-catalog grace remain protected regardless of
those ages. Startup applies current artifact retention to saved metadata and
restores every owner's references before expiry or capacity cleanup, including
when an earlier owner repairs its catalog during startup. Byte and entry limits
are enforced before opening the listener. If the protected working set exceeds
a reduced limit, startup fails without evicting its published files.

The shared cache saves preceding-catalog grace in `retention.json` before replacing
a catalog: six minutes for grids/radar/motion and ten for Progs/coverage. The same
publication queue serializes the atomic retention write and catalog replacement.
A retention-write failure leaves the preceding catalog committed; a later
publication failure can leave only extra, bounded grace. Restart restores the
original deadlines, including across repeated restarts, without changing artifact
bytes or source times. Only existing immutable files can receive this protection.
The metadata is bounded to 16 MiB and expired or missing references are removed
on subsequent publication. Invalid retention metadata is logged and ignored as
damaged cache state; it cannot grant arbitrary protection. This file belongs to
the disposable weather cache, separate from FAA admission journals.

Publication sweeps expired, unprotected entries at most once per minute, even
below capacity. Larger budgets preserve useful data without accumulating expired
files indefinitely; source lifetimes and freshness do not change. Capacity cleanup
uses maintained access order instead of sorting the entire cache for each write.
It seeks five percent headroom in the exhausted dimension, capped at 64 MiB or
256 entries; protected files take precedence over that target.
Health's `cache` includes `maxBytes`, `maxEntries`, `expiredRemovals`,
`capacityEvictions` and `capacityTrims` (pressure-cleanup passes).
Removal counters reset on restart and count files removed by cache trimming:
`capacityEvictions` counts unexpired entries removed for space, while
`expiredRemovals` counts expired entries reclaimed by a sweep or capacity trim.
Startup rejection of invalid/expired files, replacement and integrity-repair
removals are not included.

`cache.products` reports entry/byte totals, shared load attempts/failures and both
eviction counters with bounded product labels. Load counts measure new cache
fills, including preparation for query-based products, rather than HTTP requests
or every conversion; coalesced readers share one attempt. Shared HRRR and IFI
inputs and Progs catalog/source inputs have their own groups. Accounting updates
as files change, so reading health does not scan every cache entry.
`cache.publicationWait` uses fixed timing buckets for time waiting to begin a
serialized publication; `active` is the number of waiting publications. It excludes
the publication's own compression and disk work. Counters/timings reset on restart;
entry and byte totals include restored files.

HTTP forecast requests perform no upstream work. Numeric files stream from disk
with bounded buffers, without a conversion queue or whole-response allocation.
Catalogs keep their original source-check, run and valid times; reading a file
cannot advance freshness. Clients validate the supplied artifact identity and
compressed-byte SHA-256 before accepting data. The PWA keeps its own offline cache.

Source acquisition remains bounded independently of viewers: AWC starts at most
once per second (two in flight), NOMADS every 600 ms (four), and Google HRRR every
100 ms (four), with upstream 429/503 backoff. These limits apply to background
forecast preparation and report/advisory misses, never to saved forecast reads.
METAR/TAF preserve their query-based shared caching; they do not enter the numeric
preparation workers.

429/503 backoff honors the full numeric or HTTP-date `Retry-After`, without a
five-minute ceiling. Numeric overflow saturates at the latest representable date
instead of permitting an early retry. Weather queue backoff lasts for the process
lifetime; the NMS and graphical TFR collectors persist their admission deadlines.

`Cache-Control: no-store` prevents intermediary caches from extending freshness.
Cached JSON of at least 1 KiB stores a gzip representation beside the original
bytes during atomic publication (when smaller). Both encodings count toward the
disk ceiling. HTTP streams the negotiated representation without buffering or
recompressing it, and HEAD reads only metadata/stat information. Content digests
are verified with bounded read buffers on the first body read after restart or a
file-stat change; clients also authenticate their complete artifact. Forecast warmer
completeness checks reuse this authentication while file size, modification time
and change time remain unchanged, avoiding body reads and hashing every six minutes.
Restarted or changed files authenticate both raw and gzip bytes before reuse;
missing or damaged files return to preparation. Older saved
files without a compressed representation stream unchanged until replaced.
Query-based reports and advisories use the same saved representations and streaming
path. If optional cache persistence fails, coalesced readers share compression of
the fetched body. Internal raw reads validate the stored file length before
allocating a body buffer and reject truncated or appended files. Already compressed numeric
slices are sent unchanged. Responses carry `X-Weather-Cache` and the decoded
response payload's byte SHA-256; grids also carry their converter/source identity.
HTTP forecasts always report HIT; query-based report/advisory misses can report MISS. No request bodies are logged.

Query responses must still be current after persistence and before HTTP headers
commit, including optional-persistence fallback compression. File opening and
background body reads also recheck their source age after disk work. Crossing the
delivery TTL returns an unavailable response rather than an expired success;
original source timestamps are never advanced to cover queue or disk delays.

## Surface analysis and Progs

`progs.ts` shares AWC's public Progs catalog acquisition between independent
analysis and forecast background updates; `progs-coverage.ts` independently
publishes companion NDFD images. Both use this service's shared source queue and
disk cache. Chart preparation runs in `progs-worker.js`, and PNG validation in
`progs-coverage-worker.js`, outside the HTTP event loop. HTTP serves the resulting
catalogs and immutable files without acquiring or processing upstream data.

The Progs guide describes [pressure-chart acquisition and recovery](../../src/layers/weather-awc/progs/README.md#acquisition-and-recovery)
and [NDFD coverage](../../src/layers/weather-awc/progs/README.md#precipitation-and-weather-coverage),
including source interfaces, publication markers, format limits, polling/retry
intervals, retention, migration and rollback/correction rules. It also describes weather
meaning and PWA selection, rendering and recovery.

### Global pressure

The independent GFS updater publishes `/api/weather/progs/global-pressure.json`
and content-addressed JSON frames beneath `/api/weather/progs/global-pressure/`.
HTTP serves prepared artifacts only. `healthz.globalPressure` reports its own
readiness, model run, horizon, source check and errors. It acquires only the
version-pinned PRMSL GRIB range, reuses raw inputs, and prepares one frame at a time
in a cancellable worker. See the [owning Progs contract](../../src/layers/weather-awc/progs/README.md#global-sea-level-pressure)
for coverage, cadence, validation, retention and client behavior.

## Deployment

Place the info backend behind the app's HTTPS reverse proxy, forwarding
`/api/weather/` and `/api/notams/` to its private listener. Browser requests stay
same-origin, including local development through Vite. No public backend port or
browser CORS setup is needed. Direct `/weather/` source proxies remain retired.

The [Docker web-host example](../../docs/development/deployment.md#docker-hosting-and-staged-migration)
uses Caddy on the same Linux host to reach the backend's loopback listener directly.
The backend can remain under systemd or run in a separate container with its port
published only to loopback. For a separate backend host, the optional nginx example
uses a [managed SSH tunnel](zlayer-info-tunnel.service) from proxy-host loopback
port 8788 to backend loopback port 8787. Moving the web tier does not require a
second collector or a weather/NOTAM state migration. Keep live host details in
[private operations](../../docs/development/deployment.md#public-configuration-and-private-operations).

### Deployment readiness

Use the same checks on the backend's loopback listener, through the candidate
proxy or tunnel before cutover, and through public HTTPS after activation:

- Require `healthz.forecasts.clouds`, `.icing` and `.winds`, both `healthz.progs`
  families, `healthz.progsCoverage`, and `healthz.globalPressure` to report `ready: true`.
- Require every weather source in `healthz.readiness.sources` to be available and
  fresh with no active refresh error. This includes all three advisory families.
  Expected partial radar/motion coverage and unpublished NDFD stops remain allowed.
- Require a fresh, complete PIREP source snapshot. Per-entry quality flags and
  interpretation failures belong to the PWA and do not make source delivery
  incomplete; acquisition, envelope and freshness failures still fail readiness.
- Require a fresh TFR index and validated detail. Documented, freshly acquired
  XML/text validity conflicts may remain as explicit warnings and partial
  coverage; all other detail failures and stale conflict evidence block. The
  probe checks the delivered snapshot rather than trusting health qualification.
- Read `/api/weather/airport-stations.json` through the same origin used by the
  PWA. Require a valid, nonempty station catalog with a source check within six
  hours and publication no more than one minute in the future. This deployment probe exercises the
  demand-driven endpoint; station discovery does not gate forecast health.
- Read reports, all three advisory snapshots, and a prepared numeric slice for
  each model. Require every delivered advisory snapshot to have no unresolved
  issues; an earlier health response cannot establish a later snapshot's coverage.
  Read both pressure-chart catalogs and a referenced chart file from
  each family, plus the coverage catalog and a referenced PNG. Verify chart/PNG
  lengths and hashes against their catalog references. Unpublished coverage images remain
  explicit gaps and do not prevent a complete catalog from being ready.
- Check that repeated reads and restart hits preserve bytes and source-check
  timestamps. Review failures with `journalctl -u zlayer-info`.

The bundle includes a read-only check for these routes and authenticated artifacts:
`node tools/info-server/dist/check-info-api.js https://your-app.example disabled`.
Use `staging` or `production` instead of `disabled` when that NOTAM environment
is enabled; the check requires a ready, complete feed and valid local airport
and navaid/regional responses, including the echoed selectors. A missing navaid
or regional route fails deployment readiness. Readiness requires model runs less than three hours old, grid source
checks less than 90 minutes old and a remaining forecast horizon. Chart/coverage
checks must be less than ten minutes old, with analysis less than six hours old
and future forecast stops. National radar observations and source checks, motion
collection/source checks and at least one motion observation must be less than
15 minutes old. A current motion scan with no storm tracks passes; an empty or
stale scan collection does not. Metadata checks tolerate at most 30 seconds of
clock skew; model, analysis and observation times cannot be in the future.
The check also requires a valid, fresh national TFR snapshot, including when NMS
is disabled. These are deployment gates; retained data can still be served with
its original times when a source becomes stale. A complete older forecast may
remain available while its replacement is preparing, but availability and progress
do not satisfy the freshness gate. An NMS feed with complete collection continuity
and blocking unresolved source records likewise fails the strict readiness check.
Fully evidenced association metadata affecting no supported query remains visible
as an informational notice, including after expiration, and needs no allowance.
The status page names the blocking record count separately from metadata
discrepancies affecting no supported queries. A metadata-only row says
`Partial source metadata`; actual blocking records still show `Partial coverage`
and require attention. These labels do not change the health JSON or query gates.
Other historical conflicts remain warnings; legacy feeds without `blockingRecords`
treat all issues as blocking. Retain that distinction in rollout evidence. Enabled NMS also requires an available
reconciliation summary without an active error; fresh deltas do not clear failed
full-sync or diagnostic-history checks. The [maintenance guide](maintenance.md#focused-qualification)
defines the explicit age and source-issue exceptions, which do not waive these errors.
Run the check on the candidate loopback listener before activation and on public
HTTPS afterward.

### Service installation

Build from the repository root with installed dependencies:

```bash
npm ci
npm run info:build
```

Install a supported Node 24 runtime at `/opt/zlayer-info/node` (or adjust
`ExecStart` in the supplied unit). Copy the complete `tools/info-server/dist/`
contents to `/opt/zlayer-info/releases/<release>/` and atomically point
`/opt/zlayer-info/current` at that directory. The build includes its module
package metadata, the process entry, reusable `server.js` entry, all worker entries and shared algorithms; production needs no npm
installation. Keep previous releases for rollback.

```bash
sudo install -m 644 tools/info-server/zlayer-info.service /etc/systemd/system/zlayer-info.service
sudo systemctl daemon-reload
sudo systemctl enable --now zlayer-info
curl --fail http://127.0.0.1:8787/api/weather/healthz
```

The base unit starts at boot after network setup, runs with a dynamic unprivileged
user and a persistent `/var/lib/zlayer-weather` cache, and restarts five seconds
after an unexpected exit. A listener failure stops background work and exits unsuccessfully
so the service can restart. The unit caps the shared server at four CPUs and 4 GiB RAM, with
lower CPU/I/O priority for other host services. Restart attempts remain enabled during a prolonged failure; no SSH login or user
session is required. Subsequent releases switch `current`, restart the unit, and
must meet the [readiness checklist](#deployment-readiness).

Two forecast workers reduce overlapping decoded-grid allocations without reducing
grid or chart resolution. Independent radar/chart workers and resident NOTAM
generations share the process allowance; the default is not a measured capacity
guarantee. Size any deployment override from `MemoryCurrent`, `MemoryPeak` and
the cgroup's `memory.events` across forecast replacement, radar backfill and a
NOTAM full sync after rollout; a short local replay is not a production soak test.
The isolated `replay-info-capacity` workload includes native conversion followed
by regional pressure/terrain archive preparation, concurrent with radar and NOTAM
work. It accepts pre-upgrade pressure-only captures and records regional identities
and completion counts. This bounded overlap check does not measure a complete
forecast generation's preparation deadline or retained disk footprint.

For a compatible update, validate restoration using the reusable `server.js` entry
with independent copies of weather and NOTAM state, `startUpdates: false`, and a
`fetch` implementation that rejects source requests. Do not give an offline
candidate production credentials. `NOTAMS_ENABLED=false` alone is insufficient:
the graphical TFR collector runs independently of NMS enablement.

Live preparation for an initial publication or converter migration needs an
isolated cache and a qualified single owner of source collection. Stop and drain
the old service before transferring ownership, keeping both NMS and TFR durable
state and admission journals intact. Never let two processes write one cache or
collect concurrently using copied production credentials. Verify persisted-format
compatibility, retain private build/source hash receipts, then switch the release.
Deployment uploads only the compiled bundle and private qualification evidence.
Rollback selects compatible previous code while retaining the latest durable state and quota history;
a forensic state backup must not replenish request allowances.

For a separate backend host, install `zlayer-info-tunnel.service` on the HTTPS
proxy host, a restricted SSH key at `/etc/zlayer-info-tunnel/id_ed25519`, verified
backend host keys at `/etc/zlayer-info-tunnel/known_hosts`, and an environment file
`/etc/zlayer-info-tunnel.env` containing `INFO_SSH_TARGET=user@host`.
The backend SSH account should allow forwarding only to `127.0.0.1:8787`.
Enable the tunnel with systemd; it reconnects automatically and binds only to the
proxy host's loopback. Apply the [readiness checklist](#deployment-readiness) through
`127.0.0.1:8788` before changing nginx. A web-tier/tunnel cutover can keep the same
backend running. Moving the backend itself requires the single-owner state handoff
above; a second directory or host does not create a separate source allowance.

Add
[info-api.nginx.conf](../../docs/development/info-api.nginx.conf) inside
the app's TLS server block, run `sudo nginx -t`, and reload nginx. Keep the service
on loopback. The matching PWA uses `/api/weather/`; direct `/weather/` proxy locations
are retired. The server and app have no raw-proxy fallback.
The earlier native-pressure API migration requires its matching PWA: the pre-native PWA
requests server-interpolated wind altitude URLs, which this source no longer serves.
Do not deploy this backend alone under that PWA. Coordinate the frontend/backend
cutover and tell existing tabs to accept **Update now** for the changed wind API.
Regional wind delivery is compatible with already deployed native-pressure PWAs;
see the [current rollout order](../../docs/development/deployment.md#weather-rollout).
Deploying this service does not publish the frontend or implementation source.
Keep server implementation revisions private; do not push them to public repositories.
The API and status page do not advertise source downloads. `INFO_SOURCE_URL` is
retired and ignored; deployment and rollback remove it from the service environment.
The web host returns 410 with `Cache-Control: no-store` for `/source` and `/source/*`.
FAA/chart hosting follows the [deployment guide](../../docs/development/deployment.md).

Process environment (systemd optionally reads `/etc/zlayer-info.env`):

| Variable | Default |
| --- | --- |
| `INFO_HOST` | `127.0.0.1` |
| `INFO_PORT` | `8787` |
| `WEATHER_CACHE_DIR` | `.cache/weather`; systemd uses `/var/lib/zlayer-weather` |
| `WEATHER_CACHE_MIB` | `16384` (8–1,048,576 MiB), combined source and processed-response payload budget |
| `WEATHER_CACHE_ENTRIES` | `5000` (1–1,000,000), combined source and processed-response entry limit |
| `INFO_USER_AGENT` | `ZLayer-info-server/0.1`; operator contact may be appended |
| `INFO_CORS_ORIGIN` | Unset for same-origin delivery; optionally one exact HTTP(S) origin |

Alternatively build and run the container from the repository root:

The Dockerfile and restricted `.dockerignore` context must include every entry in
`build.mjs`, including the readiness probe and both offline NOTAM replay tools.
A successful build in the full checkout does not verify that restricted context.

```bash
docker build -f tools/info-server/Dockerfile -t zlayer-info .
docker run -d --name zlayer-info --restart unless-stopped --stop-timeout=350 --memory=4g --cpus=4 \
  -p 127.0.0.1:8787:8787 -v zlayer-weather:/var/lib/weather \
  -v zlayer-notams:/var/lib/notams zlayer-info
```

Use systemd or Docker with persistent storage and prepare data before serving the
first forecast catalog. Allow disk space for the 16 GiB weather payload budget,
cache metadata, temporary writes and separate durable NOTAM state. An explicit
`WEATHER_CACHE_MIB` or `WEATHER_CACHE_ENTRIES` overrides its respective default;
restart the server after changing either setting.
Replicas do not share caches or upstream quotas. The same [readiness checklist](#deployment-readiness)
applies to either installation method.

### Shutdown and ownership

Failed startup drains every initialized producer and releases its writer locks.
Normal shutdown owns the transition from `running` to `quiescing`, `draining`,
then `stopped` (or `failed`). Before its first await it stops the scheduler and
closes both FAA collection admission gates. It stops accepting HTTP connections
and cancels disposable weather work; remaining client connections close after five
seconds. TFR collection finishes and saves its admitted request, then checkpoints
before another index/detail request. Any unacquired membership remains an explicit
source issue. NMS finishes its admitted round and saves the verified generation or
pending bulk candidate. Neither collector releases its writer lock while quiescing.
Both recheck ownership before declaring completion; a lost lock fails the handoff
even when the collection loop has already recorded the error and retained its data.

The default grace is 330 seconds: the NMS download deadline is 120 seconds, followed
by up to 180 seconds of bulk parsing and 30 seconds of publication headroom.
Completed bulk downloads are retained for authenticated local replay after a
processing failure or interruption; their original source times and admission
remain authoritative. This is a bounded opportunity to
finish, not a guarantee against stalled storage or excessive processing. On expiry,
shutdown cancels remaining work, preserves conservative request reservations, drains
writes and reports failure; it cannot claim a clean handoff. Writer locks release
only after their operations settle. Health advertises `lifecycle.protocol: 1`,
`phase`, `forced`, and `graceMs`; completion/failure is logged and the process exits
unsuccessfully on forced or failed cleanup. Source freshness is never advanced by
shutdown. A deployment must require a successful stop before switching releases.

Set the supervisor stop deadline to at least the advertised grace plus 20 seconds
for cleanup: the supplied systemd unit and Docker command allow 350 seconds. Update
existing installations as well as application code. Systemd must use
`KillMode=mixed`: SIGTERM goes to the main owner, leaving its flock helpers alive
until checkpointing releases them. The default `control-group` mode kills those
helpers too early. The eventual SIGKILL still covers the whole process group.
The supervisor remains the
final bound if disk operations or an uncooperative dependency cannot settle.
`info-server-handoff.test.ts` covers admission races, committed progress, retained
ownership, repeated close, deadline cancellation and restart without quota reset.
Its process-group tests exercise actual SIGTERM delivery to the parent and helpers,
including failure when a supervisor prematurely removes both FAA writer locks.

### Migrating the former weather-server name

The shared process now lives in `tools/info-server/`, exports `createInfoServer`,
and uses `npm run info:serve` / `npm run info:build`. Shared settings use `INFO_HOST`,
`INFO_PORT`, `INFO_CORS_ORIGIN`, `INFO_USER_AGENT`,
`INFO_API_ORIGIN` and `INFO_SSH_TARGET` in place of their former `WEATHER_` names.
The development proxy also accepts legacy `WEATHER_API_ORIGIN` when
`INFO_API_ORIGIN` is unset, so an existing dev session keeps its selected backend.
Weather-specific `WEATHER_CACHE_DIR` / `WEATHER_CACHE_MIB` and all `NOTAMS_*`
settings keep their names. The public API routes, port 8787, `.cache/weather`,
`.cache/notams`, and persistent weather/NOTAM state directories retain their identities.

Existing installations must copy their release/runtime to `/opt/zlayer-info/`,
move their environment configuration to `/etc/zlayer-info.env`, and update the
shared setting names. Carry over credential drop-ins to `zlayer-info.service`.
The tunnel uses `zlayer-info-tunnel.service` and its matching `/etc/` paths.
Stop and disable the old service/tunnel before enabling their renamed replacements;
never run both collectors against the same credentials. Reuse the existing cache
and NOTAM volumes, including the NOTAM quota journal. This repository rename does
not migrate or restart a deployed installation.

## Verification and ownership

Cache/expiry/range and upstream backoff behavior is covered by
`test/info-server.test.ts`; shared compression, slow-client admission and restart
reuse by `info-server-delivery.test.ts`; failed startup and shutdown cleanup by
`info-server-lifecycle.test.ts`; complete
horizons and pinned identities by `weather-discovery.test.ts`; worker outputs and
restart reuse by `weather-processing.test.ts`; atomic publication and recovery by
`weather-warming.test.ts`. Captured GDAL fixtures provide
independent numeric references. Tests are not device or upstream-availability
qualification. Follow the [repository release checks](../../docs/development/local-development.md#verification)
before committing.

The server owns acquisition, preparation and shared cache policy. Plugin contracts
own weather meaning; the PWA owns altitude interpolation, presentation and user
storage. Source references: [AWC API](https://aviationweather.gov/data/api/),
[DAFS inventory](https://www.nco.ncep.noaa.gov/pmb/products/dafs/) and the
[grid contract](../../src/layers/weather-awc/grids/README.md).

## Radar preparation and history

TDWR decompression uses a [vendored seek-bzip runtime](vendor/seek-bzip/README.md)
with explicit buffer allocation, preserving the qualified decoder and bounded
output callback without the deprecated `Buffer()` warnings emitted by each new
worker. The build ships its MIT license alongside the bundle.

`radar.ts` acquires NOAA MRMS GRIB2 from its public S3 bucket and 45 TDWR product
180 files from NWS TGFTP. Two additional isolated Node workers decode and prepare
contours with 60-second job deadlines. The radar upstream queue permits two
in-flight requests with 250 ms start spacing and normal overload backoff.
Unchanged source hashes reuse prepared files. A complete catalog requires a
national scan; individual terminal failures preserve saved scans with their original
times and remain explicit in catalog status. The client limits observation age at
the selected time, so an expired live image can still be eligible for history.
National refresh has a dedicated slot and publishes independently of terminals;
terminal rounds publish partial results every five stations. Between national
checks, the idle slot backfills at most eight missing five-minute buckets per
batch, with cancellation when live work is due. MRMS S3 listings use `start-after`
to bound the listing to the history window throughout the UTC day. Scan timestamps
are checked before expensive decoding; rejected unchanged hashes skip conversion
and repeated identical station errors are suppressed. Terminal history accumulates as
scans arrive. The rolling two-hour catalog retains one sample per station/bucket,
bounded to one quarter of the configured cache budget and at most 1 GiB, prioritizing
national history. The shared disk budget protects current/building files, published
history and six minutes of preceding radar catalogs. HTTP reads never acquire or
process radar. `healthz.radar` reports readiness, checked time, unavailable sites
and the count of retained historical scans.

`radar-motion.ts` independently collects small NOAA NEXRAD STI/product 58 files,
prepares their native projected tracks, and publishes a small catalog plus immutable
national snapshots. It shares source admission and the disk budget but no reflectivity
worker slots. HTTP never starts collection or decoding. `healthz.radarMotion` exposes
preparation, station availability and catalog status. The
[Storm motion contract](../../src/layers/weather-awc/radar/README.md#storm-motion)
owns time alignment, collection cadence, history retention and decoding limits.

The server build includes `worker.js`, `radar-worker.js`, `progs-worker.js`,
`progs-coverage-worker.js` and `notams-worker.js`; deploy the entire build with its matching `main.js`,
package metadata and shared files. See the [Radar guide](../../src/layers/weather-awc/radar/README.md)
for exact source semantics, binary format qualification and client/storage limits.


## Source failure evidence

Complete rejected G-AIRMET/PIREP downloads and unsupported G-AIRMET members retain
exact downloaded bytes in private `<WEATHER_CACHE_DIR>/source-failures/` files.
Rejected surface catalogs, including a catalog missing its analysis member, use
the same store. Each JSON sidecar records the SHA-256, byte count, source URL,
request/check times, available response headers, validation phase/rule and release
source URL (null for current private releases; historical values are retained). The directory is 0700 and files are 0600; there is no raw HTTP endpoint.
At most seven distinct downloads of at most 4 MiB each are retained (28 MiB total,
separate from cache accounting). Identical URL/bytes/phase deduplicate; writes are
serialized, queued buffers are bounded to four, and interrupted files are pruned.
Diagnostic storage failures are logged but do not replace the original failure
or suppress usable records. Advisory health exposes bounded `errorDetail` and
`evidenceId`; published issues retain their own original member evidence.

For offline debugging, verify the sidecar byte count and SHA-256, then pass a
G-AIRMET `.bin` to `readGairmetCache` and `normalizeAdvisories(..., true)`, a PIREP
file to `readPirepCache`, or catalog text to `parseSurfaceCatalog`, using the saved
check time and the sidecar's release source. These parsers perform no requests.
Do not replay against live collector state. Exact-download, checksum, rotation,
failed-storage and offline parser regressions live in `test/info-source-evidence.test.ts`.

Health `sources.*.freshness` separates source-check, model-run, analysis-valid,
forecast-horizon and radar-observation clocks with their timestamps and limits.
The status page displays the failed clock as well as the poll age. This does not
change the freshness thresholds or make an old analysis current.
