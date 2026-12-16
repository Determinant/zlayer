# Cloud, freezing, icing and wind forecasts

[AWC Weather](../README.md) / Numeric forecast grids

The plugin displays one shaded field plus independently enabled wind barbs and
advisories. Cloud bundles contain coverage, base, top and both freezing diagnostics;
icing bundles contain probability, severity and SLD at one native altitude.
The icing slider selects actual manifest levels, including gaps, and never invents
intermediate heights. Unavailable saved heights remain explicit until changed.
Positive SLD can add a red hatch to probability/severity. Opacity defaults to 70%.
The [plugin guide](../README.md#display-and-selection) describes toolbox and inspection
behavior; the [winds guide](winds.md) describes vertical interpolation and barbs.

`native-source.ts` owns pure source descriptors, index parsing and catalog guards;
`client.ts` owns catalog requests. Before loading, `selection.ts` pairs a frame
with its native/archive family and validates required native records. Conversion
jobs use those discriminated selections, including distinct native/archive wind
inputs. `identity.ts` owns stable serialized identities and the prepared artifact
path shared by the browser and server. Selection tags never enter stored frames,
so existing source-addressed cache identities remain unchanged.

Inspect values from the numeric bundle, never from colors. Every covered point is
inspectable, including unshaded cells; wrapped longitudes use the canonical domain.
Cloud inspection shows all five diagnostics, icing all three at its selected
altitude, and enabled winds their components/temperature/height. Base/top do not
imply a full vertical cloud profile.

## Source meaning and limits

The source is NOAA model guidance used by aviation weather products. It is not a
pixel-for-pixel copy of AWC GFA. Initial coverage is CONUS.

| Field | Qualified encoding / displayed meaning |
| --- | --- |
| HRRR TCDC, entire atmosphere | Percent total-column cloud coverage, including clouds above FL180 |
| HRRR HGT, cloud base / top | Lowest/highest diagnosed cloud heights, geopotential metres converted to feet MSL; cloud base is not a ceiling |
| HRRR HGT, 0°C isotherm | Lowest freezing diagnostic; the bottom-up diagnostic may return the model surface when the lowest levels are below freezing |
| HRRR HGT, highest tropospheric freezing level | Highest freezing diagnostic, identified separately by surface 204; do not infer a complete set of intermediate crossings |
| IFI 0/19/233, local table 1 | Icing probability, source fraction ×100 to percent |
| IFI 0/19/37 | Severity 0/1/2/3/4 = none/trace/light/moderate/severe |
| IFI 0/19/217, local table 1 | SLD potential index 0–1, not a probability; negative values remain **unknown**, never zero |

The [NOAA diagnostic guide](https://rapidrefresh.noaa.gov/RAP_var_diagnosis.html)
describes the cloud and freezing diagnostics. The [HRRR inventory](https://www.nco.ncep.noaa.gov/pmb/products/hrrr/hrrr.t00z.wrfsfcf00.grib2.shtml)
identifies their surfaces. The [FIP2 product description](https://nsdesk.servicenowservices.com/api/g_noa/nwspc/res2/dc3cf44f47f8f290f6550c03e16d43d0)
describes SLD potential, and [NCEP severity table 4.228](https://www.nco.ncep.noaa.gov/pmb/docs/grib2/grib2_doc/grib2_table4-228.shtml)
defines categories. The server's GRIB decoder validates IFI's NCEP/AWC center, subcenter and
local-table identity, including numeric fields, rather than relying on decoder mnemonics.

IFI levels are derived from validated records, currently 500–30,000 ft MSL in
500-ft steps. This differs from some written product notices; the UI uses actual
published levels. Heights are MSL model levels, not pressure flight levels.
Same-cycle HRRR surface height provides an explicit below-terrain mask, only when
its geometry exactly matches IFI. Source bitmaps are preserved independently.
Severity is unavailable wherever the probability bitmap is unavailable: an
unmasked severity zero alone cannot establish no icing. Reserved categories and
negative SLD retain unknown state. A masked cloud-height diagnostic is shown as
**No cloud base diagnosed** or **No cloud top diagnosed**, rather than a data
availability error: NOAA documents absent cloud layers as undefined heights.
These labels describe each diagnostic independently, including when cloud coverage
has its own valid value; they do not replace total-column coverage with a clear-sky
claim. A numeric zero SLD value is **No SLD forecast (0.00)**; negative/unmapped
SLD is **SLD undetermined**. Both remain unshaded. Failed acquisition, missing icing
samples, outside coverage and below-terrain levels keep their separate statuses.

Unresolved source questions are the meaning of negative SLD, operational
freezing-diagnostic mapping and late-hour IFI input lineage. Sampled raw F017/F018
fields differed from F016; that does not prove independent driving-model guidance
at every lead. Decode each supplied lead with its actual time. Probability/SLD
masks can change over time, so they are not substitutes for terrain masks.
Retained [source samples](../validation/2026-09-22-grib.json) and
[vertical/horizon samples](../validation/2026-09-22-ifi-horizon.json) are dated evidence,
not full-cycle qualification. Independent operational depiction comparisons and
physical-device/flight qualification remain outstanding.

## Browser source and cache contract

The default endpoints are `/api/weather/grids/{clouds,icing,winds}.json`. The
[info server](../../../../tools/info-server/README.md#source-and-cache-contract)
owns complete-cycle discovery, pinned acquisition, projection and native-field
preparation. Catalogs describe complete prepared generations. Background updates retain the
previous catalog until every replacement artifact is saved; HTTP reads never start
preparation. The PWA has no server-readiness protocol or partial-catalog state.
The server rejects older model runs while allowing validated corrections within
the current run. Referenced immutable files retain their original bytes and
source-check times across restart and beyond their ordinary retention age;
availability does not establish freshness. See the server's
[cache contract](../../../../tools/info-server/README.md#source-and-cache-contract)
for budgets, protection and expiry.

Native artifacts use
`<product>/<run>-<lead>-<level>-<identity>.zwp.gz`; pressure levels use `p<hPa>`.
Identity is SHA-256 of `gridKey`: converter, model, run, valid time, native level,
source paths/index digests/ranges, model object versions and output geometry.
Check timestamps are excluded. An object revision changes identity even when its
index is unchanged. The server's [acquisition contract](../../../../tools/info-server/README.md#source-and-cache-contract)
defines conditional reads using HRRR ETags or IFI modification time/length,
including the limitations of IFI's timestamp-based validator.
Older saved catalogs without object versions remain readable with their original
artifact identities; new discovery always supplies versions.
`native-catalog.ts` keeps the published and browser-saved wind `frames` list at
703 pressure descriptors. The optional `surfaceFrames` extension carries all 19
10 m anchors; new readers validate it and normalize both lists into one internal
manifest. Older PWAs ignore the extension and keep their existing pressure URLs
and cache identities. Previously saved combined manifests also remain readable.
Current qualified HRRR/IFI outputs retain their GDAL reference hashes after the
longitude-bound and central-meridian fixes described in the [geometry guide](../geometry.md).
The converter identity and file formats remain unchanged for those outputs;
qualifying a new model/grid profile still requires its own reference evidence.
The server rejects changed source identities with 409 rather than substituting a
new cycle. The PWA checks artifact identity, compressed-byte SHA-256, format and
numeric bounds. The 4096 m projected geometry is canonical across JS engines;
saved catalogs with last-bit coordinate rounding remain readable.

The browser receives prepared bands, not raw GRIB. Its worker inflates and validates
them, transferring buffers for rendering and point inspection. Wind altitude
interpolation runs in the PWA. It uses same-run model terrain at
`winds/<run>-terrain-<identity>.zwt.gz`, whose identity includes converter, run,
geometry and terrain record. Terrain gzip contains a 168-byte v1 header with the
162-character source-grid signature and padding, followed by Float32 metres.
Validate exact size, signature and bounds; NaN preserves missing/outside terrain.

`packed.ts` owns `ZAWCPACK` v1: a 16-byte header (version, width, height, band count)
and 12-byte descriptors (field ID, encoding, offset, length), with four-byte-aligned
little-endian bands. Percent/severity use uint8, SLD hundredths, heights int16 tens
of feet, and wind/temperature int16 tenths. Four codes distinguish missing,
below-ground, unknown and outside coverage. Packing requires exact Float32
round-trips; other bands remain Float32, including unrounded interpolated winds.
Reading checks descriptors, bounds, exact length and every value. Main-thread
sampling reads compact bands without reconstructing a float bundle. Each frame's
bands inflate together; independent field reads are not implemented.

Core `files().deriveResult()` owns request sharing, cross-window locks, integrity
receipts, corruption repair and optional saving. Existing source-addressed URLs
and `packed-v1/` keys remain cache identities, not live proxy routes. Older Float32
artifacts migrate after bounded authenticated reads and numeric validation; remove
old bytes only after successful replacement. Pre-Google native catalogs require an
online refresh because index/range mirror identity must agree. Local checksums
establish saved-byte integrity, not an upstream GRIB checksum absent from indexes.

Validated data becomes display-ready before optional encoding/storage completes.
The scalar worker is reused, terminating on cancellation/error or after 30 seconds
idle. A separately admitted wind job owns its worker until completion/cancellation;
its input waits leave scalar acquisition available. Worker numeric calls share one
CPU slot. Completed inflation releases its reader without awaiting cancellation of
an already closed stream, avoiding a WebKit stall.

### Regional wind delivery

Native wind catalogs with `windBlocks: 1` also publish 128×128-cell regional
blocks. Adjacent pressure levels form groups of four, independently for each
forecast hour. The 10 m anchor has its own group; terrain is shared once per run.
The block values are copied from the existing prepared planes, preserving the
grid resolution, all four fields and sentinel meanings. The server does not
compute route-specific winds or selected-altitude slices.

`wind-blocks.ts` owns grouping, identity and regional decoding. A group identity
includes its format version, block size and every contributing plane's full
source identity. Block size and grouping are fixed by capability version 1;
changing either requires a new capability version. The server stores each group as one indexed archive at
`winds/<run>-<lead>-<level>-<identity>.zwb`, avoiding one disk entry per region.
`<archive>/<tile>.gz` serves a precompressed member, with its own SHA-256 and
`X-Weather-Artifact: <identity>/<tile>`. Requests neither acquire upstream fields
nor compress/interpolate data. Archive preparation shares the existing two-worker
pool and finishes before catalog publication; restoration authenticates both
delivery views. Older catalogs without the capability use the original planes.
The new PWA is required to request regional blocks. Keeping full-plane artifacts
and the pressure-only `frames` view supports installed PWAs, but cannot reduce
their requests to a route corridor they do not transmit.

An archive starts with `ZAWCBLK1`, uint16 column/row counts and a uint32 entry
count. Each 40-byte entry contains uint32 offset/length and a 32-byte SHA-256.
Offsets are relative to the archive. Each gzip member contains `ZAWCCOL1`, uint16
width/height/level-count/terrain-flag, then a uint32 byte length per level and its
four-byte-aligned `ZAWCPACK` bytes. Terrain members contain one array of little-endian
Float32 metres, retaining NaN for missing coverage. All integers are little-endian.
Archives are bounded to 128 MiB; compressed and decoded regional members to 2 MiB.
The decoder checks geometry, count, exact lengths and numeric bounds.

AWC owns regional requests through the same core file acquisition, worker admission
and plugin storage budget as map inputs. The regional namespace has ceilings of
128 files / 32 MiB; the aggregate AWC budget still applies. Route sampling reuses
saved map planes where available, otherwise it acquires only the intersected
regions and retains all four levels' requested columns in its existing 4 MiB LRU.
Concurrent identical regional reads share acquisition and cancellation. A later
national map request still needs its full planes: these are two materialized views,
not interchangeable file-cache entries. The map's transfer path is unchanged.

The [winds guide](winds.md#route-sampling) owns interpolation and measured delivery
evidence; the [server guide](../../../../tools/info-server/README.md#source-and-cache-contract)
owns generation retention and deployment capacity.

## Published contract

This earlier preconverted-feed format remains supported for archived data and
fixtures when `VITE_ZLAYERS_AWC_GRID_URL` is explicitly set. It is not the default
production path and does not impose a server-publisher requirement.

`packages/contracts/src/awc-grids.ts` owns version 1 runtime validation.
`clouds.json`, `icing.json` and `winds.json` each describe one independently published generation:
model, reference time, upstream check time, publication time, exact fields,
Web Mercator grid, and immutable frame descriptors. All instants are UTC epoch
milliseconds. Each descriptor carries valid time, optional native altitude,
compressed/decoded byte lengths, SHA-256 and original source URLs.

Files live at `runs/<generation>/<frame>.zwg.gz`. Gzip is **file encoding**, not
HTTP `Content-Encoding`. After decompression the header is 16 bytes: ASCII
`ZAWCGRID`, then little-endian uint16 version (1), width, height, and band count.
Band-major little-endian float32 cells follow, north-to-south rows. Grid bounds are
pixel edges in WGS84; positions are evenly spaced in EPSG:3857. Cloud bundles
contain all five cloud/freezing fields; an icing bundle contains three compatible
fields at one time and altitude. Wind bundles contain height, true east/north wind
components and temperature at a native pressure level (`pressureHpa`, with
`altitudeFtMsl: null`); the [winds guide](winds.md) specifies units, rotation and
browser-derived selected slices. This source format does not change when the
display uses MSL/flight-level interpolation.
The immutable generation also retains its manifest
and decoder/source provenance.

Conversion computes a shared nearest-cell index map with zero
transformation-approximation tolerance, then samples every field through it. Heights round to
10 ft, percentages to 1%, and SLD to 0.01. The default 4096-metre **projected**
spacing gives 1658×1004 cells over the initial bounds; projected spacing is not
a claim of constant ground resolution or increased model resolution.

Explicit float32 sentinels are `-9999` missing, `-9998` below model terrain,
`-9997` unknown source value and `-9996` outside coverage. All four remain
transparent so absent diagnostics and unavailable values do not add apparent weather shading. Point
inspection retains their distinct meanings; an unshaded area does not establish
the absence of weather. Finite zero is valid data: zero cloud coverage, icing
probability, icing severity and SLD potential are transparent, while zero-height
diagnostics remain colored. Red hatching still indicates positive SLD potential
over an available icing field. Color bins are defined once in
`presentation.ts` for map and legend. Height thresholds are lower inclusive at
1k, 3k, 6k, 10k and 18k ft; percentage thresholds are 10, 25, 50 and 75%.

## Time, recovery and budgets

Each product uses its latest native frame at or before the selected time, less than
one cadence old and within the horizon. There is no temporal interpolation, future
frame substitution or invented IFI F000. Icing uses exact native heights; winds use
[vertical interpolation](winds.md#source-and-levels). An advisory-only timeline stop
can reuse an applicable hourly grid without loading or uploading it again. Keep
all published stops even when palette colors or a local view look unchanged.

A changed time, level, field or generation clears obsolete imagery and inspected
values until matching numbers and pixels are ready. Field and level changes retain
the inspected location and panel state. Details show unavailable values while
loading. Cancelled results cannot regain the display. Warm replacements commit
synchronously. Pan/zoom keeps the full-domain
image while any viewport SLD detail is redrawn, with matching pixels/bounds committed
together. Point inspection always uses the committed full-domain numeric bundle.

Only demanded, mounted, visible, online products refresh catalogs, every five
minutes after completion; failures retry after thirty seconds. Clouds/icing and
winds refresh independently. Within one family, changing fields or altitude does
not restart polling. A replacement catalog becomes live after its selected frame
validates, or a current frame if the pinned time disappeared. Its offline pointer
advances only after a matching file saves; until then preserve the old offline
catalog and restrict new acquisition to nearby frames.

Load the selected frame first; speculative acquisitions start only after its
validated data is usable, so an adjacent file's optional save cannot take the
decoder slot ahead of the selection. Shaded fields then save Now through their horizon
plus an older pinned frame, at the chosen altitude. Barbs alone warm adjacent hours;
temperature extends that same wind stream to the selected-altitude horizon. No
all-altitude PWA download is implied. Existing source inputs and saved conversions
are reused. Field changes within a bundle reuse its numbers.

`planning.ts` derives the selected/nearby horizon, then computes speculative
starts, preparation status and retry deadlines from explicit inputs and receipt
state. These decisions perform no acquisition or storage. `controller.ts` applies
the plan and owns cancellation, catalog adoption and optional persistence; its
reconciliation guard handles synchronous store and decoded-memory callbacks.
`receipts.ts` owns per-frame save/error bookkeeping, pruning and retry eligibility.
Inventory checks retain receipt identities, so late results cannot overwrite a
newer save or repair even if its saved flag has the same value. New selections
join matching in-flight work before releasing speculative consumers.
The client's decoded-frame receipts use the same identity check before applying
inventory results, so stale checks cannot overwrite newer persistence evidence
before the controller receives them. Metadata-only frame copies share that identity.
Map gestures pause new speculative starts; selection changes debounce them for
150 ms. Relevant work already running finishes even if enabling another stream
reduces concurrency. Selected loads continue while preparation is paused.

Progress counts successful file saves or receipts together with a saved catalog,
not downloads or decoded frames. Completion bookkeeping survives tab/visibility
changes for each product's current-level horizon; wind discovery adds its work
without resetting scalar completion. Source/level changes invalidate incompatible
receipts. Optional save failure leaves live/nearby data usable, stops distant work
and reports **Offline save incomplete**. **Retry forecasts** retries file/catalog
saves and failed renderers. Rendering failures clear the layer and report errors;
ordinary status updates cannot trigger endless redraw retries.

`catalog-storage.ts` saves catalog bodies in core's bounded `grid-catalogs` file
cache. Settings hold only a small endpoint/source/check-time pointer and SHA-256
digest: complete icing and wind catalogs together can exceed the origin's
`localStorage` quota. Each product retains at most two 4 MiB catalog bodies.
Saving serializes file publication and pointer replacement across consumers and
windows. The previous body stays protected until the new body is saved and the
pointer commits, including across endpoint migration; a failed save leaves the
previous offline catalog usable.
Legacy inline catalogs remain readable and migrate on the next successful save.
Restore authenticates cached bytes without network access. Unload cancels pending
restores/saves, and a late restore cannot replace a newer live catalog.

Forecast image-source errors also clear displayed values and hide the failed
image. Camera movement cannot restore it; explicit retry or a different forecast
recreates the source before publishing another image.

Saved counts are reconciled against core file inventory after publication/eviction
hints (including other windows), on resume or demand changes, and roughly once a
minute during active clock updates. These batched checks read keys, not grid bodies, and
do not touch LRU order. Evicted receipts become incomplete while decoded nearby data
remains usable. They stop distant preparation until **Retry forecasts** or a verified
file repair, avoiding repeated downloads that immediately evict one another.

A saved timeline removes repeated downloads for retained files, not decoding or
rendering. Distant saved files use receipt inventory during preparation and validate
bytes on selection. Distant new downloads release decoded buffers after saving.
The decoded neighborhood prioritizes selected, next and previous bundles across
both streams. Evictions notify controllers to release obsolete references.

| Resource | Bound |
| --- | --- |
| Cloud/freezing forecast category | 19 files / 304 MiB across converted and archived namespaces |
| Icing forecast category | 18 files / 288 MiB across converted and archived namespaces |
| Wind/temperature forecast category | 19 files / 304 MiB across converted and archived namespaces |
| Forecast catalogs | Separate cloud, icing and wind categories, each 2 files / 8 MiB; 4 MiB per file |
| Progs charts / Progs coverage | Separate 64-file / 32 MiB and 32-file / 8 MiB categories; full validated catalogs fit |
| Radar / storm motion | Separate 24-file / 64 MiB and 24-file / 16 MiB categories; one-hour unused expiry |
| Disposable inputs, images and unclassified compatibility files | Shared 96-file / 256 MiB default pool; 48-hour unused expiry |
| Native pressure inputs | 64 files / 256 MiB within the disposable pool |
| Model terrain | 4 files / 32 MiB, at most 8 MiB each; disposable pool |
| Full-domain images | 24 files / 32 MiB, at most 8 MiB each; disposable pool |
| Other compressed forecasts | 16 MiB per file |
| Numeric bundle | 48 MiB decoded; at most 4096 pixels per dimension |
| Shared decoded neighborhood | 96 MiB per page, additional to displayed/replacement references and worker scratch |
| Full-domain rasters | Three / 48 MiB; each canvas/raster at most 2048×2048 / 16 MiB |
| Acquisition | Two scalar jobs and one independent wind job; at most three 16 MiB inputs |
| Numeric worker calls | One at a time through core's task limiter |

Numeric category budgets fit their entire F00–F18 (or IFI F001–F018) horizon,
even at the 16 MiB per-file limit. These are independent ceilings, not allocations:
all AWC pools together permit at most 296 files / 1,272 MiB of payload, with cache
keys/receipts and browser overhead additional. Typical occupancy depends on
compressed data and enabled products; the browser may provide less quota.

Core retention groups isolate categories. Icing altitude changes can evict older
icing selections; wind altitude changes can evict older wind selections. Neither
can displace cloud, Progs or radar data, and disposable pressure inputs/images
cannot displace finished forecasts. Numeric requests protect the complete hourly
cohort for the same endpoint, source generation and altitude from their own
age/capacity/quota cleanup. Source identities across the entire timeline define
that cohort, so same-run corrections replace old bytes while native source-check
timestamps alone do not. Exact current file identities also protect unchanged
hours carried into a corrected catalog; cleanup removes obsolete identities first.
Another altitude or run in the same category can evict
the previous selection, including selections in other windows.

On browser quota pressure category saves first reclaim disposable files, then
older cohorts in their own category. If those are insufficient, the save fails
without deleting another hour in the requested cohort or another category.
The live result remains usable and offline progress stays incomplete. Existing
cache identities remain readable and acquire their category on validated use.
Protected cohorts are not permanent offline packs: browser eviction, explicit
reset and a replacement selection can still remove them. Unprotected entries
use LRU cleanup under count/byte pressure and expire after 48 unused hours for
numeric forecasts, Progs and disposable files; radar/motion use one hour.
Cleanup runs during cache use, with access receipts separate from compressed bodies.
Radar continues to load selected scans;
these policies do not start a full national/terminal-history download.

Core owns transfers, storage, eligible LRU/age cleanup and publication locks.
The protections above apply to app-managed eviction; saved timelines remain
subject to browser storage loss.
Without Web Locks, reads work but optional saves are skipped. Corrupt saved files
repair online; offline reads use only retained files. All weather storage participates
in full local reset, independently of regional chart completeness. See
[core file caches](../../../../docs/architecture/layer-plugins.md#plugin-file-caches).

Frame work has a one-minute overall deadline; failures retry after one minute or
explicit retry. Optional storage waits stop after ten seconds, but an uncancellable
mutation holds its publication lock until it settles. Hidden/disabled/detached
layers stop preparation and release neighborhoods. Offline selection can warm
saved adjacent frames without network or full-horizon preparation.

Source check, browser check, model run and forecast valid time remain separate.
Runs older than three hours, source checks older than 90 minutes, browser checks
older than ten minutes, failed checks and restored-only data are visibly outdated.
Future metadata is rejected; reading a saved artifact never advances freshness.
Server HRRR discovery can recover a damaged primary copy from NOAA's alternate
mirror before selecting an older run. The complete horizon and terrain remain
pinned to one provider's indexes and object validators; see the
[server source contract](../../../../tools/info-server/README.md#source-and-cache-contract).

### Forecast download scope

**Forecast downloads** in the cloud, icing and wind controls is one shared saved
preference. **Full timeline** remains the default for shaded forecasts.
**Selected and adjacent hours** limits background acquisition to the selected hour
and its immediate neighbors, reducing transfer and preparation work on mobile.
Switching scope cancels distant pending saves without discarding completed files
or reloading the selected forecast. Wind barbs alone retain their adjacent-hour
scope in either setting. Only successfully saved hours are available offline;
this setting does not change forecast coverage, resolution or source timestamps.

### Raster ownership

`presentation.ts` owns map/legend colors and transparent sentinel behavior. Full-domain
images serve ordinary fields through camera changes; only screen-space SLD hatching
needs a viewport redraw. Detail viewports sample canonical grid longitudes and
measure pixels in the visible world copy, preserving SLD spacing across longitude
wraps. Sampling reuses repeated rows/columns, yields about every
six milliseconds and checks cancellation. Opacity/status changes do not resample.
`ImageSource.updateImage` submits each committed image once; there is no animated
canvas source. Disabling/detaching releases rasters, canvas, map source and references.

Core caches gzip RGBA images under endpoint, complete forecast identity, field,
SLD setting and `rgba-v1` render version. Bump that version for changed palettes,
sampling, transparency or hatching. Fields without SLD hatching normalize that
setting off in both memory and persistent image identities, avoiding duplicate
images for cloud, freezing, temperature and SLD-potential fields. Exact expected
pixel length and integrity are validated; corrupt images rebuild from numeric data.
Image hits avoid recoloring but never establish numeric readiness, saved forecast
counts or freshness. One
image operation runs at a time, exposing usable pixels before optional saving.

These are allocation limits, not measured tablet peaks. Worker scratch, candidate
buffers, retained images, canvas and GPU copies can overlap. See
[wind working memory](winds.md#time-preparation-and-cache). Local DevTools timings
in `performance.ts` retain at most 64 samples and one entry per stage; nothing is
sent remotely. Image submission timing does not measure GPU completion.

## Delivery and verification

Leave both AWC feed overrides blank for the shared server in development and
production. Forecasts are not bundled into `public/` or the offline shell.
The [server guide](../../../../tools/info-server/README.md) describes backend deployment and HTTPS reverse-proxy requirements.

`test/weather-grib.test.ts` and [captured GRIB fixtures](../../../../test/fixtures/awc-grib/README.md)
compare numeric decoding/projection with independent GDAL hashes. Independent Proj4
comparisons in `test/weather-projection.test.ts` additionally cover tangent/secant Lambert parameters,
date-line source/meridian differences, exact nearest-cell selection, wind-axis
directions and vector magnitude within output rounding. Source longitude guards
check GRIB2's encoded 0–360° domain before wrapping, including missing/reserved
values; unsupported metadata cannot masquerade as outside coverage. Processing and
discovery cases cover complete source horizons, pinned identity and cache reuse;
grid/cache cases cover sentinels, cancellation, quota and repair. Browser cases in
`test/e2e/weather-{awc-grids,native,winds}.spec.ts` cover display, stepping and offline
recovery. Their existence and historical reference outputs are not a current pass.
Independent operational comparisons and physical-device readability/memory checks
remain separate release requirements.
