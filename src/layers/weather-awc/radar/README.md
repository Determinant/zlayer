# Radar

The **Radar** tab follows **Progs** in the first compact toolbox row. Its independent
switch overlays current or historical reflectivity alongside other enabled weather.
The panel uses the same 12px status rows, 11px supporting text and bordered frame
summary as Progs, with a 32px compact switch and refresh action. National
coverage uses NOAA MRMS `MergedReflectivityQCComposite` (quality controlled,
0.01°/approximately 1 km, normally every two minutes). Regional views at MapLibre
zoom 7 or higher add intersecting FAA TDWR lowest-tilt scans (product 180/TZ0,
150 m range gates, approximately 1° azimuth, about 89 km range).

These are different observations: composite reflectivity includes returns aloft;
TDWR provides terminal detail near the ground. Neither supplies Doppler velocity,
wind-shear alerts, precipitation type or a forecast. Terminal range gates are not
150 m Cartesian pixels everywhere; beam width grows with distance. Coverage has
real gaps, and some terminal sources can be down or old. This implementation has
not been qualified against ForeFlight or for operational use. Automatic playback
and physical-device performance qualification remain future work.

## Preparation and display

`tools/info-server/radar.ts` checks the NOAA MRMS public S3 bucket and 45 TDWR
`tgftp.nws.noaa.gov` latest-product files in the background. Two isolated Node
worker slots decode and contour changed scans; a 60-second deadline bounds each job.
National checks have one slot; terminal checks use the other and publish partial
results every five stations. A slow terminal cannot delay a fresh national scan.
History borrows the national slot only between live checks and is cancelled when
live work becomes due. S3 listings start at the rounded two-hour lookback boundary,
so the response stays bounded instead of growing with the whole UTC day.
Observation timestamps are checked before PNG/bzip2 decoding or contour generation.
Rejected byte hashes are remembered until the source changes; future timestamps
are reconsidered after a minute, and clock rollback clears these rejections.
Repeated identical station errors are logged only when their status changes.
Reusing authenticated scans from history applies the same age, future-time and
source-order checks as a newly decoded scan; a replay cannot replace newer live
radar. History suppresses deterministic invalid-source failures for the current
window, while transport, storage and worker failures retry on a later background
pass instead of leaving a permanent gap for that window.
The numerical MRMS GRIB2 reader supports the qualified regular latitude/longitude
grid, local discipline/category/parameter 209/10/0, observation time and PNG
packing 5.41. It verifies the dated object name against the GRIB timestamp. TDWR
validates WMO station/product identity, product description, bzip2 framing,
threshold table and packet 16 radial data. Missing/range-folded codes and missing
azimuth sectors stay missing. Unsupported formats fail visibly.

