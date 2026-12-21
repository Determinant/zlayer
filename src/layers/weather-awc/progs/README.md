# Surface analysis and Progs

[AWC Weather](../README.md) / Progs

Progs combines global NOAA/GFS sea-level pressure with regional NOAA/WPC surface charts on the existing weather map. It is an
independent overlay: changing a tab or shaded field does not turn it off. Progs
starts off and its switch is saved with plugin preferences. NOAA's analysis and
forecast coverage varies by chart; the numeric weather fields retain their CONUS
coverage. The [plugin guide](../README.md#display-and-selection) describes shared tabs,
timeline and toolbox sizing on short viewports.

Progs matches Radar's 12px control/status text and 11px supporting metadata.
The main switch, Isobars switch and retry action use core's 32px compact buttons,
including on touch screens. Source errors retain their warning color; the H/L
legend centers its symbols on a contrasting badge. Reference-cycle metadata in
Weather Details uses the shared 11px weather freshness style.

The separate **Isobars** switch starts on and saves its preference.
It hides contour lines and numeric pressure labels together, including
pressure numbers near H/L centers. H/L symbols, fronts and nonnumeric chart
annotations remain visible. NOAA's text records do not classify center versus
contour pressure, so the switch groups all pressure numbers without guessing a
geometric association. Hidden pressure numbers are not inspectable. Switching it does not rebuild a WPC chart; enabling it requests the selected
global pressure frame when needed. Its state survives forecast changes, stowing and style recovery.

The separate **Precipitation / weather** switch also starts on and saves its
preference. It adds AWC's NDFD shading beneath advisory outlines, wind barbs,
radar and the pressure-chart strokes. Turning it off leaves the pressure chart
visible. Coverage has its own loading, displayed-valid-time and error status;
chart readiness never implies that the shading is available.

## Global sea-level pressure

Progs automatically combines global GFS sea-level pressure with WPC fronts,
H/L symbols and other regional chart annotations. There is no pressure-source
switch. Once the selected GFS frame is accepted by the map, WPC pressure
lines/numbers are hidden to avoid overlapping pressure fields. WPC pressure
remains a regional fallback while global data is absent, loading, failed or
outside its forecast horizon. This is composition of prepared sources; contours
from different fields are not joined or interpolated at geographic boundaries.
Each source retains its own coverage and valid time, and global model pressure
does not extend human-analyzed fronts worldwide.
The panel separately reports GFS model run, accepted displayed valid time, source
checks and failures. Pressure is in hPa with 4 hPa contour intervals.
Radar and storm-motion layers stay beneath pressure lines regardless of enable
order, source retry or style restoration; WPC fronts remain above global pressure.

The server reads PRMSL from NOAA's public GFS 0.25° GRIB2 objects at
`https://noaa-gfs-bdp-pds.s3.amazonaws.com/gfs.YYYYMMDD/HH/atmos/gfs.tHHz.pgrb2.0p25.fFFF`.
Cycles are 00/06/12/18 UTC; this product publishes leads 0–72 hours every three
hours. It discovers the last lead first, considers at most three recent cycles,
and publishes only a complete 25-frame cycle. A still-publishing cycle (403/404
or a changed pinned object) can fall back to a complete preceding cycle. Other
acquisition/interpretation failures retain the previous publication with an error.
It never rolls a retained cycle backward, except following wall-clock rollback.

A strong object ETag and size pin the indexed PRMSL byte range. Index identity,
forecast lead, GRIB identity, global geometry, scanning, packing and every scalar
value are validated. Only the pressure range is acquired, not the full model file.
Version-pinned raw ranges are reused for up to 24 hours; discovery checks every
five minutes and retries failures after thirty seconds. Decoding/contouring runs
in one cancellable worker at a time, outside HTTP. Complete cycles publish
atomically; current/building files and ten minutes of previous references are
protected in the shared cache. Restart validates all referenced immutable files.
Semantic GRIB rejection quarantines only the exact rejected raw observation for
thirty seconds, allowing a repaired range with the same object ETag to recover.
Geometry limits and local worker failures retain valid raw inputs for retry.

The 1,440 × 721 field covers 0…359.75° longitude and +90…−90° latitude. Marching
squares joins cyclic longitude edges, resolves saddle cells with the bilinear
asymptotic decider, and splits lines at the date line. It does not add raster-edge
outlines, smooth or simplify the sampled contours. The map's Mercator projection
limits the visible polar area; the underlying field still covers the poles.
Independent GDAL reference values and geometry/recovery tests live in
`test/fixtures/global-pressure/` and `test/global-pressure*.test.ts`.

`/info-server/api/weather/progs/global-pressure.json` serves the complete catalog;
`/info-server/api/weather/progs/global-pressure/<sha256>.json` serves immutable geometry.
Catalogs are bounded to 64 KiB, frames to 8 MiB / 200,000 positions / 5,000 lines,
with at most 10,000 positions per line. Contouring enforces output limits while
tracing and caps cumulative graph allocation at 400,000 nodes, allowing coincident
intersections at exact contour levels. Each node stores two neighbors and its
visited flag without separate adjacency arrays or a visited set. Serialization
writes one bounded line at a time into an 8 MiB buffer instead of building the
complete JSON string before checking its size. Each artifact
retains model/run/lead/valid time and raw URL, hash, byte range, ETag and object size.
`healthz.globalPressure` reports availability, run/horizon, check time, pending
candidate and errors. Readiness requires a source check under ten minutes, a model
run under eighteen hours and an unexpired horizon. The release probe authenticates
every native frame as well as the catalog.

The PWA fetches only metadata until a frame is selected. Native times contribute
to the shared timeline. Selection holds the preceding three-hour forecast until
the next frame; it never extrapolates outside the published horizon or chooses a
future frame for Now. Saved catalogs, failed/stale checks and old model runs are
labelled cached/unverified. The browser authenticates the selected artifact's
hash and identity, renders validated live bytes before optional persistence completes,
retains one decoded frame, and saves at most eight visited
files / 32 MiB with a 48-hour unused lifetime. A saved catalog does not promise
that every forecast is available offline. Missing files remain visible errors.
Changing selections hides the prior geometry until MapLibre accepts the new
source. Disable/teardown releases resources; retry, catalog refresh and style
recovery cannot let a superseded completion claim the displayed time.

## Precipitation and weather coverage

AWC's operational [GFA guide](https://aviationweather.gov/gfa/help/) describes the
colored areas as NDFD weather coverage. They are separate from WPC's vector
pressure charts: green is rain, blue snow, purple mixed precipitation, pink ice,
and yellow fog. The expandable legend retains AWC's chance/likely colors, severe
thunderstorm, haze, smoke and dust colors. Chance means probability up to 50%;
likely means over 50%. These are forecasts, including the image shown beside the
latest analysis. Transparent pixels do not establish clear conditions.

The server acquires the companion
`/data/products/wpc/YYYYMMDD/YYYYMMDD_HH_Fhhh_ndfd_sfc_wx_m.png` images for the native
stops in the same Progs catalog. This is an undocumented AWC web-product interface,
checked against the operational GFA renderer on September 25, 2026. The original
PNG colors and pixels are retained. AWC's Web Mercator image bounds are
`[-134.691116, 18.898478, -61.308891, 56.152813]` (west/south/east/north); the product
covers CONUS, not the whole pressure-chart domain. The supported RGBA images are
900×600 or 1800×1200 pixels. Dimensions, encoding, PNG checksums and decoded pixel
count are validated before publication, in a cancellable worker.

Each image has its own valid time, source URL, byte hash and source-check time.
`chartReferenceTime` identifies the WPC filename cycle, **not** an NDFD model run
or issuance time. PNGs contain no embedded valid-time metadata: identity depends
on the catalog and dated source filename. We do not infer hourly images, extract
numeric conditions from colors, or synchronize separate source checks by
retimestamping them.

Now selects the image at the most recent analysis stop, for at most six hours.
Forecast selection uses the preceding native stop until the next stop; the final
stop applies only at its exact time. Each absent image breaks that interval.
AWC can return 404 for a chart whose pressure geometry is published, particularly
at the distant end of the horizon. Such stops remain explicit gaps, labelled
**Weather coverage not published for this chart**. Other acquisition or validation
failures retain the preceding catalog and show an error. Missing data is never
represented as a clear-weather image or filled with an earlier frame.

`/info-server/api/weather/progs/coverage.json` serves `ProgsCoverageCatalog` version 1. Immutable
images live at `/info-server/api/weather/progs/coverage/<sha256>.png`. The independent background
updater shares AWC's request queue and catalog cache with pressure charts. It
publishes only after all available images validate and save, checks every five
minutes, and retries failures after thirty seconds. Corrected bytes replace an
image even within the same naming cycle. Rollbacks cannot replace a newer chart
range or overlapping reference cycle. The updater checks that ordering immediately
after parsing the catalog, before downloading or validating any images. HTTP
performs no upstream acquisition.
Current/building files and ten minutes of preceding catalog references are
protected in the server's shared cache; restart restores validated publication.
`healthz.progsCoverage` reports readiness, checks, the next scheduled attempt,
the explicit analysis time, available times, gaps and errors.

Catalogs are limited to 64 KiB and 32 stops; PNGs to 1 MiB each and 8 MiB per
catalog. Browser storage holds at most 32 images / 8 MiB with a 48-hour unused
lifetime in its own retention category. The browser authenticates each image's length/hash before
use, reuses unchanged bytes and verifies retention before persisting a catalog.
Validated live images can display before optional saving completes. Failed saves
preserve the preceding offline pointer. A restored catalog is unverified, and an
evicted image reports unavailable when selected. Checks older than ten minutes,
clock rollback and refresh failures are also unverified.

Map changes hide the preceding image while its replacement loads. The renderer
keeps one decoded image, uses nearest-neighbor sampling at 75% opacity, supports
wrapped map worlds, and releases images on teardown. Source failures clear the
displayed time and expose **Retry surface weather**. That action retries Progs
and its shading without retrying failed numeric-field renderers. Style recovery
restores the selected image from the retained controller/cache.
A successful live catalog refresh also retries failed shading, including after
reconnect repairs the same image hash. Ordinary clock/status updates do not retry
failures, and healthy imagery is retained through unchanged refreshes.

## Source and weather meaning

The server uses the same public catalog and WPC GeoJSON files as AWC's web Progs
view: [`/api/data/progchart`](https://aviationweather.gov/api/data/progchart) lists
`/data/products/wpc/YYYYMMDD/YYYYMMDD_HH_Fhhh_wpc.geojson` files. Each catalog entry
supplies an absolute `vsecs`, a forecast lead `fhr`, and a dated filename. The
GeoJSON metadata supplies the reference cycle `datim` and `fhr`. All must agree.
This is an **AWC web-product interface**, not one of the products listed in AWC's
[documented API](https://aviationweather.gov/data/api/); schema changes must fail
visibly and leave the last validated snapshot available. The gateway shares its
AWC request queue, custom user agent and backoff with other weather acquisition.

The complete chart contains:

- Isobar lines and independent pressure labels in hPa (equivalent to millibars).
- H/L centers, hurricane and tropical-storm symbols.
- Cold, warm, stationary and occluded fronts, including forming/weakening qualifiers.
- Distinct trough, dry-line and squall-line geometry when supplied.
- Original chart annotations, including outflow/tropical/ridge labels when supplied.

Pressure-ridge shapes are visible in NOAA's isobars. There is no locally computed
ridge axis; a label is shown only where NOAA supplies it. AWC renders codes 920
and 940 as squall lines; original codes and annotations remain inspectable. Source
numeric labels have their own positions. We do not guess which center or contour
a label belongs to, assign an unsupported value to an isobar, or turn a source
annotation into a computed line. `$` in source text becomes a line break, with
trailing empty lines trimmed; the original text remains in source properties.
Text annotations containing only whitespace or line breaks have no visible
feature. They remain in the complete retained source document and do not reject
the chart. Their point geometry must still validate. Missing/non-string text,
unknown weather symbols and malformed geometry remain replacement failures.
The October 13 captured analysis and the annotation-variation tests cover this
distinction alongside successive HTTP publication and restart recovery.

The initial coded-bulletin adapter was replaced because it omitted isobars and
collapsed several boundaries into TROF. WPC's transparent KML was also considered,
but the sampled KML had bounds/relative leads without absolute valid dates. The
AWC GeoJSON supplies both full vector records and explicit chart identity. The
[WPC chart](https://www.wpc.ncep.noaa.gov/html/sfc2.shtml) remains a visual reference;
broader archived-source and operational comparison remains outstanding.

## Identity, time and rendering

`source.ts` preserves every feature's source properties and the original catalog
and GeoJSON documents, URLs and raw-file SHA-256 hashes. Reference cycles belong
to individual charts: publication can legitimately mix cycles. They are not
labelled as issue times. The catalog's native stops are authoritative, up to 168
hours; missing leads are not invented. A same-cycle correction has a new byte
hash and replaces the displayed geometry.

**Now** uses the latest analysis at or before the clock for at most six hours
after validity. That currently recent analysis also stays visible at other
products' stops before the first published prog, retaining its analysis label and
original valid time. Without a forecast catalog there is no assumed interval.
Pinned forecast times use the last chart at or before selection until the next
native chart, including stops contributed by other products. The next chart's
time appears beside the displayed chart's original valid time; selecting an
intermediate stop never retimestamps the geometry. The final chart is selectable
only at its own valid time. There is no interpolation between forecast times
or extension past the published horizon. The displayed chart's
valid time remains explicit at intermediate timeline stops. Only enabled Progs
forecasts contribute stops; toggling Progs preserves a retained absolute selection.
The shared [timeline](../README.md#display-and-selection) scrolls horizontally with
hourly spacing and date headers across the full forecast horizon. Prev/Next reveal
the selected native stop; the heading and accessible slider value retain its full
valid time. Product markers remain below the native slider handle.

AWC's [surface renderer](https://aviationweather.gov/assets/map-BY_ek-uh.js), inspected
September 24, 2026, smooths the source control points with a cardinal spline:
tension 0.5, 16 subdivisions per segment, and duplicated endpoint controls.
`curves.ts` applies that same spatial treatment to isobars, fronts and trough/boundary
lines on the server. Closed contours retain their closing source point and use
AWC's duplicated endpoint controls, rather than a separate cyclic spline.
Every original control point remains on the curve; added
coordinates round to five decimal degrees (under a meter of rounding error).
This avoids the angular segments produced by connecting sparse controls directly.
Valid controls at either pole can make a cardinal segment overshoot ±90°.
If any generated vertex does so, only that segment uses straight subdivisions
between its original controls in unwrapped longitude/latitude space. All sixteen
subdivisions, exact controls and unaffected spline segments remain intact; raw
coordinates outside the geographic bounds still reject the source. The complete
October 13 F072 fixture exercises the real polar isobar, with generated regressions
covering both poles, repeated controls and date-line edges.
The full 16 subdivisions are retained for isobars as well as fronts; there is no
additional contour simplification, and MapLibre's GeoJSON simplification is disabled
for the prepared chart source. Prepared families and offline files have an
8 MiB ceiling; no smoothing runs in the browser or HTTP
request path. Native MapLibre pattern spacing and fonts are not a pixel-identical
copy of AWC's Leaflet markers.

Longitude wrapping and seam intersections share the [weather geometry conventions](../geometry.md)
with advisory preparation. The generated regression suite checks representable
neighbors of ±180°, curve reversal, equivalent world copies and exact control
preservation, alongside the independent AWC reference and captured NOAA charts.

AWC coordinates can be unwrapped degrees west (−290° means 70° E). The server
unwraps each line before smoothing, honors boundary `fpipdr` by reversing the finished
curve when required, then normalizes/splits date-line crossings at ±180° for both
contours and fronts. A global line can cross the date line more than twenty times;
its segments are partitioned into features with at most twenty line parts each,
preserving every position, source property and source-record identity with a part
suffix. Long smoothed lines also split at 5,000 positions with a shared endpoint
at each join. Source lines allow up to 5,000 control points; the sixteen-fold
expansion must not be mistaken for that delivery limit. A captured October 4
forecast contains a 400-control isobar (6,385 smoothed positions before date-line
splits), which previously rejected the entire forecast family. Partitioning
retains the full spline, direction and existing client geometry bounds. The
processing revision stays `wpc-cardinal-v2`: accepted curve coordinates and the
client format are unchanged; formerly rejected long curves now fit bounded parts.
The bounded polar fallback also changes only formerly rejected curves, so it
keeps that same processing revision.
Some NOAA boundary records contain a single coordinate, including a trough in the
October 4 F168 chart. Preserve such records as a zero-length `LineString` with two
identical coordinates, retaining their source properties and original raw document.
This supplies no drawable line extent or direction; never connect it to another
record, invent a second location, or discard the record. Empty lines, invalid
coordinates, unsupported geometry and unknown front codes still reject replacement.
Source-feature errors identify the chart filename and source feature ordinal.

NOAA also publishes type-15 points with the literal code `unk`, including the
October 3, 2026 F120 chart. Preserve these at the supplied coordinates as a neutral
`?` label. Inspection identifies an **Unclassified NOAA symbol** and exposes its
original properties; no pressure-center or tropical-system meaning is inferred.
This uses the existing label format and processing revision. Other unsupported
point codes still reject replacement, with the chart filename and record ordinal
in the error. Never silently omit a symbol to make a chart publish.

Native MapLibre line patterns preserve
symbol sides and alternate stationary-front colors. Forming fronts have dashed
strokes; weakening fronts also have wider symbol spacing. Isobars are thin gray
lines beneath fronts and source-positioned labels. H/L and tropical symbols are
separate from pressure labels. A frame change hides the old resources until new
GeoJSON is accepted. A freshness check or change to another chart leaves the
selected chart source intact. Renderer failure is visible and retryable; style recovery
remounts against the retained controller. **Inspect weather** includes visible
surface features and their original properties.

## Acquisition and recovery

`/info-server/api/weather/progs/{analysis,forecast}.json` serves only prepared
`SurfaceCatalog` version 3 documents. Each contains freshness and immutable references
to `/info-server/api/weather/progs/{analysis,forecast}/<sha256>.json` chart artifacts;
`SurfaceSnapshot` version 2 remains the assembled client representation.
Independent background family updates share one cached catalog acquisition, then prepare every listed chart in their
family before atomic publication. Forecast acquisition is sequential through the
server's [shared AWC queue](../../../../tools/info-server/weather.md#upstream-requests).
Successful updates check sources every five minutes; unchanged chart URL/hash and
reference/valid times reuse the already normalized geometry. Changed bytes are
parsed, smoothed, validated and serialized in bounded Node worker jobs, including
corrections within the same cycle. Unchanged checks only rewrite the small catalog.
Restart restores prepared references and waits out any remaining source-check interval. Failures retry
after 30 seconds subject to source backoff. HTTP reads never acquire sources or
perform conversion, regardless of the viewer's selected time.

Progs source acquisitions explicitly request HTTP cache revalidation with
`Cache-Control: no-cache` for the mutable catalog, chart GeoJSON and companion
coverage PNGs. Dated chart/image URLs can still receive same-cycle corrections.
The shared local cache, request coalescing, cadence, queue and backoff remain in
force; this adds no cache-busting URLs or extra retry loop. The header expresses
a [revalidation preference](https://www.rfc-editor.org/rfc/rfc9111.html#section-5.2.1.4),
not proof of newer content. An October 9 live comparison returned the same cached
catalog with and without the directive, so it does not establish that upstream
regressions are eliminated. Older catalog checks still reject before artifact
acquisition, retain the last validated publication and its original check time,
and report the source error. Same-cycle corrections remain eligible. Server
regressions cover both a cache honoring revalidation and an older response still
arriving despite it, including restart and independent family recovery.

Transport success alone does not admit a source observation. Catalog validation
and rollback checks share one acquisition boundary in `progs-source.ts`.
Catalog observations are reused for at most 30 seconds, matching the failure
retry interval; healthy families still update every five minutes. A family's
failed advertised member or regressed source cycle rejects only that family's replacement.
Other families can use the same observation, and the affected family reacquires
the catalog at its next retry without discarding useful shared bytes.
Malformed catalog envelopes and decoder-rejected chart/image inputs are quarantined by
their acquisition timestamp and body hash: the positive source entry is removed,
and consumers share a 30-second retry deadline. Repeated rejection of that exact
observation cannot extend the deadline, and a late rejection cannot discard a
newer cached replacement. Chart parsing explicitly classifies malformed/unsupported
source records with `SurfaceSourceError`. Workers identify all such inputs in a
batch so one recovery attempt can reacquire them together. Curve conversion,
canonical-output validation, serialization failures and worker crashes do not
establish that particular source bytes are invalid, so they retain the cached
inputs and report a processing error with the chart filename when available.
Quarantine affects disposable
source entries, never the published artifacts or their original source times.
Retries therefore reacquire rejected chart/image bytes instead of reusing them
through their 150-second positive-cache window. Persistent older/invalid upstream responses
remain errors; cache revalidation does not guarantee upstream correctness.

Upstream catalogs are bounded to 16 KiB, published catalogs to 64 KiB, source charts
to 512 KiB each, and the sum of prepared chart files in a family to 8 MiB. Runtime
validation also limits 32 frames, 2,500 features per frame, 5,000 positions per prepared line, 400,000 total positions, and 3 MiB of original chart text.
A catalog may temporarily omit analysis while listing valid forecasts, as in the
[October 21 capture](../../../../test/fixtures/wpc-missing-analysis-2026-10-21/provenance.json).
Forecast publication continues from those explicitly listed files. Analysis and
its companion coverage retain their preceding publication and source time with
`AWC catalog has no surface analysis`; they do not quarantine the shared catalog
or prevent forecast updates. Coverage schema 1 requires the analysis stop, so it
remains unavailable for replacement until that stop returns. This does not infer
a current analysis from forecast charts.

Unknown feature codes, invalid coordinates, missing metadata/isobars, mismatched
catalog/filename/metadata times, duplicate valid times and partial acquisitions
reject the replacement. HTTP checks declared response lengths. As with other
source products, a syntactically complete file missing whole records cannot be
detected without an authoritative upstream record count.

A rollback in a family's first valid time or an overlapping chart's reference
cycle is rejected immediately after catalog parsing, before acquiring or preparing
chart files. A shorter last valid time or an omitted intermediate stop is a coverage
change, not evidence of a rollback. [AWC's product schedule](https://aviationweather.gov/gfa/help/?page=tutorial)
publishes analysis, short-range and day 3–7 products at different frequencies.
Our acceptance policy therefore compares shared source cycles, not the length of
the advertised horizon. Every advertised artifact must still validate; omitted
stops are not carried forward or given new check times. Returning stops use the
same checks. The November 11, 2026 captured catalogs and subset/restart tests in
`test/weather-progs-horizon.test.ts` exercise this distinction.
Published bytes and source-check times remain intact on rejection. Equal-cycle
corrected files are accepted. One failed family does not block the other. Current/building files and ten minutes of
preceding catalog references are protected from grid eviction inside the existing
cache budget. Files remain eligible for retention up to 24 hours.
`healthz.progs` exposes readiness, valid times, source checks, next attempts and errors
per family. Chart and coverage updates log repeated identical failures once, then
log reason changes and recovery; the active error stays visible between attempts.
Former monolithic and earlier smoothing revisions are replaced during migration;
straight isobars and front-only smoothing cannot qualify as the current output.
The current publication marker is `wpc-surface-v3-wpc-cardinal-v2`; chart artifacts carry the
`wpc-cardinal-v2` processing revision. Family identity includes prepared chart
hashes, and the renderer uses the selected chart hash. Updating another forecast
chart or a source-check timestamp therefore does not rebuild the current map.
Original chart hashes and source documents remain unchanged.

The browser validates before using or saving a snapshot. It polls only while
Progs/weather are enabled, mounted, online and visible; detaching cancels demand.
Successful reads poll every five minutes. A failed family retries after 30 seconds,
so opening during initial server preparation does not leave forecasts missing for
a whole polling interval; another family's success remains usable.
The optional core chart cache holds at most 64 files / 32 MiB, 8 MiB per file,
with a 48-hour unused lifetime, in its own AWC retention category. Both complete
validated chart families fit. Grid inputs, altitude changes and radar cannot
evict these charts; browser quota can still prevent an optional save. Progs
coverage has its own 32-file / 8 MiB category, sized for its complete validated
catalog. The [grid budget table](../grids/README.md#time-recovery-and-budgets)
owns the combined storage ceilings.
Complete isobar curves exceed the former localStorage payload limit (a captured
seven-day family is about 6 MB). LocalStorage holds only the endpoint and a small
catalog referencing successfully saved chart files. Validated current geometry
is reused in memory; unchanged polls transfer only freshness catalogs while the
chart files remain saved. Each poll rechecks retention rather than keeping a
permanent in-memory saved flag. Evicted files are repaired through core's loader;
a failed optional repair leaves authenticated live geometry usable. Failed saves
remain eligible for retry. Optional catalog-storage errors cannot reject live charts.
Original source documents remain in those files. Cache reads authenticate bytes
and validate the complete identity; a save failure preserves the preceding pointer.
Browser eviction or private-session storage loss can leave a pointer without its
file; restoration treats that as unavailable, never as a verified offline chart.
Existing inline and whole-family file snapshots remain readable offline until a successful refresh
replaces them. File restoration is asynchronous and cancelled on detach; it cannot
overwrite live data, and a failed concurrent refresh retains restored charts.
Validated network charts display before optional file publication finishes.
Offline restoration is cached/unverified. Failed responses do not replace saved
data; optional storage failure leaves network data usable. Checks older than ten
minutes, clock rollback, failed checks and restored-only records are unverified.
Reference cycles older than six hours for analysis or 36 hours for any forecast
chart also mark a source unverified. Regional downloads do not establish surface
weather completeness.

## Development and validation

Plain `npm run dev` proxies weather to the deployed server. For backend changes,
use the [local info-server setup](../../../../docs/development/local-development.md#data-and-proxies).

`test/weather-progs.test.ts` checks every chart in a captured AWC catalog, including
mixed cycles and seven-day pressure fields, metadata identity, source labels,
front direction and contour/front date-line splits (including a crossing at a full
5,000-position part), long curves through worker publication, aggregate position
limits, closed contours, captured AWC
spline output, single-coordinate source boundaries, prepared-cache migration, complete-horizon file restoration,
malformed replacements, interval frame selection,
independent acquisition failures, read-only HTTP, restart, rollback/corrections,
cache retention and optional browser storage. [Fixture provenance](../../../../test/fixtures/wpc/README.md)
records original source bytes and hashes.

`test/e2e/weather-progs.spec.ts` exercises actual MapLibre features and pixels,
forecast/style recovery, isobar visibility and saved preferences, other-product
stops, startup retry, thumb/tick overlap,
offline reopening, stowing and touch layouts at 393×852,
320×568 and 852×393 CSS pixels. These are browser-emulation checks, not physical
iPhone or operational-weather qualification. Rerun checks after source changes.

`test/weather-progs-coverage.test.ts` checks the [captured NDFD PNG](../../../../test/fixtures/ndfd/README.md),
bounded image/catalog validation, native-time gaps, independent publication,
corrections, failed replacements, HTTP reads, server restart, browser file
authentication, optional saves and offline restoration. Browser checks cover
distinct analysis/forecast coverage pixels, layer order, gaps, retries, style
recovery, wrapped worlds, legend/preferences and a full offline app reload with
the origin disconnected.

Explicitly disabling Progs (or master weather) cancels its acquisition and
restoration, removes pressure-chart map sources/layers/symbol images, and releases
decoded chart families and retained coverage bytes. Disabling coverage alone
releases its byte cache and decoded image. Saved catalogs/files remain available
for offline re-enable; inactive pressure-chart valid times remain lightweight
selection metadata. Hiding the page or selecting a forecast gap does not evict
the enabled pressure-chart family.
