# Weather routes and cache policy

[Routes](#weather-routes) · [Source limits](#upstream-requests) ·
[Advisories](#advisories) · [Grids](#forecast-grids) · [Radar](#radar-and-storm-motion) ·
[Recovery](#publication-and-recovery) · [Capacity](#cache-pressure)

## Weather routes

Paths below are relative to `/info-server/api/weather/`. The PWA validates responses,
interpolates winds at the selected altitude, renders the map and keeps its own
offline copies. [Route definitions](weather-resources.ts)
distinguish queries, catalogs and immutable files. Only queries can start an
upstream fetch. For a missing immutable file (404), refresh the catalog. The
server never builds a forecast in response to a read.

| Query | Response | Delivery lifetime |
| --- | --- | --- |
| `metars.geojson?ids=…` or `tafs.json?ids=…` | Latest reports from the corresponding global AWC index | Refresh every minute, retain for up to 10 min |
| `metars.geojson?bbox=…` or METAR with `hours` | AWC METAR GeoJSON | 30 s |
| `tafs.json?bbox=…` | AWC TAF JSON | 60 s |
| `station-history.json?id=…` | [Archived observations and forecast versions](#station-history) for one station | 24 h ending at query time |
| `airport-stations.json` | Daily international and US reporting station reference | 6 h |
| `advisories/{sigmet,cwa}.json` | Normalized advisories | 60 s |
| `advisories/gairmet-v3.json` | Complete G-AIRMET package across cycles | 10 min from publication |
| `advisories/gairmet.json` | Legacy single-cycle projection with omissions recorded as issues | Same source and timestamps as v3 |

| Prepared catalog or snapshot | Referenced files, relative to the same root | Background checks |
| --- | --- | --- |
| `pireps.json` | Inline original PIREP/AIREP XML entries | Every minute, expires 10 min after publication |
| `radar/latest.json` | `radar/<site>/<time>-<hash>.json` contours | Every minute |
| `radar/motion/latest.json` | `radar/motion/<hash>.json` cell tracks | 2 min after success |
| `progs/{analysis,forecast}.json` | `progs/{analysis,forecast}/<sha256>.json` native vectors | Every 5 min |
| `progs/global-pressure.json` | `progs/global-pressure/<sha256>.json` GFS contours | Every 5 min |
| `progs/coverage.json` | `progs/coverage/<sha256>.png` NDFD images | Every 5 min, retry after 30 s |
| `grids/{clouds,icing,winds}.json` | [Native planes and regional blocks](#conversion-workers) | 6 min after successful publication |

Prepared catalogs other than PIREPs have a 24 h cache lifetime. A retained
catalog can fail [readiness](maintenance.md#freshness-limits) much sooner.
Reading it never changes check, run or validity times. Immutable files remain
available while referenced. See [retention after replacement](#publication-and-recovery).

## Upstream requests

[Upstream queues](upstream.ts) limit background work and query misses across
all viewers. A bounded FIFO uses one spacing timer and wakes on completion or
cancellation. Backoff and spacing use elapsed time so wall-clock corrections
cannot shorten a delay or stall a queue.

| Queue | Maximum in flight | Minimum time between starts |
| --- | ---: | ---: |
| AWC | 2 | 1 s |
| NOMADS | 4 | 600 ms |
| HRRR | 4 | 100 ms |
| GFS | 2 | 250 ms |
| Radar and motion | 2 | 250 ms |

On 429 or 503 honor the full numeric or HTTP-date `Retry-After`. Numeric
overflow uses the latest representable date. Weather backoff lasts for the
process lifetime. [FAA journals](deployment.md#durable-state) persist deadlines.

Raw source, index and range requests stay internal. Unknown hosts, paths,
parameters and multipart ranges fail locally. Only direct METAR/TAF queries map 204 to an
empty result. Advisory GeoJSON needs a successful document, even for an empty
feature collection. See the [AWC API](https://aviationweather.gov/data/api/)
and [DAFS inventory](https://www.nco.ncep.noaa.gov/pmb/products/dafs/).

## Reports and stations

METAR/TAF requests accept up to 100 station IDs or one bounding box.
METAR history accepts `hours` from 1 to 24. Plugins choose batches, nearby
references and interpretations.

The [report publishers](reports.ts) fetch AWC's full METAR and TAF XML caches
at startup and every minute through the shared AWC queue. Each publishes
independently. Latest ID requests read one in-memory index, including for
missing stations. They cannot start upstream requests or populate a disk
entry per viewport. The response limit is 4 MiB. A valid index with no matching
station returns an empty collection or array.

A [worker](report-source.ts) bounds each file to 4 MiB compressed, 32 MiB
expanded, 15,000 unique stations and 16 MiB of serialized reports. It checks
the envelope, record count and shared client contracts before replacing an
index. The coded station field must match the XML station ID. AWC can mix
two unknown positions in one file, with both coordinates equal to `-99.99`
or both equal to `-99.999`. Omit those METAR points and clear those TAF
coordinates. TAFs can omit coordinates. Other out-of-range coordinates
still reject the publication.

METAR heights use hundreds of feet and TAF heights use feet. Out-of-range
numeric wind directions and negative speeds or gusts become unknown. If
AWC drops the `M` or `P` on a visibility in statute miles, restore the bound
only when the METAR observation gives the same value. Ignore later trends
and remarks. Decoded TAF periods may arrive out of order. Match
them to coded groups by change, time and probability, keeping only the raw
forecast for display if the groups cannot be matched uniquely.

`X-Weather-Published-At` carries the file's `Last-Modified` in epoch ms.
`X-Weather-Checked-At` records the acquisition of that generation. Reject
a new file already 2 min old for METAR or 5 min old for TAF, more than 30 s
ahead, or older than the current generation. Failed or repeated downloads,
reads and restarts preserve the last accepted times. Save validated gzip
bytes and rebuild the index on restart. A failed disk write still allows
live delivery. Missing indexes and publications or checks aged 10 min return
503. The [health limits](maintenance.md#freshness-limits) flag delays sooner.

Area and direct `hours` queries retain AWC source bytes and extra properties after
shared client validation. Direct METAR or TAF queries retry a connection failure or HTTP 502/504 once
within the shared request, before caching a failure. The retry uses the same
AWC queue and original 45 s deadline. A 502/504 with a valid `Retry-After`
keeps the requested delay on that query instead. Rate limits, validation
failures and cancellation do not trigger this retry.

When background updates are explicitly disabled, a server without a
restored or manually started publisher still supports direct station queries.
In this mode [latest METAR queries](metar-requests.ts) share station results and in-flight
checks across ID lists. A full hit needs no upstream request. When fetching
missing stations, the server includes requested stations with at most 2 s
of reuse left to cover queue spacing. If a station expires while waiting,
the server makes one shared recheck of just the expired stations, provided
there is time left in the original 30 s window. The entire response must still be fresh.
The disposable in-memory index holds up to 5,000 entries or 16 MiB estimated
UTF-16 key/report weight, evicts least recently used entries and rejects
expired or future checks. Merging preserves all requested features and
properties. Unidentified or unexpected stations fail the response.
`X-Weather-Checked-At` uses the oldest contributing check, including empty
results. Reuse cannot renew the 30 s lifetime. The 4 MiB limit, 32 concurrent
fills, shared upstream queue, disk cache and shutdown rules still apply.
History (`hours`), area and direct TAF queries use whole-query caching.

[Airport stations](airport-stations.ts) take no parameters or ranges. Limit
gzip and normalized output to 2 MiB each, expanded input to 8 MiB and records
to 20,000. Preserve source hash and publication/check times. Exclude
non-reporting stations and list invalid-coordinate identifiers separately.
`stations` holds international entries and `usStations` the US service references.
Version the cache key with the projection so international-only files cannot
hide the US extension. Concurrent cold reads share acquisition. Failed refreshes
preserve the saved response. This optional [navigation reference](../../src/layers/navigation/README.md#international-airport-weather-stations)
has no background job or aggregate health gate.

[PIREP delivery](../../src/layers/weather-awc/pireps/README.md) validates the
whole XML envelope, then publishes every original entry without interpretation,
location filtering or deduplication. Health reports freshness, record count
and failures. The PWA decodes locations and identifies reports it cannot plot.

## Station history

The [history worker](history-worker.ts) owns `station-history-v1.sqlite` under
`WEATHER_CACHE_DIR`. Its 1 GiB page limit and WAL are separate from the weather
file cache. Each validated live generation records a collection time and the
changed stations in one transaction. A failure leaves latest reports available,
sets `reports.<kind>.historyError` and causes the next generation to retry the
full index. Startup restoration cannot create a new receipt time.

The worker deduplicates station, product, observation or issue time and raw
report hash including any separate TAF amendment or correction marker.
Same-time corrections survive. It prunes reports older than 48 h
by observation or issue time during ingestion. Retention gives the 24 h view
access to earlier forecast versions. The [HTTP route](server.ts) accepts one
3–5 character alphanumeric station ID and no ranges. HEAD reads only the archive.
Results include 24 h of observations, TAF issues and earlier retained TAFs
whose validity extends into the window. Return at most 2 MiB decoded and
2,880 records per product. A failed read or size overflow returns 503.

Live collection windows split after more than three minutes between accepted
batches. When the live window has a gap, a GET can start a [station backfill](history-source.ts).
The server shares work per station and admits two stations at once through
the same AWC queue. The first read waits up to 1.8 s for imports before
returning available rows and pending products. Later reads can pick up
new rows or retry admission. The server keeps successful and empty checks
for five minutes, longer when live collection continues uninterrupted from
that check. Partial or failed checks retry on demand after one minute.

- METAR uses XML with `hours=48` and a 20 s deadline. AWC GeoJSON can
  return only the latest observation. Reject a different station, malformed
  batch, 400 or more reports or more than 2 MiB before inserting any rows.
- TAF uses JSON with `time=issue` and `date`. Walk back one minute before
  each issue until reaching a forecast that carries into the window or an
  empty result. Save each edition as it arrives. Limit the walk to ten
  queries and 45 s, marking a truncated walk partial. Each response has a
  128 KiB limit. Retain AWC database time and amendment or correction flags.

Imports never update live coverage, health clocks or the latest indexes.
The archive can miss intermediate revisions, same-minute replacements or
reports at unlocated stations. An empty check describes AWC's response
to that query and cannot guarantee absence of earlier editions.
See the [wire contract](../../docs/data/contracts.md#station-weather-history).

## Advisories

[Each family](advisories.ts) tracks its own checks, errors and retry times.
SIGMET and CWA use a 20 s refresh threshold on the 30 s scheduler tick,
leaving room before delivery expires at 60 s. G-AIRMET checks the minute
cache once per minute after success. A failed refresh waits at least 30 s
and respects source backoff. Cold or expired queries share acquisition.
A still-usable G-AIRMET package needs no acquisition on read. Refresh failures
remain visible and block readiness even while the package can be served.

- **Envelope.** G-AIRMET reads `gairmets.cache.xml.gz` once for all 0/3/6/9/12 h
  leads. Validate declared counts and each supplied cycle. Keep original XML
  and freezing contours. The bulk bound is 2,000 members. The 400-record
  rejection threshold applies only to API query results. Last-Modified caps
  check time. Reject undated, stale, future or regressing publications,
  malformed XML, incomplete envelopes and per-issuer cycle regression.
- **Members.** A complete envelope can publish valid members alongside explicit
  issues. Preserve raw evidence. Normalize declared ring closure before topology
  validation and derive outlines and fills from the same rings. A native bulletin
  may prove a missing display classification without altering source properties.
  Conflicting or unproved required classifications block readiness. See the
  [AWC classification and geometry rules](../../src/layers/weather-awc/README.md#acquisition-freshness-and-persistence).
- **Failure.** Preserve `invalid-source` through caching. Unexpected geometry
  library exceptions produce `processing-failed` and retain the old publication
  at its original age. They cannot blame a member or quarantine source bytes.
  Keep [rejected input evidence](maintenance.md#saved-weather-evidence).
- **Health.** Reads and background refreshes share one committed status.
  Restore verifies the same publication without changing age. Late completions
  cannot replace newer results. Partial coverage and `incomplete-advisories`
  persist until successful replacement. Invalid or unavailable data has unknown
  coverage. Clear its summary and never infer an empty package.
  A fresh G-AIRMET package with usable records can warn when every unresolved
  member has a confirmed [source crossing](../../src/layers/weather-awc/geometry.md#fidelity-and-limits).
  On publication and restore the server rebuilds each affected member from its
  full AWC XML, checks the feature, identity and cycle, then verifies the
  reported crossing on the original ring. `interpretation.sourceCrossings`
  counts these members across the entire package. Missing evidence, any other
  issue, loss of all records or a failed refresh still blocks readiness.
  The [default release probe](deployment.md#deployment-readiness) continues
  to require complete advisory coverage.
- **Interpretation.** Inspect accepted counts, classification bases, unsupported
  SIGMET bulletins, records without provenance, reason/detail counts and up to
  five issuer/identifier examples. For G-AIRMET geometry issues, samples include
  `hazard`, `forecastHour` and `validFrom` when the full bulk member matches the
  issue identity and a published cycle. `crossingEdges` identifies a verified
  pair of one-based source edges. The status page shows the affected
  frames within a 300-character summary. These examples never determine
  readiness. Older issues may lack a geometry rule.
  Recovered or unspecified classifications alone are diagnostic. Source duration
  anomalies produce a warning. Raw evidence stays in the artifact.

Protect published advisories from raw-input eviction. On restore of the former
G-AIRMET API source, start bulk acquisition immediately. Protect the old file
through replacement even past its legacy 60 s eviction lifetime. Enforce the
current delivery age throughout.

## Forecast grids

### Picking a complete run

[Discovery](discovery.ts) looks back six hourly cycles for the newest complete
horizon. Require every index, selected field and same-run terrain. Clouds
and winds span F00–F18. IFI spans F001–F018 at 60 native altitudes. Each
wind hour contains 37 pressure levels and a 10 m UGRD/VGRD anchor from the
same pressure-file index. Model terrain supplies the anchor's MSL height.
No extra temperature field is needed. The PWA interpolates 71 selections.

HRRR starts on Google. For a publication gap or invalid index, try the same
run once on [NOAA's AWS mirror](https://registry.opendata.aws/noaa-hrrr-pds/)
before trying an older cycle. Validate the entire horizon and terrain on that
provider. IFI fields use NOMADS only. Their same-cycle HRRR terrain can try
AWS independently. Only accepted dependencies contribute check times. Outages
and rate limits stop discovery without further probes.

Never mix indexes, validators or ranges across providers. The
[October 21 capture](../../test/fixtures/hrrr-truncated-2026-10-21/provenance.json)
paired a complete index with an 80 MiB Google object. NOAA's object had
419,917,396 bytes and its index used different spellings for some unselected
parameters. Health distinguishes committed `sourceMirrors` from `candidateRunTime`.
Expected missing indexes stay quiet. Invalid indexes log cycle, provider and
rule even on successful fallback. Exhausted discovery and pinned preparation
failures also log.

### Pinning model bytes

1. Revalidate HEAD metadata. Pin HRRR with a strong ETag and IFI with
   Last-Modified and object length. Exclude IFI modifications within the last
   minute. Changes preserving both time and length cannot be detected.
2. Include the version in catalog, artifact and raw-range identities. Pin
   cycle, lead, altitude, converter, index hash and provider through conversion.
   Use If-Match or If-Unmodified-Since. Require matching response validator,
   total object length, exact 206 range and GRIB envelopes before validating
   model, field, level and geometry. A failed precondition forces rediscovery.
3. Bound indexes to 512 KiB and ranges to 8 MiB. [Adjacent records](source-records.ts)
   from the same index share downloads across altitudes. Validate every
   envelope and extract exact records. Gaps, changed identities and open-ended
   final records start new downloads. Unhashed internal ranges expire in 60 s.
4. For an explicit decoder rejection, the worker identifies the record.
   Quarantine only that cached block and share its retry delay. Protect
   newer replacements. Worker crashes and local errors leave inputs intact.

Versionless catalogs remain readable during replacement and offline restore.
The optional `mirror` field preserves existing identities when absent. Older
code can restore complete files whose frame identity already includes the
version object. It may discard alternate raw inputs and rediscover its sources.

### Retries and clock changes

[One job per product](warming.ts) retains the old generation while preparing
the next. Retry short transport failures after 30 s using the same candidate.
Rediscover after a changed, removed or invalid input, including bad ranges or
GRIB envelopes. Also rediscover on retry if the check is six minutes old,
future-dated or the forecast horizon has ended. Reuse verified files with
unchanged identities and nonfuture checks.

Reject older runs even after restart. Record an error without advancing check
time. Same-run corrections remain eligible. A future check after clock rollback
cannot block a valid replacement. Rollback resets grid, Progs and advisory
deadlines. Cached failures remain bounded by their retry delay.

After publication wait six minutes before checking again. On restart verify
the generation and wait out the remainder from its check time. Health keeps
the active error and next attempt visible between log changes.

### Conversion workers

[Processing](processing.ts) shares up to two Node workers, capped by CPU
count. Products submit bounded batches. One remaining product may use both.
Jobs have 150 s deadlines and idle workers exit after 30 s. Compute the source
block plan once per candidate. Fields share one authenticated read per block
per job, including disk hits. Release the buffers when the job finishes.

Each worker decodes and validates terrain once per retained identity. It keeps
up to two terrain artifacts and one sampling map. Float64 wind rotation
coefficients cost 16 bytes per output cell (25.4 MiB per CONUS worker).
Rebuild them when source geometry, target geometry or vector orientation
changes. Validate and encode each band in one pass, keeping Float32 where
compact encoding cannot represent it. Copy to the little-endian artifact.
Temporary compact bands add up to 12.7 MiB per CONUS wind slice.
See [measurements and limits](maintenance.md#forecast-conversion-measurements).

| Path under `/info-server/api/weather/grids/` | Payload |
| --- | --- |
| `<product>/<run>-<lead>-<level>-<identity>.zwp.gz` | Native plane up to 16 MiB. Wind levels use `p<pressure-hPa>` or `agl10`. |
| `winds/<run>-terrain-<identity>.zwt.gz` | Same-run model terrain for PWA masking |
| `winds/<run>-<lead>-<level>-<identity>.zwb/<tile>.gz` | Precompressed regional block. Compressed and decoded sizes are each bounded to 2 MiB. |

The same workers group up to four prepared pressure planes into 128-cell
blocks without more NOAA requests. Store one indexed archive per group/hour
(up to 128 MiB), one same-run terrain archive and hourly surface anchors.
HTTP streams authenticated offset, length and checksum ranges. Publishing or
restoring `windBlocks: 1` requires both full planes and archives. The
[grid guide](../../src/layers/weather-awc/grids/README.md#browser-source-and-cache-contract)
owns numeric formats and [regional delivery](../../src/layers/weather-awc/grids/README.md#regional-wind-delivery).

## Charts and global pressure

[Progs](progs.ts) shares the AWC/WPC catalog between independent analysis
and forecast updates. [NDFD coverage](progs-coverage.ts) publishes companion
images separately. Workers handle chart conversion and PNG validation off
the HTTP event loop. Catalogs, charts and coverage images request upstream
revalidation without changing local reuse, cadence, backoff or regression
checks. See [Progs acquisition](../../src/layers/weather-awc/progs/README.md#acquisition-and-recovery)
and [unpublished NDFD stops](../../src/layers/weather-awc/progs/README.md#precipitation-and-weather-coverage).

[Global pressure](pressure.ts) reads version-pinned GFS PRMSL ranges, reuses
raw inputs and prepares one frame at a time in a cancellable worker. It publishes
0–72 h of 4 hPa contours. `globalPressure` reports readiness, run, horizon,
check and errors. The [PWA](../../src/layers/weather-awc/progs/README.md#global-sea-level-pressure)
loads the selected frame.

## Radar and storm motion

[Radar](radar.ts) reads MRMS GRIB2 from NOAA S3 and 45 TDWR product 180
files from NWS TGFTP. Two dedicated workers prepare contours with 60 s
deadlines. TDWR uses the [vendored seek-bzip decoder](vendor/seek-bzip/README.md)
with explicit buffer allocation, bounded output and its bundled MIT license.
MRMS and NDFD PNG checks share a bounded scanline preflight and reject
unsupported compressed metadata before pixel decoding.

- Reserve one slot for CONUS. Publish independently of terminals. A saved
  national failure degrades readiness across restart until successful national
  publication. Retry after 30 s. Terminal rounds publish every five stations,
  preserving original scan times and reporting failed sites.
- Between national checks, backfill up to eight missing five-minute buckets
  per batch. Cancel when live work is due. Use S3 `start-after` to bound the
  UTC day's listing to the history window. Check scan times before decoding
  and reuse unchanged hashes. Only explicit source failures suppress repeated
  decoding of rejected bytes. Distinguish future timestamps from bad bytes
  and retryable processing errors. Suppress repeated identical station errors.
- Retain one sample per station per bucket for two hours. Prioritize national
  history within one quarter of the cache budget, capped at 1 GiB. Terminals
  accumulate as scans arrive. `radar` reports check time, readiness, unavailable
  sites and historical scan count. The [radar layer](../../src/layers/weather-awc/radar/README.md)
  applies observation age at the selected time, so older live scans can still
  appear in history.

[Storm motion](radar-motion.ts) collects NOAA NEXRAD STI/product 58 projected
tracks independently. It shares source admission and disk budget while keeping
reflectivity workers free. `radarMotion` covers preparation, station availability
and catalog status. See [motion history and alignment](../../src/layers/weather-awc/radar/README.md#storm-motion)
and [station diagnostics](maintenance.md#weather-failures).

## Publication and recovery

[cache-file.ts](cache-file.ts) reads and writes bounded headers and payloads.
[cache.ts](cache.ts) verifies files, reserves space and serializes publication
and retention. Save every required file before atomically replacing a catalog.
Keep the current generation if a replacement cannot fit.

- **Startup.** Authenticate catalogs, referenced files and both HTTP encodings.
  Discard malformed metadata and incomplete catalogs. Rebuild damaged files in
  the background even for unchanged upstream data. Progs and grids require
  complete families. NDFD allows explicitly unpublished stops. Radar requires
  CONUS and prunes missing terminal and history files. Restore all owners'
  references before expiry or capacity cleanup, including during startup repairs.
  If a smaller limit cannot hold protected files, fail before listening.
- **Format.** `X-Weather-Catalog: complete-native-v2` marks expanded grids.
  Compatible v1 catalogs remain readable. Older servers reject v2 and
  rediscover on rollback so they cannot advertise regional files they discard.
  Installed PWAs ignore this server marker. Reject raw inputs with prepared
  route keys. Enforce route-specific recovery sizes including 128 MiB for
  wind archives and a 16 MiB raw input ceiling.
- **Disk errors.** A read error fails that read and leaves the file for retry.
  Failed removals still count against both budgets. If a rejected file cannot
  be removed, invalidate its metadata prefix when writable to preserve the body
  for existing readers. If both operations fail, report the error. Quarantine
  across restart is then uncertain.

Current and building files, published radar history and the previous catalog's
grace period take priority over normal expiry. Unchanged checks never rewrite
immutable bytes or their original times. Once protection ends, calculate age
from the original source check. Capacity pressure may evict released files sooner.

| Files | Previous catalog protected after replacement | Unprotected file expires at age |
| --- | ---: | ---: |
| Grids | 6 min | 1 h |
| Radar and motion | 6 min | 6 min |
| Surface charts and NDFD coverage | 10 min | 10 min |
| Global pressure | 10 min | 1 h |

Six minutes covers the PWA's five-minute grid refresh plus a request. Before
replacing a catalog, atomically save grace deadlines in `retention.json` in
the same publication queue. A retention write failure keeps the preceding
catalog. A later publication failure can leave extra bounded protection.
Repeated restarts preserve the original deadlines. Only existing immutable
files qualify. Prune missing and expired references on subsequent publication.
Limit metadata to 16 MiB. Log and ignore damaged retention metadata.
[FAA request journals](deployment.md#durable-state) live outside this cache.

### HTTP delivery

Send `Cache-Control: no-store`, `X-Weather-Checked-At` and `X-Weather-Cache`.
`X-Weather-Sha256` covers the payload before HTTP content encoding.
Successful prepared forecasts report HIT. Query misses can report MISS.
Grids include converter/source identity. Clients verify that identity and
compressed artifact SHA-256 before saving. Never log request bodies.

Cache gzip alongside JSON of at least 1 KiB when smaller. Both count toward
capacity. Stream negotiated bytes with bounded buffers. Older files without
gzip and already compressed numeric slices stream unchanged. Saved HEAD reads
use metadata and file stats. Check digests with bounded reads on first body
access after restart or stat changes. Reuse verification only while size,
modification and change times match. Validate raw file lengths before allocating
buffers to reject truncated or appended data.

If optional persistence fails, readers share compression of the fetched body.
Recheck delivery age after file opening, background reads, persistence and
fallback compression before committing headers. Return unavailable if the
lifetime elapsed in the queue or during disk work. Never advance timestamps.

### Cache pressure

The default **16 GiB and 5,000 entries** covers prepared files and disposable
inputs together. The original 4 GiB filled during concurrent forecast replacement
and radar retention. The 8 GiB successor preceded regional winds, which add
roughly another wind payload. Indexed groups add 210 files per full generation
in place of 21,840 individual blocks. Reassess explicit smaller overrides
before deploying. Either limit can bind. More disk does not increase worker
or memory limits, and entry metadata stays in memory.

Publication sweeps expired unprotected entries at most once a minute even
below capacity. Evict disposable inputs and older runs in maintained access
order. Aim for 5% headroom in the exhausted dimension up to 64 MiB or 256
entries. Never evict protected files to reach that target.

Read `cache` in health before [changing limits](deployment.md#settings-and-sizing).

| Field | Interpretation |
| --- | --- |
| `maxBytes`, `maxEntries`, `pendingRemovals` | Configured limits and unfinished cleanup |
| `capacityTrims`, `capacityEvictions` | Pressure passes and unexpired files removed for space |
| `expiredRemovals` | Expired files reclaimed by sweep or trim. Excludes startup rejections, replacements and integrity repairs. |
| `products` | Per-product entries, bytes, fills, failures and removals. Shared model and chart inputs have separate groups. Coalesced readers count as one fill. |
| `publicationWait` | Time waiting to start serialized publication. `active` counts waiters. Excludes the publication's own compression and I/O. |

Accounting updates on file changes so health avoids a full cache scan. Entry
and byte totals include restored files. Timings and removal counts reset on restart.