A qualified marching-squares implementation retains D3's interpolation at 5, 15,
25, 35, 45, 55, 65 and 75 dBZ. It indexes exterior bounds for hole assignment and
omits zero-area rings. National contours then remove straight-line redundancy and
simplify within **0.1 native cell** (0.001°, at most about 112 m). Each replacement
is checked against all thresholds, islands and holes: it cannot cross another
edge or sweep over another contour vertex. Rings are never dropped or merged.
The [geometry regressions](../geometry.md#regression-obligations) exercise generated
fields at every published threshold, preserving ring orientation, closure, hole
containment and the displacement bound in addition to the independent D3 reference.
The tolerance changes interpolated edges slightly; it does not resample the
mosaic, discard small echoes or infer new reflectivity. This reduction happens
once on the server. Publication marker `noaa-radar-contours-v2` prevents reuse of
older prepared geometry after an upgrade.

National positions use the source cell centers. Terminal contours use
source radial bearings and 150 m range gates, projected onto a sphere of mean
Earth radius 6,371.0088 km. No intensity is inferred from a colored image. Coordinates
round to five decimal places. Native detail remains bounded by the source grid
or beam; smooth outlines add no new observations. The map draws all source
contours in increasing reflectivity order, so terminal echoes cannot cover a
stronger national contour. Contours are translucent and overlap; legend colors
represent thresholds, not an exact pixel-color readout. Values below 5 dBZ are not
shown. Empty space does not establish radar coverage or absence of weather.

The national overlay appears at all zooms. Only intersecting terminal files load
at regional zoom, through core's whole-file cache. Intersection uses the visible
world copy, so panning through ±180° does not drop terminal detail or reload
unchanged scans. The controller owns demand;
map movement changes the selected prepared files without upstream requests.
National and terminal geometry use separate sources. Eight interleaved threshold
layers per source preserve stronger-echo priority across both sources; changing
terminal coverage does not re-index the national composite. Each source owns its
acquisition/submission task: a viewport change preserves unchanged national work
even while acquisition or indexing is pending. Cancellation, failures and retries
apply to the affected group; changing observation or disabling radar cancels its
obsolete work. The renderer submits
each polygon as a separate feature, retaining its complete rings/holes, threshold
and prepared vertices. This lets MapLibre's tile index reject off-tile polygons
early instead of repeatedly clipping a national-size MultiPolygon. Fill sources
use an 8px tile buffer for edge antialiasing instead of the general 128px default;
their existing 0.2px simplification tolerance is unchanged. Neither change reduces
the prepared contour detail or changes the stored file format.

Switching to another scan still reads and validates its saved JSON, transfers its
geometry to the map worker and prepares visible tiles. Persistent file caching
avoids a download, not those render costs. Decoded memory retains only the selected
scans; there is no retained history of indexed map sources or GPU buffers.
File reads/validation use two core admission slots, and validated files reach the renderer before
optional cache publication finishes.
Before acquisition, the visible scan set is limited to 32 MiB of declared file
bytes. A set exceeding that bound loads only the national composite and explicitly
reports terminal coverage unavailable, with a zoom-in recovery hint. Validated
geometry has separate admission weights of 96 MiB national / 32 MiB terminal,
counting encoded text allowance, vertices, rings and per-polygon display wrappers.
Exceeding a geometry bound clears the affected group and reports it unavailable;
it never displays an arbitrary subset as complete terminal coverage. An unchanged
national scan remains available when terminals are limited. View changes, a new
catalog or explicit retry can recover. All prepared vertices and rings are retained
for admitted scans; there is no resolution downgrade or additional decoded cache.
These are application admission weights, not measured heap or GPU limits; the two
active decodes and renderer replacement copies remain additional transient owners.

Within weather, radar draws above all advisory and grid layers, directly below
Progs, preserving fronts, pressure centers, isobars and chart labels above echoes.
The insertion point is resolved when radar first appears, so loading order and
style recovery cannot reverse that priority.
Selecting a past timeline stop shows the most recent national and terminal scans
at or before that instant. A scan must be less than 15 minutes before the selected
time, and inside the rolling two-hour window relative to the actual clock. Missing
history remains unavailable; current terminal scans never fill older coverage.
Changing to a different scan hides the old-time geometry until the new source
update completes, without first submitting an empty source. The national scan
can appear while terminal detail is still loading. Selecting another timeline stop
that resolves to the same scans leaves them visible. A first uncached history
selection can still show a loading gap. Source errors clear the affected rendering
status and retry recreates failed resources; “Shown” follows source acceptance.
Future selections clear radar; **Now** follows current observations, expiring each
scan at 15 minutes old. “Now” also updates on
source publication and app resume, so a suspended phone cannot retain an expired
image under a current heading. National source failures, old catalogs, rendering/file errors
and individual observation times remain visible. Nationwide terminal feed failures
appear with their station IDs under **Radar sources & scan times**, described as
feeds that are not updating. The catalog does not distinguish stale observations
from acquisition or decoding failures, so the message does not claim a specific
cause or permanent outage. Automatic source checks continue. Refresh retries both acquisition
and drawing; a successful catalog refresh retries failed files automatically.

## History and timeline

The server retains one stable observation per station per five-minute bucket,
plus the latest scan. National history backfills from dated MRMS S3 objects in the
current and, across UTC midnight, previous day's folders. Between live checks, an
idle-slot batch prepares at most eight missing historical national buckets. A due
live check preempts that batch. Initial history grows over the first few checks; no
viewer query starts backfill. Terminal history accumulates from incoming live scans.
The panel reports the actual available history range and each selected source time.

Only national scan times add historical stops. Prev/Next and the slider traverse
history, **Now**, then enabled forecast products. The past section uses 11px per
five minutes, with five-minute ticks and half-hour labels; the forecast section
retains 11px per hour and its existing hourly ticks. Both sections share one
scrollable scale and one absolute selection. Historical selections are labeled
**History**. Refresh and tab changes preserve their absolute time while retained
coverage remains; unsupported gaps show no radar. Rewind loads only the selected
national file and intersecting terminal files, not the full archive.

## Storm motion

The optional **Storm motion** compact switch defaults off. NOAA NEXRAD Level III
Storm Tracking Information (STI, product 58) supplies the projected cell tracks.
White arrows and dots appear above reflectivity and below Progs; at regional zoom,
labels identify the radar/cell and forecast lead minutes. These are NOAA's supplied
positions, not motion estimated from our contours. The interval is read from each
product's adaptation data (normally 15 minutes), rather than hard-coded. New or
stationary cells without a forecast track produce no movement arrow. Nearby radars
can identify the same storm independently; their station/cell IDs remain distinct.
Tracks are guidance, not predicted reflectivity or Doppler wind velocity. Tracking
can miss cells and is less reliable for merging or nonlinearly moving storms.

`radar-motion.ts` independently collects CONUS products from NOAA's bounded
`DS.58sti` directory listing, cached for a day. It intersects that listing with a
pinned roster of 143 WSR-88D stations from the [NWS station registry](https://api.weather.gov/radar/stations),
checked October 19, 2026. Directory prefixes alone are insufficient: `KKJK` and
`KKSG` are foreign sites, while retired `KLIX` was replaced by `KHDC`. Unsupported
stations are excluded before acquisition and do not count as missing coverage.
An incomplete, oversized or unsupported-only listing remains a collection error.
A transport-valid listing that fails validation is removed from the source cache
with a 60-second retry deadline. It cannot occupy the one-day cache through
recovery attempts or survive a restart as reusable input. A failed listing leaves
the preceding publication and its observation times intact.

To update the roster, select registry features with `stationType: WSR-88D` and
locations within 20–55° N, 130–60° W; review additions/removals against the NOAA
product directory and station-change notices, then update `MOTION_SITES` and this
provenance together. Collection has no runtime dependency on the registry.
Supported stations still undergo the same identity, format and freshness checks;
stale or invalid observations remain visible even when they contain zero tracks.

One sequential collector shares the radar upstream admission queue. It publishes
partial results every 25 stations and
waits two minutes between rounds; a motion station cannot occupy either reflectivity
worker. Raw products are capped at 512 KiB. The decoder validates WMO station/product,
message length, block boundaries, observation time and geographic coverage. It reads
packet 15 IDs and packet 24/6 forecast vectors in native quarter-km coordinates,
projects them from the radar location, and reads the forecast interval from the
tabular block. Empty-cell products and stationary circles are supported; incompatible
formats fail visibly through unavailable-source status. Invalid unchanged hashes
skip parsing, while valid unchanged scans reuse their decoded geometry.

Server health retains bounded per-station failure reasons and transition counts,
including stale products, unsupported/invalid data, source transport and backoff.
These explain unavailable motion without equating every missing track product
with a radar outage. `newestObservedAt` describes the latest published snapshot,
independently of collection time; pending future-dated scans cannot override its
freshness, and retained old observations keep their original time. The server's
[maintenance guide](../../../../tools/info-server/maintenance.md#weather-failures) describes diagnostic
limits and operational readiness.

National motion snapshots retain individual station times and source URL/hash.
History accumulates as observations arrive; there is no startup backfill. One stable
snapshot per five-minute bucket plus the latest is retained for two hours (at most
26 files). Snapshot `availableAt` is collection time, not observation time. Rewind
selects a collection available at or before the requested time. Every displayed
scan must also be at or before the displayed national composite and less than 15
minutes older, within the rolling two-hour window. Current motion never fills a
historical gap. Motion hides while national radar is unavailable or still drawing.
The panel distinguishes unavailable motion from valid reports with zero tracks and
reports source coverage, scan times and acquisition/render errors.

Motion HTTP requests only stream prepared files; they cannot initiate acquisition.
The small catalog is `/info-server/api/weather/radar/motion/latest.json` (≤32 KiB); immutable
snapshots are `/info-server/api/weather/radar/motion/<sha256>.json` (≤4 MiB). The shared disk
budget includes both encodings. History gets at most 1/64 of the server budget,
capped at 64 MiB, with the latest snapshot retained even if it exceeds that allowance.
Current/building files and six minutes of preceding catalogs are protected. Restart
restores supported decoded scans without upstream reads and removes unsupported
station failures from saved catalogs, preserving their check times and immutable
file references. The browser uses core's whole-file cache (24 files/16 MiB, one hour
unused, in its own retention category),
authenticates each digest, and loads one selected national snapshot. One native
GeoJSON source and five layers draw all tracks without per-cell DOM markers.

## API, identity and caching

- `/info-server/api/weather/radar/latest.json`: schema version 1, last preparation check,
  latest immutable scan references, unavailable station IDs, and an optional
  backward-compatible `history` array (at most 1,200 references, catalog ≤1 MiB).
- `/info-server/api/weather/radar/<CONUS|Txxx>/<observedAt>-<sha256>.json`: bounded prepared
  GeoJSON with source URL/hash, scan time, coverage bounds and dBZ contours.
- [Shared guards](../../../../packages/contracts/src/radar-weather.ts) reject
  mismatched paths/stations, invalid geometry and oversized artifacts. The client
  also authenticates the complete file digest and scan identity.

HTTP only reads prepared data; queries, zoom and additional viewers cannot launch
source acquisition or contour conversion. An unchanged raw digest reuses its
existing prepared file, including after restart. The current catalog publishes
atomically after processing, requires a national scan, and tolerates independent
terminal failures. It identifies failed source checks even when a still-valid
saved scan remains usable. National checks are due every 60 seconds independently of terminal rounds; failed
national preparation retries after 30 seconds. Terminal rounds wait 60 seconds
after completion before repeating. Source checks share a two-request,
250 ms spacing queue with overload backoff.

The shared info-server disk ceiling includes radar. History uses at most one
quarter of the configured disk ceiling, capped at 1 GiB, counting both saved HTTP
encodings. National history receives
priority; newer terminal samples use the remaining allowance. Small budgets and
source gaps can shorten coverage. Current/building files, published history and six
minutes of preceding catalogs are protected against eviction. Pruning removes
expired references atomically; restart restores retained history without converting
unchanged scans again. Released server artifacts become eligible for cleanup once
their original source check is six minutes old; protected history and preceding
catalogs keep their full lifetime. The two-hour history window and 15-minute
observation age are independent limits. See the server's
[cache contract](../../../../tools/info-server/weather.md#publication-and-recovery)
for cleanup, startup protection and storage accounting.
Browser browsing storage caps radar at 24 files/64 MiB, 16 MiB per file and one
hour unused, in its own retention category. Forecast altitude changes and
disposable grid inputs cannot evict radar files. Browser quota can still prevent
saves; radar's own older scans remain subject to LRU/age cleanup. The
[AWC budget table](../grids/README.md#time-recovery-and-budgets) owns the combined
ceilings. A small endpoint-scoped
catalog lives in the plugin storage slot. Optional saves never delay publication of usable live
data to the map. Denied radar or storm-motion catalog writes do not turn a valid
live refresh into an acquisition error. Regional chart downloads do not guarantee radar availability offline.

## Source references and verification

- [NOAA MRMS product table](https://www.nssl.noaa.gov/projects/mrms/operational/tables.php)
- [NOAA SPG product specification](https://www.roc.noaa.gov/public-documents/icds/2620070C_ICD_for_the_TDWR_SPG_Product_Specification_Bld_11.pdf), section 1
- [NOAA SPG Class 1 interface](https://www.roc.noaa.gov/public-documents/icds/2620063E_SPG_to_AWIPS_Class_1_User_ICD_Bld_12.pdf), packet 16 and compression
- [NOAA radar collection service](https://www.weather.gov/tg/rpccds)
- [NOAA RPG/Class 1 ICD, product 58 and packets 15/24/6](https://www.roc.noaa.gov/public-documents/icds/2620001AD.pdf)
- [NOAA product specification, section 18 and Appendix A](https://www.roc.noaa.gov/public-documents/icds/2620003AE.pdf)
- [D3 contours](https://d3js.org/d3-contour/contour)

`test/weather-radar.test.ts` uses captured MRMS and TDWR bytes, independently
checked GDAL values/geometry and Python bzip2/struct radial samples. It covers
partial sweeps, source identity, expiration/clock rollback, prepared-only HTTP,
unchanged scan reuse, history backfill, byte/window retention, mixed timeline
coordinates, failure isolation and disk restoration. `test/weather-radar-map.test.ts`
checks independent pending acquisitions/submissions, group-specific cancellation,
source recreation and stale-completion rejection. Browser regressions
exercise combined and historical rendering, wrapped terminal coverage without
new file requests, source-free browser requests, style recovery, saved catalog/file
restoration after a full app reload with the origin disconnected, forecast
hiding/expiration and the shared product tabs at phone sizes.
[Fixture provenance](../../../../test/fixtures/radar/README.md) records the captures.
`test/weather-radar-contours.test.ts` compares rings and hole ownership with D3,
including index-bucket boundaries, small echoes/holes, adjacent thresholds and the
0.1-cell displacement bound. Its exact-threshold plateau case rejects a distant
same-row point erroneously claimed by D3's repeated-vertex containment check.

`test/weather-radar-motion.test.ts` adds captured STI decoding, empty/new-cell
handling, identity rejection, historical alignment, unchanged publication and
restoration cases in the regular Node suite. The browser suite covers reflectivity,
history and layer ordering. Storm-motion browser rendering and physical-device
qualification still need coverage.

### Recorded pipeline comparisons, September 25, 2026

These two desktop comparisons explain the renderer and contour choices above.
They measure different source scans and stages; they are not mobile budgets.

**Polygon features and 8px source buffer.** The MRMS scan observed at
2026-09-25 16:34:40Z contained 10,578,811 decoded JSON bytes, eight threshold
features, 16,379 polygons, 28,604 rings and 564,770 closed-ring positions.
Prepared SHA-256: `fb18f1b0140fdecd2ec1c22d1e93a027b68034dd1ecfd2744e1d6600178bc9c9`;
source SHA-256: `269d29aa469c9933065d3010f7f7252d2d0b76ed166142b499e33c34bbefae9c`.
Playwright 1.63.0-noble headless Chromium, Node 24.20, MapLibre 6.9.0 and the Vite
fixture used 1280×900, DPR 1, center [−96, 38], eight fill layers, opacity 0.75,
antialiasing and tolerance 0.2px. Three alternating submissions per variant/zoom:

| Zoom | Original / changed source acceptance, ms | Original / changed map idle, ms |
| --- | --- | --- |
| 4 | 943, 919, 905 / 406, 432, 437 | 1166, 1078, 1051 / 525, 531, 533 |
| 7 | 940, 932, 890 / 402, 426, 413 | 1067, 1051, 1017 / 450, 467, 467 |

Median submission-to-idle fell from 1078 to 531 ms at zoom 4 and 1051 to 467 ms
at zoom 7. Of 1,152,000 pixels, 784 and 133 changed respectively; no new tile-edge
seams were observed. Geometry was unchanged. Timing includes transfer/indexing/
visible-tile work, excludes acquisition, saved-file reads, validation and JSON
parsing, and does not isolate GPU work. Reproduce via `/test/browser/weather-progs.html`
with its controller disabled and a scan already in memory: add fresh sources and
eight threshold layers, await idle, time `setData` through the next idle, then remove
the sources/layers. Compare the original MultiPolygons/default buffer with
`radarFeatures([scan])`/buffer 8; capture canvas pixels on a render event after idle.
The retained MRMS fixture can produce a new scan via `prepareRadar`; it differs
from this hash-identified live sample, whose online retention was temporary.

**Server contour reduction.** `node --import=tsx tools/benchmark-radar.ts` compares
pinned D3 with the current pipeline on the captured September 24 MRMS/TDWR fields:

| Capture | Positions before / after | Contour + projection + serialization before / after |
| --- | ---: | ---: |
| MRMS CONUS | 679,527 / 420,289 | 5144 / 2625 ms |
| TOKC | 45,452 / 41,794 | 135 / 30 ms |
| TATL | 7,944 / 7,136 | 16 / 13 ms |

MRMS decode stayed at 390 ms; optimized extraction/simplification took 2037/523 ms.
Geometry JSON fell from 12,766,197 to 7,943,392 bytes, excluding the small feature
wrapper. Lossless cleanup alone left 587,821 positions; further reduction uses the
bounded tolerance. TDWR polar crossings retain their separate projection policy.
A Chromium 153.0.8010.12 software-rendered comparison in Playwright 1.63 used
1024×768, DPR 1, center [−97, 37], the same eight threshold layers, buffer 8,
tolerance 0.2 and opacity 0.75. With data preloaded, three alternating fresh-source
runs measured median setData-to-idle 634→451 ms at zoom 4 and 517→350 ms at zoom 7.
Another Chromium regression suite ran concurrently. Of 786,432 pixels, 442/609
changed at those zooms; 86/82 changed by more than 32 in an RGB channel. No map
errors were observed; small edge differences remain expected, and this sample
does not cover every storm geometry, zoom or device.
