# Winds and temperatures aloft

[AWC Weather](../README.md) / [Forecast grids](README.md)

The **Winds** content tab offers independent **Show winds** and **Show temperature**
on/off switches using core's shared switch indicator. **Show winds** controls wind
barbs, which coexist with cloud/icing shading and advisory outlines.
**Show temperature** enables temperature shading in place of the single shaded
field, while retaining barbs and advisories. Turning it off clears temperature
shading; it does not restore an earlier cloud/icing field. Choosing another shaded
field turns this switch off without changing **Show winds**.
Switching toolbox tabs never changes those visibility choices. The
[plugin guide](../README.md#display-and-selection) describes the shared toolbox and timeline.

Winds share the toolbox and timeline so pilots can compose them with cloud/icing
and advisories. One wind stream supplies barbs and temperature. Icing retains its
own altitude because its native coordinate differs. MSL uses forecast heights;
standard-atmosphere pressure height must not be relabeled as MSL. This is CONUS
HRRR model guidance, not sparse FB station forecasts. Extended runs, full profiles,
and Alaska/global coverage remain future work. [Surface analysis and Progs](../progs/README.md)
are a separate implemented overlay on the same timeline.

## Source and levels

NOAA HRRR CONUS `wrfprsfNN.grib2` provides hourly frames F000–F018, from an hourly
model run on its native 3 km grid. Discovery checks all offered fields/levels in
each index before accepting a run. The source pressure levels are 1000–100 hPa,
in 25 hPa steps. Route sampling also uses the same files' instantaneous UGRD/VGRD
at 10 m above ground, with one surface anchor per forecast hour. The **Wind altitude** slider selects 500–17,500 ft MSL in 500-ft
steps, then FL180–FL530 in 1,000-ft pressure-altitude steps. Its readout, tick labels
and accessible values distinguish MSL from flight levels. The default is
**5,000 ft MSL**; barbs initially remain off. Wind altitude stays independent of
icing altitude. The `awcWindAltitude` preference replaces `awcWindPressure`;
an older saved pressure migrates to the nearest offered altitude using its
standard-atmosphere height. This migration changes the sampled surface below
18,000 ft to MSL, rather than retaining the old pressure slice under a new label.

The PWA derives selected slices from those pressure-level sources:

- Below 18,000 ft, each cell's forecast HGT values locate its bracketing levels.
  Linearly interpolate earth-relative U/V and temperature in forecast height.
- From FL180, convert the selected flight level to standard-atmosphere pressure,
  then linearly interpolate HGT, U/V and temperature in log pressure. The resulting
  forecast MSL height varies over the map and appears in point inspection.
- Compute wind speed and direction **after** interpolating components; never
  interpolate direction angles. Exact source heights retain their own samples.
  Missing components remain unavailable independently of temperature. Missing,
  inverted or unbracketed heights do not extrapolate or skip over a missing bracket.

For MSL, the upper-level weight is `(selectedHeight − lowerHeight) / (upperHeight − lowerHeight)`.
For flight levels it is `ln(lowerPressure / selectedPressure) / ln(lowerPressure / upperPressure)`;
lower altitude has higher pressure. Only weights within the bracket are used.
Apply the weight to each U/V/temperature band; MSL output height is the selected
height, while flight-level output height uses the same log-pressure weight.
An exact-height sample is accepted before comparing the other height: a missing
neighbor must not discard it when another cell has expanded the search.

Here MSL uses the model's **geopotential height** convention, also used by the
existing cloud/freezing fields, rather than GPS ellipsoid height or AGL. Standard
atmosphere is used only for flight levels and for choosing the initial MSL search
level. It uses 1013.25 hPa at zero height, a lapse-rate layer through 11 km and an
isothermal layer through 20 km, covering the entire selector. See NASA's
[standard-atmosphere equations and layers](https://ntrs.nasa.gov/api/citations/20050207438/downloads/20050207438.pdf),
UCAR's [linear vertical interpolation](https://www.ncl.ucar.edu/Document/Functions/Built-in/wrf_interp_1d.shtml)
and [height-MSL/log-pressure coordinates](https://www.ncl.ucar.edu/Document/Functions/WRF_arw/wrf_user_vert_interp.shtml).
These references support the numerical choices; they are not device validation.

`wind-levels.ts` owns selection and migration; `wind-interpolation.ts` owns numeric
sampling. Source catalogs remain pressure-coordinate metadata. Selected descriptors
carry their separate MSL/flight-level identity and eligible source levels. A full
vertical profile, Alaska/global coverage and extended 48-hour runs are not implemented.
The [source inventory](https://www.nco.ncep.noaa.gov/pmb/products/hrrr/hrrr.t00z.wrfprsf02.grib2.shtml)
and [HRRR description](https://emc.ncep.noaa.gov/emc/pages/numerical_forecast_systems/hrrr.php)
describe these source products.

Each converted pressure-level bundle contains, in order:

| Field | Source | Converted meaning |
| --- | --- | --- |
| `windHeight` | HGT, category 3 / parameter 5 / surface 100 | Geopotential height, rounded to 10 ft MSL |
| `windEast` | UGRD, category 2 / parameter 2 / surface 100 | True eastward component, rounded to 0.1 kt |
| `windNorth` | VGRD, category 2 / parameter 3 / surface 100 | True northward component, rounded to 0.1 kt |
| `temperature` | TMP, category 0 / parameter 0 / surface 100 | Temperature, rounded to 0.1°C |

Surface frames carry `heightAglM: 10` instead of `pressureHpa`. Their two wind
records use surface 103 with an explicitly validated 10 m height; run, lead,
geometry and vector rotation follow the same checks as pressure winds. The
prepared `agl10` artifact reuses the four-band format: MSL height is same-run
model terrain plus 10 m, rounded to 10 ft; U/V retain 0.1 kt quantization;
temperature is missing because no temperature at that height was acquired.
Catalogs require all 19 surface hours when any are present. Retained pressure-only
catalogs remain usable, with their original near-ground coverage limits.

GRIB validation checks the pressure value in Pa, in addition to run, lead,
parameter, surface, geometry and supported packing. Height is converted first.
The shared same-run HRRR F000 terrain artifact masks samples at/below terrain;
missing height/terrain remains unavailable. Each source bitmap remains respected.
Pressure-level values extrapolated below terrain cannot produce barbs or shading.
Native MSL slices also explicitly mask selected heights at/below model terrain.
Archived sources retain their published masks: without terrain or an above-ground
bracket, they cannot invent a near-surface sample. Outside coverage remains distinct
from missing terrain. Interpolation follows source quantization and retains its
Float32 result; the display does not imply precision beyond the source bands.

For grid-relative U/V, rotate at the actual nearest **native source cell** before
rounding the east/north components. WMO component flag 5 distinguishes earth-relative
and grid-relative vectors; mismatched component orientation is rejected. In spherical
Lambert coordinates the convergence angle is `n × (longitude − central meridian)`:
`east = u cos(angle) + v sin(angle)`, `north = −u sin(angle) + v cos(angle)`.
Derived wind direction is meteorological **from**, degrees true, with speed in knots.
References: [grid template 3.30](https://www.nco.ncep.noaa.gov/pmb/docs/grib2/grib2_doc/grib2_temp3-30.shtml),
[component flags](https://www.nco.ncep.noaa.gov/pmb/docs/grib2/grib2_doc/grib2_table3-3.shtml).

## Display density and rendering

Wind and temperature values share the point-weather card with enabled cloud or
icing values. A matching provider, HRRR run and valid time share their metadata;
different runs, times or the IFI model retain separate labeled subsections.
The wind altitude and each product's freshness remain explicit.

Point inspection displays magnetic direction first, then true with a slash:
`297°M / 310°T · 3.9 kt`. It reuses AHRS/ruler's shared WMM2025 evaluator and
the browsing cycle's validated, offline-capable magnetic-model loader. Variation
uses the inspected location and forecast valid time, with zero ellipsoid height
as in the ruler; forecast geopotential MSL height is not ellipsoid altitude.
Evaluation is memoized by model, location and forecast time. Loading is limited
to an open wind inspection and retries on reopening/reconnection. Missing/expired
models, weak horizontal fields and geographic poles show the missing-value symbol
(`U+2014`) for magnetic direction, keep true available, and show that variation is unavailable.
Calm has no direction.
Map barbs retain their true geographic orientation.

`wind.ts` selects a nested Web Mercator lattice anchored to the world. Normal
spacing is 80–160 CSS pixels, independent of screen pixel density; the lattice
stops subdividing at the converted forecast's resolution. Pan preserves geographic
anchors, and zoom subdivisions retain the previous coarser anchors. Only the
viewport plus a 64-pixel margin is considered. Candidate iteration and final
symbol count are bounded by viewport area. A screen-space spatial hash enforces
64-pixel minimum anchor separation under rotation/pitch, and a model cell cannot
produce duplicate symbols. At very high zoom there may be fewer symbols because
the forecast does not supply finer spatial detail.
Viewport clipping and screen projection use the visible world copy, while numeric
sampling keeps canonical model longitudes, including views across the wrap boundary.

The converted grid uses the existing 4096-metre **projected** spacing, whose ground
spacing varies by latitude; it is not a claim of extra resolution beyond HRRR.
Numeric point inspection retains the full converted field regardless of symbol
density. Rendering never changes time availability or thins the forecast sequence.

`wind-map.ts` batches the selected points into one MapLibre GeoJSON/symbol layer.
Small reusable images draw a 26-pixel shaft with 1.5-pixel dark strokes and a
restrained white halo. Conventional half/full barbs and flags represent 5/10/50 kt,
rounded to the nearest 5 kt; a circle represents less than 2.5 kt. Numeric details
retain the component precision. Feathers lean toward the shaft's source end on
the Northern Hemisphere side, and 50-kt pennants use a right triangle, following
the [NWS wind-barb examples](https://www.weather.gov/hfo/windbarbinfo).
Icons rotate with the map from their true
meteorological direction. No per-point DOM, continuously animated canvas, or full
CONUS symbol collection is created.

MapLibre transforms existing symbols during camera movement. Placement updates
at lattice zoom thresholds, move completion and resize. Camera invalidation and
sampling share the same native-resolution ceiling, so zooming beyond it does not
trigger intermediate subdivisions. Each sampling pass reuses its two wind-band
readers; weather status and opacity updates do not rebuild the wind source.
Camera updates reuse numeric data and never acquire or decode forecasts.
Wind resources, images and subscriptions are
removed on disable/unmount and recreated through the normal map lifecycle.

## Time, preparation and cache

The [grid controller contract](README.md#time-recovery-and-budgets) governs selected
loads, catalog replacement, saving, retries, cancellation and freshness. Winds have
an independent controller so a failed or slow wind request does not block scalar
weather. Barbs and temperature share its selected bundle and saved-file counts.
Barbs alone warm neighbors; temperature extends the same stream to the remaining
selected-altitude horizon without resetting completion. Turning temperature off
cancels distant work while enabled barbs retain neighbors. Both off stops wind demand.

Wind times contribute timeline stops only while barbs or temperature are enabled.
A changed time/run/altitude immediately hides obsolete symbols and temperature.
Only matching validated data can return after MapLibre accepts the update; source
errors invalidate pending commits. Failed renderers use **Retry forecasts**.
Camera changes reuse the same numeric forecast, acquiring no source data.

The server prepares the original 37 pressure levels once for all viewers. The
PWA downloads required brackets plus same-run terrain using core's `pressure-levels`
and `model-terrain` caches, interpolates in its worker, and saves the result through
core's `converted-grids` cache. Revisiting a retained selected slice needs no new
interpolation; nearby altitudes can reuse native inputs. The PWA does not download
the complete vertical matrix during startup.

Finished wind slices have a separate 19-file / 304 MiB category budget, sufficient
for the whole hourly horizon at the per-file maximum. One endpoint/source
generation/altitude is protected during its reads and saves: its hours cannot
evict one another. Older wind selections make room for a replacement altitude/run.
Pressure inputs and terrain remain in the disposable pool and cannot evict
finished slices or other weather categories. If browser quota is still insufficient,
live data remains usable while offline saving reports incomplete; it does not
delete another hour in the same selection to retry indefinitely.

Flight levels require the two bracketing pressures, or one exact match. MSL starts
near standard-atmosphere pressure, expanding only where unresolved cells' actual
forecast heights require more levels. Only two expanding boundary levels remain
decoded. Completed brackets stay fixed as the search expands elsewhere. There is
no vertical cube or plugin-owned persistent cache/transfer scheduler.

Derived identity includes selected altitude/datum, `wind-vertical-v2`, all eligible
source identities, run, validity and geometry. At most 32 complete wind keys are
memoized per immutable catalog. Flight-level log weights are computed once per
bracket; MSL weights are cell-specific. Neither path computes logarithms per cell.
Archived-feed overrides retain their checksum-validated pressure inputs and masks.

One admitted wind job owns its worker throughout interpolation and disposes it on
completion, cancellation or failure. Each numeric operation borrows core's shared
CPU slot. Individual native inputs use the two shared acquisition slots and the
shared decoder worker, independently of the map interpolation slot. Map and route
consumers share the same borrowed packed bands or terrain array; consumers must
not mutate or transfer those shared buffers. The map copies inputs into its own
interpolation worker. Network/storage waits leave CPU admission available.
At the current output size, two boundary levels, an output and a temporary incoming
level can overlap at about 101.6 MiB, plus terrain, compact/compressed input and
worker scratch. Completed slices retain compact bands when exactly representable,
otherwise Float32. This is an allocation bound, not a measured device peak.
The shared AWC file/neighborhood limits in the grid guide include all wind inputs,
outputs and terrain; retained files remain subject to eviction.

## Verification

[Wind reference data](../../../../test/fixtures/awc-grib/wind-reference.json)
records four captured 850 hPa fields with independent GDAL Float32 hashes and
rotation references. `test/weather-winds.test.ts` covers source metadata, MSL and
log-pressure interpolation, exact-height/missing-bracket handling, terrain masks,
identity, migration, direction and bounded barb placement. These representative
records do not qualify every operational cycle or device.

`test/route-winds.test.ts` checks height and time interpolation before position
blending, terrain masks, missing records, bounds and acquisition limits.
`test/route-wind-client.test.ts` covers shared cold loads, warm reads during map
interpolation, source and geometry changes, failure, cancellation and freshness.
`test/weather-catalog-storage.test.ts` exercises failed saves and file eviction
before a warm retry. `test/e2e/weather-route-winds.spec.ts` checks regional
requests as ETAs change, pressure and surface samples, reuse and offline reopening.

Browser cases in `test/e2e/weather-winds.spec.ts` and `weather-native.spec.ts` cover
combined displays, pressure-input reuse, selected-altitude offline reopening,
shared progress and camera movement without forecast acquisition. The existence
of these cases is not a passing result. Physical-device memory, readability over
VFR/IFR charts, touch/keyboard behavior and WebGL recovery remain release checks.

## Route sampling

The public `routeWindContext` snapshot supplies a future departure or Now, a
weather history flag and a source/retry revision. Past map selections leave
flight planning on Now. `selectDepartureTime` lets NavLog's ETD control set any future UTC instant
on that shared selection; `null` selects Now. It rejects past or invalid timestamps.
Scheduled departures survive catalog/overlay changes and expire into Now. `sampleRouteWinds`
accepts at most 8,192 position/MSL-altitude/time points
and returns matching earth-relative U/V vectors or explicit missing samples,
plus run/check freshness. All route altitudes, including 18,000 ft, remain MSL;
the map's flight-level selector is not involved. Cancellation combines caller
and provider lifetime. Routes owns [flight integration](../../routes/winds.md).

`route-wind-client.ts` reuses native pressure/model-terrain files and core transfer,
cache and CPU admission. `GridClient` owns one live catalog record per product,
including in-flight checks, five-minute freshness and thirty-second failure
backoff. Routes has no separate catalog cache or weather downloader. Explicit
AWC Retry and the route bridge's `retryRouteWinds` invalidate the shared freshness
window, including failed-check backoff. Cancelling one consumer
preserves a check needed by another; the last cancellation aborts acquisition.
With AWC unloaded, the optional bridge revokes queries and Routes shows no wind
data. With only the toolbox or overlays off, route demand uses the same files.

Map slices, regional block grouping and route sampling share one index of
forecast hours, pressure levels and surface anchors per immutable catalog.
The route client retains bilinear weights and deduplicates neighboring cells
within each tile. Stations outside the grid or forecast horizon return missing
samples without requesting terrain or wind. Each altitude or ETA iteration
requests only the tiles needed at each hour and pressure group, including any
extra hours needed to bridge missing records. The client keeps up to 4 MiB /
128 compact arrays keyed by source and tile. Core coalesces cold extraction
for identical geometry. Cancelling one consumer preserves work needed by another.
Native inputs use AWC's shared acquisition, decoding and persistence. Saved map
planes remain reusable. Catalogs advertising regional blocks supply adjacent
levels together, retaining their requested columns in this same LRU; the
[regional delivery contract](README.md#regional-wind-delivery) owns grouping,
format, cache limits and the distinction between the two delivery views.
Neither cold nor warm route queries wait for a complete map interpolation.
Aborted or superseded geometry cannot populate its replacement.

Publishing the offline catalog requires a usable sample and storage receipts
for every input used. Under the catalog lock, each publication attempt checks
that the files still exist, including terrain, pressure planes and regional
blocks. A failed save or missing file preserves the previous pointer and leaves
live samples available. A fresh online catalog check lets the next query retry
unsaved inputs. Once publication succeeds, solver iterations reuse that result
without repeating the inventory check or serialization. Cancellation prevents
late publication. Freshness follows the toolbox's offline and clock-rollback rules.

A failed input read rejects the calculation so Routes can offer **Retry winds**.
It is not interpreted as a missing pressure level or outside geographic coverage;
only validated missing values drive the vertical search and null samples.

Inflation and validation run in the shared worker; route extraction reads only the
requested cells from compact regional or full-plane bands and retains those columns. No full-CONUS
altitude slice is generated per route altitude. The map's decoded neighborhood and
selected altitude are not changed. Archive feeds use their existing validated grid loader.

`route-wind-sampling.ts` owns spatial weights and altitude/time interpolation.
Each source cell resolves altitude and time before horizontal interpolation, so
sloping pressure surfaces are sampled at the requested MSL altitude. The height
search shares `windSeed()` with map preparation, seeding near ISA pressure but
bracketing on actual HGT. It loads only needed levels and skips unavailable records
to find valid enclosing HGT/U/V. Inverted heights are rejected; exact valid levels
remain usable. Native model terrain masks at/below-ground cells, and missing
terrain leaves that cell unavailable.

When pressure levels cannot bracket a low-altitude query, route sampling lazily
loads that hour's 10 m anchor and interpolates U/V between it and the lowest valid
upper pressure level. Within the anchor's shallow 10 m layer it holds the surface
vector constant. The model-terrain mask alone determines the lower limit.
Reconstructing terrain from the rounded 10 m height can exclude valid cells
just above ground. This bounded
near-surface estimate does not extend upward without an upper bracket. Cruise
queries that already have a pressure bracket never load the surface artifact.
The source columns share the existing admission, file cache and compact LRU;
there is no additional route fetcher or weather store. The map altitude-slice
interpolator continues to use pressure levels.

Height-interpolated U/V interpolate linearly between the surrounding available
forecast hours, including catalog gaps and missing HGT/U/V at an existing hour.
Missing interior records trigger a search for the nearest valid enclosing
times. A missing sample at the first or last forecast time has no enclosing
pair and returns immediately. Unbracketed heights, terrain masks and inverted
height columns stop that search. The initial pass groups stations by bracketing
hour. Missing lower endpoints are then grouped by hour and searched backward.
Only stations with a valid lower endpoint search forward for a missing upper
endpoint. This lets stations in the same cell reuse a height search throughout
an outage while preserving their individual ETAs. A departure climb does not load its
low levels at every later cruise hour. The two surrounding hours load concurrently,
and failure cancels the other input. An exact hour starts one search. A batch keeps
at most 4 MiB of source columns for interpolation and revisited hours. It shares
regional arrays with the route cache and never retains a full vertical cube.
The height search suspends only to load an absent level. Within an hour's
batch, each tile and cell remembers its last vector or missing state at the
exact requested altitude. Each station still interpolates at its own ETA.
Each time bracket stores just its two endpoints as the search proceeds.
Successive solves reuse spatial weights when the grid, delivery layout and
ordered coordinates match. Forecast identity and freshness checks still
apply to the underlying columns.
Cell-center bilinear weights then
blend these complete vectors, renormalizing over usable neighbors when some cells
are masked or unbracketed. All missing neighbors return an explicit missing sample.
There is no height/time extrapolation or angular interpolation of wind directions.
The batch includes the first and last valid UTC times even when all requested
stations miss the forecast. [Route integration](../../routes/winds.md#one-wind-adjusted-flight-solution)
uses these endpoints to split a cell at the forecast boundary. The separate
freshness deadline describes the age of the source.
Old forecasts and uncovered points remain visibly distinct from calm
wind. Browser checks older than ten minutes remain unverified under AWC's
existing freshness thresholds; sharing a record does not renew its timestamp.

Before regional delivery, a read-only production check on 2026-12-14 received the
catalog in 0.62 s and one full-domain 700 hPa file (3.03 MB) in 1.90 s, with first
bytes after 0.27 s and 0.66 s. These individual requests did not establish route
latency; they exposed the cost of transferring whole planes for a narrow route.

A local comparison on 2026-12-14 used authenticated production prepared files from
the 2026-12-15 01Z run, F01, at 800/775/750/725 hPa. Preparing 128-cell blocks with
`prepareWindBlocks` took 1.65 s. The two blocks intersected by a straight
Oakland–Mammoth corridor totalled 237,905 bytes, versus 12,699,271 bytes for the four
planes (98.1% fewer bytes). All 524,288 regional field values compared exactly with
the original decoded planes. In that Node run, regional inflation/validation took
13.7 ms versus 229 ms for the planes. The complete regional archive was 12,030,736
bytes, in addition to the retained planes; the combined measurement process peaked
at 256 MiB RSS. This is one pressure group and corridor, not a full flight,
end-to-end browser latency, full-generation preparation or deployment capacity
qualification. Map requests continue using their existing planes. Compact column
reuse makes later altitude/ETA iterations independent of transfers while their
inputs remain cached.
