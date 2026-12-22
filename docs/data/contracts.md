# Client data contracts

[Documentation](../README.md) / Data

Top-level catalogs have `schemaVersion`; persisted route drafts use `version` as
documented below. Source-derived navigation and airway documents carry cycle metadata and are validated
against the catalog revision. Coordinates use WGS 84 GeoJSON order: longitude,
latitude.

Airway and preferred-route documents use `ZLayerAirways` and
`ZLayerPreferredRoutes` as their `type`. The reference loader normalizes the two
former product identifiers before validation so already published or cached chart
packs remain usable. All cycle, count, and record checks still apply.

The optional `CatalogResponse.routeHistory` resource comes from the navigation
manifest's `route-history` product. It includes gzip and decoded byte lengths, pair
and route counts, source provenance and observation dates. Its document is
`ZLayerRouteHistory`, version 1, with `countBasis: source-filed-route-use-count`.
The loader validates the chart cycle, source digest, observation bounds, unique pairs
and routes, and agreement between engine counts, route counts and pair totals. Source
observation dates are independent of the chart cycle and always remain visible in
recommendations. A malformed optional history resource does not disable FAA data.

## Contents

- [Catalog](#catalog)
- [Feature](#feature)
- [METAR](#metar)
- [TAF](#taf)
- [AWC advisories](#awc-advisories)
- [AWC forecast grids](#awc-forecast-grids)
- [WPC surface snapshots](#wpc-surface-snapshots)
- [NOTAM airport snapshots](#notam-airport-snapshots)
- [TFR chart snapshots](#tfr-chart-snapshots)
- [Profile airspace](#profile-airspace)
- [Route](#route)
- [Workspace persistence](#workspace-persistence)
- [Procedure](#procedure)
- [Offline package](#offline-package)
- [Airport runway details and wind components](#airport-runway-details-and-wind-components)
- [Chart Supplement catalog](#chart-supplement-catalog)
- [Off-airport landing candidates](#off-airport-landing-candidates)

## Catalog

```json
{
  "schemaVersion": 1,
  "generatedAt": "2026-09-12T20:00:00Z",
  "revision": "2026-09-03",
  "charts": [
    {
      "id": "vfr-sectional-san_francisco",
      "title": "Sectional · San Francisco",
      "kind": "vfr-sectional",
      "revision": "2026-09-03",
      "format": "mbtiles",
      "bounds": [-125.95, 35.86, -117.63, 40.64],
      "minZoom": 5,
      "maxZoom": 12,
      "byteLength": 132173824,
      "sha256": "00817bd5c6ec565386ab4e5603f3977581f085c6cb13c59b2132c9a29b23287c",
      "url": "https://charts.tedyin.com/charts/2026-09-03/vfr-sectional-san_francisco.mbtiles?sha256=00817bd5c6ec565386ab4e5603f3977581f085c6cb13c59b2132c9a29b23287c&bytes=132173824"
    }
  ],
  "navigation": [
    {
      "id": "fixes",
      "title": "IFR fixes",
      "count": 2882,
      "sourceCount": 70089,
      "minZoom": 9,
      "url": "./charts/2026-09-03/nav/fixes.geojson"
    }
  ],
  "airways": {
    "id": "airways",
    "title": "Victor and Tango airways",
    "count": 814,
    "sourceCount": 1553,
    "url": "./charts/2026-09-03/nav/airways.json"
  },
  "procedures": {
    "id": "procedures",
    "title": "Airport procedures",
    "cycle": "2609",
    "effectiveDate": "2026-09-03",
    "expirationDate": "2026-10-01",
    "airportCount": 112,
    "sourceAirportCount": 3197,
    "procedureCount": 854,
    "sourceProcedureCount": 24231,
    "url": "./charts/2026-09-03/tpp/catalog.json"
  },
  "weather": []
}
```

This is a minimal legacy-sheet example of the implemented runtime contract, not a
live inventory or a saved-region record. Package feeds also include `chartPackages`;
navigation may advertise `preferredRoutes`, `terminalProcedures` and `routeHistory`.
The client assembles this catalog from the publisher's separate manifests; see
[chart feed](chart-feed.md). Reference URLs include the export version, and committed
snapshots additionally retain `jsonSha256` identities where captured.

`revision` identifies the selected navigation/TPP cycle. Each chart's `revision`
is its raster publication date; an older ISO date is accepted only while its
56-day interval covers the selected cycle. Future or expired raster editions
are rejected. Same-edition legacy catalogs remain valid. `chartPackages.root`
and chart URLs retain the actual raster directory so consecutive navigation
cycles share verified bytes without relabeling their source edition.

Each viewed MBTiles response is verified
against its publisher-provided byte length and SHA-256, then retained as one Cache
Storage object. A service worker answers SQLite range reads from its cached `Blob`. A
future transport change requires an explicit, runtime-validated schema revision while
product IDs and feature identity remain stable.

## Feature

```json
{
  "type": "Feature",
  "id": "navaid:US:CA:SNS:VORTAC",
  "geometry": { "type": "Point", "coordinates": [-121.60318413, 36.66383744] },
  "properties": {
    "kind": "navaid",
    "ident": "SNS",
    "type": "VORTAC",
    "name": "SALINAS"
  }
}
```

Stable feature IDs identify exact route pins; display identifiers are not unique.
Airport features may include `frequencies[]` from the same cycle's FAA `FRQ.csv`.
Its service `type` remains limited to `ATIS`, `D-ATIS`, `AWOS`, `ASOS`, `TOWER`,
`CTAF`, and `GROUND`. Optional `terminalFrequencies[]` adds `CLEARANCE`,
`APPROACH`, `DEPARTURE`, and `APPROACH/DEPARTURE`. Optional `centerFrequencies[]`
adds `CENTER` without expanding either previous service enum. All lists use numeric
`frequencyMHz`, plus optional published `use`, `sector`,
`hours`, and `remarks`. The producer joins the serviced FAA facility identifier,
state, country, and facility type; it never substitutes a nearby station's radio.
Older PWAs strictly validate the original frequency service enum but ignore
unknown properties. Keep terminal services in the separate optional field so
older clients accept the same airport document and retain their existing display.
Clients that already support terminal services likewise ignore `centerFrequencies`.
New clients validate all three lists and combine them only for presentation. Optional
`facilityId` and `facilityName` identify the servicing provider on terminal and
Center records; the name is its published radio call when available, otherwise
its official facility name. RCAG records identify their owning Center, with the
remote site retained in `use`. The publisher resolves names using provider records
and exact Center identifiers, rather than borrowing another facility's primary
approach name or selecting a nearby transmitter. This
extension does not change navigation paths, product IDs, or the manifest version;
normal content hashes change and prior immutable artifacts must remain available.
Combined approach/departure uses remain one record with their raw `use`, rather
than duplicating a source row. The publisher recognizes explicit service codes;
named procedure channels and roles mentioned only in remarks are not inferred.
The [NavData guide](../../src/layers/navdata/README.md#airport-frequencies)
describes the Info frequency order, labels and note disclosures.
`hours` preserves FAA `TOWER_HRS` verbatim and is labeled **Tower hours** only
under Tower; its presence on another service's source row does not establish that
service's operating hours. `remarks` preserves the source `REMARK` text.
Older exports without frequencies remain valid and show the available airport
facts. Rebuild and publish `faa-downloader` navigation with the `FRQ` ZIP to add the
frequencies; existing saved regional snapshots retain their original data.

VOR-family records may include `stationDeclinationDeg`, the published station
alignment in degrees relative to true north, east positive (finite, −180 to 180).
The NASR producer derives it from `NAV_BASE.csv` `MAG_VARN` and `MAG_VARN_HEMIS`;
missing or invalid values remain absent. It is the facility's recorded alignment,
not a current geomagnetic model estimate. Feature ID details show MB (magnetic
bearing/radial) prominently and TB (true bearing) separately; map labels show
only MB and distance. Older exports remain valid: missing alignment marks MB as
unavailable while retaining distance and TB in the details. The normal `faa-downloader`
chart build includes station alignment through its existing NASR stage. Rebuild
and publish the cycle's `nav/` products to enable magnetic radials; previously saved
snapshots retain their original data.
ID can supplement missing alignment from a validated rebuild of the same cycle
when station identity and coordinates match, without modifying those snapshots.
The versioned supplement shares the normal offline reference cache.

Published typed waypoints must resolve uniquely. A missing pinned feature or
unavailable required point is an error, not permission to substitute another feature.
The [routing guide](../../src/layers/routes/README.md) describes parsing, ambiguity,
airway/TEC expansion and edit rules. See
[SID/STAR previews](../../src/layers/routes/terminal-procedures.md) for procedure limitations.

Every airway segment must publish a boolean `gap` from FAA `AWY_SEG_GAP_FLAG`.
Only explicitly present segments with `gap: false` may be traversed in either
direction. Within a component the resolver requires unique fix identifiers and
unique unordered endpoint pairs along the requested path. A later segment cannot
override an earlier gap. Exports without gap flags fail validation. Rebuild and upload `nav/`
with `npm run build:nav` in `faa-downloader`; a dated local rebuild requires
`--source-dir=/path/to/zips --cycle=YYYY-MM-DD`. Chart MBTiles need no rebuild.
Invalid cached airway documents are discarded and retried on the next load.

Optional `preferredRoutes` and `terminalProcedures` resources supply typed FAA
route definitions. Route loading is keyed by national source identity and resource
metadata, including URL, count, cycle and captured JSON digest. Planning and
recommendations use one national edition without clipping it to chart coverage;
partial availability is reported explicitly.

`ZLayerTerminalProcedures.approaches`, when present, is a `ZLayerApproachRoutes`
document from the same effective date. Its airport-scoped procedure identifiers,
published transition branches and common/final/missed coded legs retain fix
coordinates and roles, RF centers, turn directions and explicit endpoint-free
legs. It is optional for older exports. Approach entry selection requires this
data; the chart catalog alone cannot supply route geometry. Existing national
reference identity and offline guards validate the nested document.

## International airport stations

`AirportStations` schema 1 identifies AWC's daily station cache URL, SHA-256 of its
uncompressed source, publication time and successful check time. The bounded
catalog contains at most 15,000 unique four-letter ICAO METAR/TAF stations, their
names, country/state, source coordinates, optional elevation in meters and service
flags. `stations` retains the international map list; optional `usStations` adds
US references for weather selection without changing older readers' map input.
The server publishes both lists; saved older catalogs remain readable and refresh
to acquire the US extension. Up to 200 eligible identifiers lacking valid coordinates
remain in `unlocated`; they cannot become map points. The server rejects duplicate
identities and malformed envelopes, limits compressed/normalized bodies to 2 MiB
and decompressed input to 8 MiB, and shares a six-hour disk cache across viewers.

The PWA projects the international list into airport features with `awc-station:<ICAO>` identities,
`referenceSource: 'awc-station'`, a source URL/hash `dataSourceKey`, and publication
date `dataRevision`. They retain their source attribution outside FAA editions.
FAA features win exact ICAO matches; station references never fill missing FAA
facilities. A failed refresh retains the saved catalog with visible error state.
The [NavData guide](../../src/layers/navdata/README.md#international-airport-weather-stations)
owns discovery, display and offline behavior.

## METAR

AWC METAR snapshots use GeoJSON points with the source station ID, observation time,
reported flight category, ceiling/visibility, wind, and raw observation preserved.
The client joins them to FAA airports and AWC station references by ICAO ID. On the
rendered airport feature, normalized presentation fields use `flightCategory`, `metarObservedAt`,
`metarCeilingFt`, `metarVisibilitySm`, and `rawMetar`.
Map color uses `displayFlightCategory`: it is `N/A` (gray) when categories are
disabled or the local observation is older than two hours, future-dated, undated
or NIL. The original `flightCategory` and saved report are preserved independently;
nearby reports never supply the airport's map color. Observation age is checked
even without a network refresh, independently of successful-check time.
`metarCeilingStatus` distinguishes measured, no reported ceiling, and unknown sky
conditions so the decoded METAR section keeps its Ceiling field visible. Ceiling
uses AWC GeoJSON's hundreds-of-feet values, falling back to the lowest broken,
overcast, or vertical-visibility layer. When decoded layers are unavailable, only
cloud groups in the raw observation are parsed; remarks and forecast trends are
excluded. Missing heights remain unknown rather than becoming a clear-sky claim.
When a ceiling layer has an unknown base, other measured layers still bound the
ceiling: an 800 ft overcast layer retains the known IFR restriction even if another
broken layer's base is missing. That bound is not displayed as an exact ceiling.
Without an AWC-supplied category, either known element can establish a restrictive
category, but both ceiling and visibility must be known to establish VFR. Invalid
visibility remains unavailable; the [report parser](../../src/layers/metar-taf/README.md#report-parsing)
owns complete-field validation and handling of damaged source groups.

Catalog, navigation, airway, and METAR documents are runtime-validated before entering client
state. A matching report without enough ceiling/visibility information remains
available for details and renders with category `N/A`; it is not discarded.

METAR/TAF station choices come from geographic station references, independently
of weather availability, filtered separately by METAR/TAF service flags. Each list
includes at most five stations within 50 NM, including the boundary, sorted by
distance then station ID. An eligible local station has zero distance and counts
toward the limit. Initial selection is the nearest station; missing, stale,
expired, NIL or cancelled reports never change membership or priority. A manual
selection survives refreshes. A missing report remains unavailable for that
station rather than substituting a farther airport's report.

The info server builds a global index of latest observations from AWC's
METAR XML cache every minute. Map and card requests select explicit station
IDs. The two-hour map-color age limit still applies. Heights in the response
use hundreds of feet. AWC's unknown coordinate pair cannot supply a point.
`X-Weather-Published-At` and `X-Weather-Checked-At` are the file publication
and acquisition times in epoch milliseconds. Cache hits preserve both.
Client attempt time and observation time remain separate. Older reports
cannot replace newer usable observations. Saved reports from the retired
direct adapters retain `source: NOAA` or `source: NWS` for honest offline labels;
legacy raw-less NWS sensor records are discarded on restore. See the
[plugin source contract](../../src/layers/metar-taf/README.md#source-access-and-report-presentation).

## TAF

The report contract follows AWC TAF JSON: runtime-validated `TafReport` objects with `icaoId`,
`issueTime`, epoch-second `validTimeFrom`/`validTimeTo`, `rawTAF` and `fcsts`.
Forecast periods retain `timeFrom`, `timeTo`, `timeBec`, `fcstChange`, probability,
visibility in statute miles, cloud bases and vertical visibility in feet,
wind direction in degrees true (0–360) or `VRB`, and speed and gust in knots.
Wind fields may be absent or null. Known speeds and gusts must be nonnegative.
METAR GeoJSON uses different height units. The original coded text is
preserved; period colors are derived separately and never joined into METAR map
categories. Missing or mismatched forecast data is shown without a category color.
The forecast cache retains the latest issuance/amendment for each selected station;
failed refreshes do not update the last successful check or erase a saved forecast.
The server independently refreshes the full AWC TAF XML cache every minute
and returns the same timing headers as METAR. Each station keeps its own
coded forecast. Decoded periods are reordered by coded change, time and
probability. An ambiguous match yields an empty `fcsts` array.
Nearby TAF choices use the shared station reference and request explicit station IDs
in a batch. Membership does not depend on the returned forecasts.

## Station weather history

`/info-server/api/weather/station-history.json?id=KSFO` returns a validated
[StationHistory](../../packages/contracts/src/station-history.ts) for one exact
station. Each coded header must identify that station. A matching token in
the weather or remarks cannot establish identity. `asOf` anchors a 24 h
window. Timestamps are UTC epoch milliseconds
except the existing nested AWC TAF fields. Observations and forecast editions
are sorted by observation or issue time. Ties put imports first, then
order each group by first server receipt so a late import cannot supersede
a live correction. `receivedAt` records first server receipt. `backfilled: true`
marks an imported row. The separate METAR and TAF collection windows show
live collection only. Optional `backfill` records each product's `checkedAt`
and `ready`, `partial` or `failed` result. Optional `filling` lists products
awaiting admission or completion.

Observations include raw code, category, true wind direction, speed and gust in
knots, altimeter in inHg, temperature, dew point and their difference in °C,
ceiling status and feet AGL, and visibility in statute miles with the source
qualifier when available. A measured ceiling requires a height. Unknown
ceiling and no ceiling both use a null height and distinct status values.
Missing measurements are null. A TAF edition retains the original
report and decoded groups. The optional `revisionType` retains a standalone
`AMD` or `COR` from the XML remarks even when absent from the coded header.
A historical comparison requires both issuance and evidence of availability
by observation time, with the observation inside the forecast's half-open
validity interval. Either first server receipt or the matching AWC
`dbPopTime` can establish availability. Forecasts can have multiple conditional
groups valid at once.

## AWC advisories

`AwcAdvisorySnapshot` carries one family (`gairmet`, `sigmet`, `cwa`),
the successful upstream `checkedAt`, source URI, explicit `frameTimes`, and validated
advisories. Times are UTC epoch **milliseconds**. Each advisory has an opaque
content identity, native identifier/issuer, resolved hazard, nullable issue time, geometry,
altitude description, original bulletin text and preserved source properties.
Missing classification metadata is separate from missing coverage. An absent or
null CWA hazard normalizes to `UNK` (displayed as **Unspecified hazard**). Domestic
SIGMET headers can establish the display category when metadata is missing:
an identified convective bulletin uses `CONVECTIVE`; an identified non-convective
bulletin uses `UNK` without guessing its meteorological hazard from body text.
The header must agree with the native issuer, series and effective validity.
Malformed fields, contradictory categories and unproven missing classifications
remain explicit issues. G-AIRMET requires its structured hazard. In every case,
`sourceProperties` remains unchanged, including null/missing fields. Optional
`classification` records its `basis` (`metadata`, `bulletin`, or `unspecified`)
and, for SIGMET, whether the bulletin grammar was `matched` or `unsupported`.
Optional `classification.sourceDurationMs` records a supplied atypical SIGMET
period only with metadata classification, a matched complete header and exact
structured/printed interval agreement. It must equal `validTo - validFrom`,
exceed the nominal two-hour convective or four-hour non-convective period, and
remain within the six-hour project ingestion bound. It preserves the source's
duration, not a synthesized extension or a standards-conformance assertion. Health
counts these records and reports a duration warning separately from unresolved
coverage. Missing classification and clipped atypical periods cannot use this
proof. The [advisory policy](../../src/layers/weather-awc/README.md#advisory-ingestion-policy)
owns the evidence and rejection rules.
Unsupported syntax cannot recover missing metadata, but does not by itself
invalidate usable supplied metadata; recognized contradictions still block.
Older saved advisories without provenance remain readable. An
optional `severity` string preserves G-AIRMET qualifiers; older snapshots use the
preserved source property when displaying severity. Domestic SIGMET numeric
severity codes are not interpreted as G-AIRMET text qualifiers.
G-AIRMET stores a forecast hour and instantaneous valid time; interval advisories
store an exclusive `validTo` and no forecast hour. The guard rejects mixed families,
duplicate identities, invalid coordinates/rings, inconsistent forecast frames and
invalid timestamps or applicability outside 48 hours of the original source check.
That bound is evaluated against `checkedAt`, including on offline restoration;
actual display validity remains product-specific. Do not infer issue time from validity or model history from a
successful check. Complete empty snapshots replace prior data; failures retain it.
The server normalizes AWC collections into snapshots, retaining full bulletin text
and weather properties. G-AIRMET normalizes its atomic five-frame package, including
freezing contours. The browser validates these snapshots before using or saving them.
Complete collections, including empty ones, retain schema version 1. Version 2
requires nonempty `issues`: each unavailable source member has an identity, issuer,
identifier, reason and inert `sourceFeature` JSON evidence. Classification failures
also carry an optional typed `detail` distinguishing missing/malformed hazard,
unsupported/malformed bulletin, and identity/validity/category conflicts. These
additive fields preserve existing schema compatibility. Evidence beyond 100,000
characters is an excerpt explicitly marked `sourceFeatureTruncated: true`. Valid
neighbors remain usable, but coverage is incomplete even when no geometry remains.
Older clients reject version 2 rather than accepting partial coverage as complete.
Malformed/truncated collection envelopes and inconsistent G-AIRMET package times
still reject the replacement. Individual malformed features do not.
Declared source polygon rings may omit their repeated first coordinate; the adapter
completes that closure using the supplied coordinate before validating topology.
The closing edge must be unambiguous and fit the aggregate coordinate budget.
Canonical wire rings remain strictly closed; line geometry is never closed implicitly.
Unwrapped source longitudes are normalized by splitting continuous geometry at
the date line, preserving holes. Rendering coordinates remain within ±180°;
changed geometry retains its original JSON in `sourceGeometry`. Ambiguous edges,
invalid latitudes and over-budget geometry become explicit issues. Holes unwrap
independently and require one contained world placement; uncontained, empty,
overlapping or nested holes become issues rather than being silently dropped.
Combined polygon validation also rejects coincident exterior/hole boundaries and
shared edges while preserving valid single-point contacts.
Transformed polygons also carry `outlineGeometry` as canonical lines from the
same validated, closed source rings, so completion cannot lose an outline edge
and clipping seams never become displayed advisory boundaries.
The content identity includes resolved hazard and prepared geometry, so a new interpretation replaces
an older saved rendering even when the upstream feature has not changed.
The [plugin guide](../../src/layers/weather-awc/README.md) describes delivery, time
selection, completeness limits and cache labeling.

## AWC aircraft reports

`PirepSourceSnapshot` schema 2 carries source-check time, source identity and
an ordered array of original `AircraftReport` XML members. The info server
validates the complete envelope and retains every entry, including duplicates and
entries with unusable fields. The PWA owns member interpretation, deduplication,
`/OV` recovery and plotting decisions. It caches source entries and derives a
`PirepSnapshot` view; navigation-dependent positions are not persisted. Legacy
schema-1 responses remain readable, including issues without server-parsed fields,
which the PWA decodes from their retained XML.
An interpreted `bad_location` issue may retain a bounded, untrusted source
coordinate to corroborate a narrowly constrained identifier recovery. It never
supplies the plotted coordinate directly; the published navigation reference does.
Incomplete offsets may produce explicitly labeled reference-only markers while
leaving the observation position unknown. Derived `timeSource: 'receipt'` means
the observation time is unknown and `observedAt === receivedAt` supplies the
sorting/filtering/expiry basis; it does not assert a receipt-time observation.
The earliest known receipt constrains duplicates before age filtering, including
expired receipts and consecutive source replacements. The browser can retain an
earlier original XML receipt witness alongside its unchanged cached source;
the public wire format is unchanged. This evidence cannot add absent reports,
override known observation times or establish navigation-derived positions.
Conflicting finite condition heights retain their named values with an
inconsistency label rather than discarding the report.
Optional `contentNotes` exposes altitude conflicts, incomplete encodings, missing
hazard observations and interpretation assumptions. `N/A`, attribution-only
condition fields and AWC's `NEGclr` source qualifier do not populate the hazard
observation arrays. Recognized ambiguous cloud fields retain their known facts
with explicit unit/role uncertainty; this does not establish a complete measurement.
Complete raw condition clauses own their interpretation; unsupported raw fields
remain visible with an incomplete-decoding label. Successful plotting alone does
not establish content accuracy.
The bounded shared guards, source evidence, observation/altitude meanings,
replacement policy and expiry are owned by the
[PIREP guide](../../src/layers/weather-awc/pireps/README.md).

## AWC forecast grids

The server discovers a validated native-source manifest from NOAA GRIB indexes.
Its shared plugin contract retains exact field ranges, source-index digests, model
object versions, cycle and altitude identity. New discoveries include the object
validator and length; older saved catalogs retain their original identities. See
the [source-version policy and IFI limitation](../../src/layers/weather-awc/grids/README.md#browser-source-and-cache-contract).
Background Node workers verify GRIB metadata and
prepare the complete native generation before its catalog becomes public. HTTP
forecast requests only read these saved files. The browser verifies artifact
identity, checksum and numeric bounds before rendering or saving through core. See the
[grid guide](../../src/layers/weather-awc/grids/README.md#browser-source-and-cache-contract).
Winds retain pressure-coordinate source catalogs and derive selected MSL/flight-level
slices with a separate converter/altitude identity; the [winds guide](../../src/layers/weather-awc/grids/winds.md#source-and-levels)
describes interpolation and saved-preference migration.
Native catalogs may advertise `windBlocks: 1` for precomputed regional groups of
neighboring pressure levels. The [regional delivery contract](../../src/layers/weather-awc/grids/README.md#regional-wind-delivery)
defines their format and complete-publication requirements; catalogs without that
capability continue using full planes.
Wind catalogs preserve the original pressure-only `frames` list and publish
10 m anchors in an optional `surfaceFrames` extension. New readers validate and
normalize the extension; installed readers can keep using the pressure view.
The older preconverted format below remains for archived feeds and fixtures.

`AwcGridManifest` version 1 separately validates HRRR cloud/freezing/winds and IFI icing
families, immutable generation paths, native time/altitude identities, numeric
field order, bounds/dimensions, byte limits and SHA-256. Cloud bundles contain five
fields; icing bundles contain three compatible fields at one altitude. Wind bundles
contain pressure-surface height, true east/north wind components and temperature,
with an explicit `pressureHpa` value (100–1000, 25 hPa steps) and null MSL altitude.
Cloud/icing frames cannot carry a wind pressure coordinate. See the
[owning grid contract](../../src/layers/weather-awc/grids/README.md#published-contract)
for the binary header, units, sentinels, sampling and lifecycle. The browser
validates numeric data before displaying or caching it. Advisory snapshots and
numeric grids have independent generations and source clocks.

## WPC surface snapshots

`SurfaceCatalog` version 3 describes a prepared WPC `analysis` or `forecast`
family from AWC's public Progs catalog. The small catalog contains freshness,
ordered frame identities, bounded geometry/document counts, and immutable chart
paths with byte lengths and SHA-256. `SurfaceArtifact` version 1 files retain the
processing revision and full chart. Source-check updates do not rewrite these
files. The browser assembles `SurfaceSnapshot` version 2 for existing selection,
rendering and inspection consumers. It preserves the original catalog,
source URL, family source hash and minimum `checkedAt`. Each ordered frame has
its own `validTime`, `referenceTime` (cycle, not issuance), source URL, byte SHA-256,
source check, complete original GeoJSON and normalized features. All times are
UTC epoch milliseconds. Forecast families may contain mixed reference cycles.

Features retain source properties: H/L and tropical centers, independent text
labels, isobars, and directed cold/warm/stationary/occluded/trough/dry-line/squall
lines with forming/weakening qualifiers. Pressure numbers remain source-positioned
labels; no inferred center/contour association is published. Isobar and front/boundary
geometry contains prepared AWC-style cardinal curves, retaining every source control
point and all 16 subdivisions per segment. Families are bounded to 8 MiB and
400,000 positions to accommodate the complete smoothed forecast horizon.
Date-line splits use MultiLineString geometry. Raw-file hash and source ordinal
identify each feature; family identity also includes the processing revision.
The runtime guard bounds frames, features, coordinates and source bytes and
rejects malformed times, duplicate identities and unsupported feature types.
The server validates every catalog-listed chart before atomic family publication;
the browser revalidates before state or optional storage accepts it. See
[Progs](../../src/layers/weather-awc/progs/README.md) for source interface dependency,
ridge representation, frame selection, freshness and recovery.

`ProgsCoverageCatalog` version 1 separately describes AWC's NDFD weather shading
at native chart stops. Each frame has `validTime`, `chartReferenceTime`, source
URL and `checkedAt`; `chartReferenceTime` is a filename cycle, not NDFD issuance.
An optional `file` carries an immutable `coverage/<sha256>.png` path, SHA-256 and
byte length. Its absence means AWC returned 404 for that stop; it breaks coverage
selection rather than extending an earlier image. The catalog retains the original
source catalog and its hash. PNGs have fixed AWC Web Mercator bounds, supported
900×600/1800×1200 RGBA geometry, and unchanged source colors. Limits are 32 stops,
64 KiB per catalog, 1 MiB per image and 8 MiB for all listed images. The server
validates images before independent atomic publication; the browser authenticates
their hashes before rendering or saving. The [Progs coverage guide](../../src/layers/weather-awc/progs/README.md#precipitation-and-weather-coverage)
describes source limitations, image gaps, time selection, rendering and cache recovery.

## NOTAM airport snapshots

`NotamRecord.sourceCounters` optionally retains two to eight distinct observed
AIXM sequence/correction pairs when operationally equivalent records merge. The
scalar pair must be one of them and is only a stable representative. Neither form
establishes temporal precedence; NMS source update time still owns ordering.
Legacy records without the field retain their scalar pair. Raw counter provenance
cannot override differences in identity, applicability, lifecycle or content.

Optional `NotamRecord.sourceYears` retains exactly the two actual numbering-year
spellings after a qualified omission: an empty string and the supplied four-digit
`year`. This identity evidence can survive an original-ID cancellation and sparse
repeats at the same precise source revision; it grants no operational-content or
lifecycle authority by itself. Optional `NotamRecord.sourceChangeTypes` similarly
retains exactly `''` and `'N'` after a witnessed change-type omission; the scalar
`changeType` must be `'N'`. The guard rejects other values, duplicates and extra
members. This additive field preserves raw type provenance through replay and
original-ID cancellation without changing snapshot or generation versions. Older
records omit it. The [change-type omission policy](../../src/layers/notams/source-comparison.md#change-type-omissions)
defines the required notice witness and rejection boundaries.

Optional `sourceIcaoLocations` retains two distinct original singleton
association sets when complete native/ICAO evidence establishes complementary
station and FIR or explicitly rendered airport lookup scopes. `icaoLocations` is
then their union; the codes are source query memberships, not aliases for one
physical airport. This field and
the disputed-association projection `icaoLocationVariants` are mutually exclusive.
The [source comparison rules](../../src/layers/notams/source-comparison.md#field-and-transformation-rules)
define evidence, profile and rejection boundaries for these additive fields.
Raw translations, including distinct whitespace spellings, survive merging;
the eight-translation bound remains enforced as an unresolved representation limit.

For [native field reconciliation](../../src/layers/notams/source-comparison.md#native-field-evidence),
canonical `text` may select an intact native body's original source span when
primary bodies omit a corroborated field. It never combines clauses into invented
text. The complete native and converted translations remain retained; partial
parser states are internal evidence, not a new wire format or complete-notice claim.

`NotamAirportSnapshot` in `packages/contracts/src/notams.ts` owns the validated
wire shape. Airport schema 1 supports legacy snapshots and adds paired `issues`
and `contentCoverage` fields for unresolved source records. Resolved and unresolved
IDs are disjoint; newer feed metadata separates collection continuity from content
confidence. Source variants remain inert raw text and never enter plate matching
or map rendering as authoritative notices. The
[NOTAM airport contract](../../src/layers/notams/collection.md#airport-query-contract)
owns scope, freshness, backward compatibility and completeness rules; its
[storage contract](../../src/layers/notams/collection.md#storage-and-query-indexes)
owns backend generation migration and quota preservation.

`NotamNavaidSnapshot` shares validated records, feed status and source issues,
with a separate `navaid-location` scope and `{ navaidId }` query. Its association
coverage is complete for the exact station location. Airport-filed and
dependent-procedure notices belong to their separate scope; source issues and
collection gaps still qualify station content coverage. Guards retain support
for older responses with the former fixed incomplete association flag.
`NotamSnapshot` and `NotamQuery` keep query scopes and cache namespaces distinct. The
[navaid query contract](../../src/layers/notams/collection.md#navaid-query-contract)
defines the separate endpoint and identity rules.

An association-only conflict can yield a scoped `NotamRecord` when all notice
content and primary filing locations reconcile. Optional `icaoLocationVariants`
retains the distinct conflicting airport-association sets; `icaoLocations` contains
only their intersection. This projection is indexed by the agreed filing locations
and common ICAO associations. Other association queries still receive the source
issue, and the durable/global unresolved count is unchanged. The reader displays
the uncertain airport association and preserves the raw alternatives.

Optional feed `blockingRecords` counts retained issues affecting usable content or
supported queries; it is bounded by `unscopedRecords <= blockingRecords <=
unresolvedRecords`. Its absence conservatively treats all unresolved records as
blocking. Complete filing-scope evidence with no disputed supported ICAO/FIR
query can be nonblocking. Complete, scoped revision conflicts with an agreeing
fixed interval can also become historical under the
[issue-impact contract](../../src/layers/notams/collection.md#issue-impact-over-time).
Optional feed `historicalIssues` counts these retained issues, bounded by
`historicalIssues + blockingRecords <= unresolvedRecords`. Scoped snapshots carry
their raw evidence in optional `historicalIssues`, separate from current `issues`;
all IDs remain disjoint and share the existing response bounds. Historical evidence
does not reduce current content coverage or become an authoritative record.
A ready feed requires zero blocking issues as well as
healthy collection; the legacy `continuity` still remains incomplete whenever any
issue is retained. Optional feed `historicalMetadataIssues` counts the historical
subset with agreed content and no disputed supported queries; it requires
`historicalIssues` and cannot exceed that count. Health reports these and current
metadata-only discrepancies in `readiness.notices`. Other historical ambiguity
remains in `readiness.warnings`; an absent subset count preserves the older warning
behavior. Partial coverage, historical evidence and durable unresolved counts
remain unchanged.

Optional `NotamSourceIssue.observations` retains local first/latest observation
times and at most the two bulk/delta source kinds. Null first observation preserves
unknown legacy history; it cannot grant revision precedence or source freshness.
It is authenticated with the issue and survives restart without new observations.

`NotamRegionSnapshot` adds the separate `region-location` scope and
`{ artccId?, firId? }` query, requiring at least one explicit regional identifier.
Association coverage describes the exact filing location: domestic ARTCC reads
are complete, while FIR-only reads remain incomplete without domestic aliases.
Neither establishes flight applicability. Airport navigation features may provide `responsibleArtcc`
(NASR `RESP_ARTCC_ID`) and an explicit `firId`; neither is inferred from radio
frequencies or an identifier prefix. See the
[regional query contract](../../src/layers/notams/collection.md#regional-query-contract).

## TFR chart snapshots

[`TfrSnapshot`](../../packages/contracts/src/tfrs.ts) defines schema 1 for
`/info-server/api/notams/tfrs`. It carries FAA provenance, NOTAM IDs and raw text,
altitude labels, per-area geometry and UTC activation windows. Null windows
mean the schedule is unresolved. Longitudes may unwrap across the date
line within a local interval less than 180 degrees wide. IDs are unique within
each list, with at most 1,000 distinct IDs across notices and issues.

**Boundary source.** An explicit null FAA index `gid` sets `noGraphic: true`
on the index entry. Missing metadata or a null polygon alone cannot establish
that the FAA supplies no graphic. A change in this flag requires a fresh detail
even at the same modification time. Retained notices keep their original flag.

An area's `geometry` holds the FAA polygon or null. Only a null polygon can
have one of the following optional fields.

- `boundaryUnsupported: true` marks XML shape data the adapter cannot draw.
- `textGeometry` holds a single ring derived from the NOTAM text. It requires
  a `noGraphic` notice with one area, a surface floor, a positive ceiling in
  feet AGL or MSL and one continuous window spanning the finite notice interval.
  The bounds checks on published geometry also apply here. The [TFR source
  guide](../../src/layers/notams/README.md#graphical-tfr-source) defines the
  accepted text. Older clients ignore this field and retain an unmapped notice.

| Timestamp | Meaning |
| --- | --- |
| `checkedAt` | Successful national index check, independent of airport NOTAM queries |
| `notices[].detailCheckedAt` | Start of the last successful XML acquisition for this notice. Absent on some legacy snapshots. |
| `issues[].retainedCheckedAt` | Same time as the retained notice's XML check, or null if unknown |
| `issues[].validityConflict.checkedAt` | Acquisition of the contradictory evidence for this exact index revision |

A valid index can publish updates and withdrawals before all details arrive.
Unavailable or changed details have explicit issues under the current index
identity. Retained notices keep their prior content and times. Index checks
never renew XML age. Unknown age or age of 15 minutes or more qualifies both
the HTTP snapshot and PWA timing claims. A failed recheck remains unresolved
until successful reacquisition or confirmed withdrawal.

An invalid or regressed index cannot advance time or withdraw notices. The
first empty result after a populated list needs confirmation. See the
[index and XML collection rules](../../src/layers/notams/README.md#tfr-index-and-xml-updates)
for confirmation, scheduling and restart behavior. Each successful detail can
publish at the same index time. HTTP caches follow publication identity.
Clients reject older detail evidence even at equal index time.

**Conflicting dates.** An otherwise valid detail may carry `validityConflict`
when XML `startsAt` and `endsAt` disagree with the final NOTAM validity footer.
Keep the exact `rawValidity` footer and complete chosen source `text`. The guard
requires bounded evidence, a matching text footer and an actual disagreement.
Neither interval establishes activation. Index updates and restarts cannot
renew or transfer that evidence. Missing or malformed details without proof
remain ordinary failures.

**Older readers.** A nonempty issue list always requires an error. When any
retained XML check postdates the index, older schema-1 readers reject the
document if the time appears in `issues`. Only in this case, `encodeTfrSnapshot`
writes the entire list as `recheckIssues` for HTTP and PWA storage and retains
the error. The two keys are mutually exclusive. This prevents a partial list
from making mixed failures look like a harmless warning. After `isTfrSnapshot`
validates either form, `decodeTfrSnapshot` restores `issues`. The
[private snapshot](../../tools/info-server/maintenance.md#tfr-recovery)
keeps the complete retry list for older collectors.

The [TFR chart guide](../../src/layers/notams/README.md#persistent-tfr-chart)
owns source semantics, bounds, recurrence, freshness and plugin lifetime.

## Profile airspace

`packages/contracts/src/airspace.ts` defines the publisher's independently
versioned `ZLayerAirspaceManifest` and `ZLayerAirspace` documents. Routes reads
complete Class B/C/D and SUA datasets from the configured chart feed and checks
compressed file identities before accepting their source metadata or geometry.
The [airspace guide](../../src/layers/routes/airspace.md#source-and-lifecycle)
owns schema limits, source-time meaning, altitude references and offline reuse.
This product is independent of the selected NASR edition and does not establish
current airspace activation.

## Route

```json
{
  "version": 2,
  "entries": [
    {
      "id": "entry-1",
      "text": "KPAO",
      "pinnedFeatureId": "airport:02022."
    }
  ]
}
```

The current route draft uses localStorage key `zlayer-plugin:routes:draft` with version 2
records. The former `zlayer-route-draft-v1` slot and version 1 text/index pins migrate on read. Entry IDs persist through edits;
`pinnedFeatureId` is optional and identifies an explicitly chosen feature. Resolved
coordinates, legs and distances are derived from the active routing references,
not persisted as truth. A missing pinned feature is an error, not a substitute point.
See [routes](../../src/layers/routes/README.md) for entry ownership, compatibility and editing rules.
An optional validated `profile` retains cruise targets, occurrence-specific
crossing constraints, directed leg overrides and an aircraft performance snapshot.
Its fields and edit semantics are owned by the
[altitude-planning guide](../../src/layers/routes/profile.md#persistence-and-identity).

## Workspace persistence

The map camera uses localStorage key `zlayers-map-view-v1` with version 1 records
containing a validated `[longitude, latitude]` center and zoom. It restores the
camera before map creation, including bearing and pitch (older records default
these to zero). Wrapped longitudes are valid. Movement completion, page hiding,
and map teardown save synchronously, including interrupted pan/zoom animations.
GPS's automatic first fix and restored recommendation previews do not recenter a
restored view. Explicit GPS centering and route fitting still move the camera.
Missing, invalid, or unavailable storage falls back to the KPAO regional default.

The [GPS service](../architecture/layer-plugins.md#shared-gps-service) reads
`zlayer-ui:position-source` at startup. Version 1 accepts `device` (default) or
`xplane`. The record stores only the source choice. The map camera and coordinates
explicitly added to routes keep their own persistence rules.

Plugin presentation uses independent `zlayer-plugin:<plugin-id>:<key>` localStorage
records through core-managed storage scopes. Host presentation retains `zlayer-ui:<key>`.
Both use `{ version: 1, value }` and `core/ui/use-persistent-state.ts`. Each owner validates its own record, restores
before rendering, and writes synchronously on actions. Defaults are never written
just because a component mounted; unavailable async data must not erase an open
panel or a selection. Explicit closing persists as well as opening. Denied/full
storage leaves session controls usable. These records are local to this origin.
Routes retain their versioned entry format; each plugin stores its own version-2
preference record. Valid legacy records migrate when a namespaced record is absent;
existing invalid or unknown-version records never revive older legacy choices. The [saved workspace inventory](../architecture/workspace-persistence.md) lists owners,
coverage, migrations, intentionally transient state and cross-window limits.

The first-visit installation and safety notice uses
`zlayer-ui:welcome-acknowledged` with `{ version: 1, value: true }` after **I understand**.
Missing, invalid or false values show the notice before mounting the workspace,
so restored panels cannot cover it. Escape cannot dismiss it. If storage is denied
or full, acknowledgement still opens the workspace for that page session, but
the notice can return on reload. Full local reset clears the acknowledgement.
The flag is not tied to an app release or notice revision: ordinary updates,
including notice edits, do not request acknowledgement again. Requiring renewed
acknowledgement would need an explicit change to this persistence contract.

Release reset advisories use `zlayer-reset-advisory:<id>` with the string `1` for
each handled format-change ID. Fresh installs mark the current ID silently; older
installs and update actions claim it before presenting the advisory, under a Web
Lock when available. Receipts survive app releases and all dismissal choices;
full local reset removes them. With denied local storage the receipt is session-only.
The [update guide](../features/pwa-updates.md#reset-advisory) describes eligibility,
legacy-upgrade handling and the build option.

Restored presentation includes Layers, Settings and its region query/storage
details, nested About, the selected map-edge toolbox, the active/stowed right panel,
feature details and their Info/Plates tab or navaid identification, route details, and recommendations (aircraft filter, selection,
expanded conditions and row limits). Feature snapshots retain their source key;
unavailable editions remain unavailable rather than adopting another edition.
Plate selection retains the exact document URL, integrity metadata, edition and
original target; page, zoom, rotation, fullscreen and scroll position are remembered per
document/plate. Actual PDF page counts bound restored pages. PDFs and live data
still use their normal loaders, caches and validation. Loading/error flags,
in-progress gestures and transient context menus are not durable UI state.
The on-map IAP has a separate `plate-on-map` selection record. It rebuilds its
original approach from the exact document, preserving the camera, reader and
active panel; its effective dates remain visible. Failure offers Retry/Hide without
discarding the selection. Explicit hiding persists and cancels pending restoration.

AHRS remembers its full-screen and device-mount preferences, but calibration and estimator state do
not resume after reload. A fresh IMU calibration does not require a GPS fix. During
a calibrated session, the warning cross does not imply absent or frozen attitude:
live IMU indication remains visible with no fix, slow GPS or high tilt uncertainty.
See the [display policy](../../src/layers/ahrs/README.md#calibration-and-validity).
Optional recordings use separate IndexedDB metadata and JSON Lines chunks; see the
[recording contract](../../src/layers/ahrs/recording.md).
Settings' [full local reset](../features/offline-storage.md#full-local-reset) deletes these
records along with saved regions, caches and preferences. Shareable route/view URLs
remain planned; text route copying and native sharing are already available.

## Procedure

```json
{
  "id": "2609:KHWD:3fded428ae46bf2e",
  "kind": "approach",
  "name": "RNAV (GPS) RWY 28L",
  "pdfUrl": "https://aeronav.faa.gov/d-tpp/2609/05015R28L.PDF",
  "namedDestination": null,
  "volumeTarget": {
    "volumeId": "SW2",
    "section": null,
    "printedPage": "94",
    "pageIndex": 219
  },
  "source": { "chartCode": "IAP", "chartSequence": "53525" }
}
```

The zero-based volume page is builder-verified; it is not derived from the printed
page number in the browser. Individual FAA URLs and named destinations remain as
fallbacks. Unknown chart codes and source fields are preserved.

## Offline package

A saved region plan records its ID, title, FAA revision, required reference URLs,
and whole-file dependencies. Hosted chart/books carry their URL, byte length and
SHA-256. Individual-only FAA PDFs use cycle/export-versioned URLs and receive local
size/hash receipts after downloading. Source catalogs retain validity and attribution.

The client persists selection intent in IndexedDB before downloading. Committed
selections reference immutable catalog snapshots and exact reference identities,
including validated JSON digests captured during preparation. Verified files
go directly into the shared whole-file caches, not a separate staging copy. Completion
is derived from cached file receipts and schema/cycle-valid reference documents when
Settings checks a selection; transfer progress is not a persisted completeness claim.
Activation commits only after verification. A failed update retains the previous
snapshot; later eviction degrades availability without changing edition ownership.
See [offline storage](../features/offline-storage.md) for repair, compatibility and retention.

## Airport runway details and wind components

Airport navigation properties may contain `runways[]`, each with an `id`, optional
`lengthFt`, `widthFt`, `surface`, `condition`, and `lighting`. The FAA publisher joins
`APT_RWY_END.csv` to `APT_RWY.csv` by `SITE_NO`, `SITE_TYPE_CODE`, and `RWY_ID` and
adds optional `ends[]`:

```ts
{ id: string; trueHeadingDeg?: number; magneticHeadingDeg?: number; trafficPattern?: 'left' | 'right' }
```

`TRUE_ALIGNMENT` supplies the true heading (0–360 degrees). Matching-cycle FAA CIFP
primary PG records supply `magneticHeadingDeg` (0–360 degrees), joined by airport
ICAO identifier (or its published FAA identifier when ICAO is absent) and exact
runway-end identifier. CIFP's `RW` prefix is removed; published suffixes and named
ends remain intact. Blank, non-magnetic, invalid or conflicting
CIFP bearings remain absent. This covers airports such as KSLI whose NASR true
alignment is blank. The right-hand traffic
flag maps `Y` to `right` and `N` to `left`; blank values remain absent. Unspecified runway patterns display as “Left” under the
[AIM 4-3-3 default](https://www.faa.gov/air_traffic/publications/atpubs/aim_html/chap4_section_3.html),
with a tooltip distinguishing the fallback from explicit data. Published right
patterns take precedence; the default does not apply to helipad ends (`H…`). The client accepts earlier feeds
without runway ends and expands their identifiers for the same display and wind
calculation. It does not infer traffic-pattern directions from L/R suffixes.

Map selection restores full airport properties from navigation reference data, since
MapLibre can serialize nested GeoJSON properties. Search and map clicks therefore
open the same runway data.

NavData owns runway metadata and the Runways section at the end of airport Info.
METAR contributes per-end components and notation notes using the existing
visible-airport observation cache. The reported wind remains in the Info table and
is not repeated in the Runways section.
The compact table groups each runway end’s heading, traffic pattern, and wind.
The muted heading sits on the same line as the runway identifier: published
magnetic (°M), published true (°T), then a runway-number estimate (for example
`≈040°M`). Estimated headings have an explanatory tooltip. Wind
components use text-sized SVG arrows on one line: down for headwind, up for
tailwind, and left/right for crosswind moving from right/left respectively; zero
crosswind uses a double-ended horizontal arrow. G marks gust components.
Tooltips and accessible labels preserve their meaning without a visible symbol legend. Tailwind values
retain their amber emphasis. Opening airport Info starts no separate weather fetch.
Observation time and cache status remain
visible above the airport details. Shared domain code calculates components from the
wind FROM direction and runway heading in the same north reference:

- Headwind = speed × cos(wind direction − runway heading); negative means tailwind.
- Crosswind = speed × sin(wind direction − runway heading); positive means FROM right.
- Gust components use the reported gust speed at the same reported mean direction.

Published magnetic runway headings are preferred. METAR wind is reported true;
the card converts it to magnetic using the same cycle WMM model, observation date,
and field-validity checks as the decoded METAR wind display. Model loading follows
the Info panel lifecycle. Older feeds and unavailable magnetic models retain the
true-heading/true-wind calculation when a true runway heading exists. If neither
published heading is available, the client estimates magnetic heading as runway
number × 10 (01–36, including single-digit labels and L/R/C/W/G/S/U or numeric
suffixes). These are coarse estimates, not guaranteed angular error bounds; parallel
runway numbering and magnetic drift can differ from actual alignment. Estimates
stay in the view/calculation and never overwrite the published fields. The display
marks the heading with `≈`, adds a short estimate note, and labels component
tooltips/accessibility text as approximate. Helipads, compass names and malformed
numbers do not receive estimates. A magnetic heading or estimate without a usable
model shows “Magnetic reference unavailable”; an end without any usable heading
shows “Runway heading unavailable”. The algorithm never pairs true
wind with a magnetic runway heading. Components display rounded knots, with “<1” for
small nonzero components. Calm, variable (`VRB`), missing winds, and missing headings
have explicit states. Directional variation groups are shown separately; components
use the reported mean, not the extrema. The display estimates wind components and
does not determine the active runway, closures, or aircraft limits.

A green **Best Wind** badge uses 11px text in the wider RWY column, after the
identifier and heading, vertically centered with the other row values.
Narrow panels scroll the table
horizontally to preserve readable single-line rows. Among non-helipad ends, including
legacy number-only ends, with a usable matching-reference heading/wind pair, it marks the greatest positive, unrounded sustained headwind component
from the selected airport's own METAR. Parallel or equally aligned ends share the
marker. Estimated headings participate using the same ranking and retain their
approximate labels; the badge tooltip also identifies estimated winners. Calm,
variable, unavailable winds, missing headings, and ends with only
crosswind or tailwind receive no marker. Gusts do not change the ranking; direction
variation uses the reported mean as above. Disabling METAR removes the marker with
the other wind contributions. This is a wind comparison, not an active-runway or
runway-suitability recommendation.

Sources: [FAA runway designations](https://www.faa.gov/air_traffic/publications/atpubs/aim_html/chap2_section_3.html),
[FAA CIFP](https://www.faa.gov/air_traffic/flight_info/aeronav/digital_products/cifp/),
[FAA NASR subscription](https://www.faa.gov/air_traffic/flight_info/aeronav/aero_data/NASR_Subscription/)
and [AWC METAR wind definitions](https://aviationweather.gov/help/data/#metar).
The richer fields require rebuilding and publishing the FAA `nav/` export along
with the client update; earlier published data remains compatible.

## Chart Supplement catalog

`cs/catalog.json` is a small, independently refreshed metadata feed, loaded only
when an airport's Plates tab opens or Settings prepares regional downloads.
Saved airports use the captured supplement targets from their read context.
`ChartSupplementCatalog` includes the original
book URLs, SHA-256 hashes, sizes, page counts, and airport FAA IDs mapped to exact
zero-based page indexes. Printed page labels are display metadata, never viewer
indexes. The validator rejects duplicate/unknown books, duplicate airport/page
targets, invalid hashes, and out-of-range pages. The CS validity interval must
contain the selected chart revision; it need not equal the shorter TPP interval.
Schema 3 publishes only targets backed by available regional books. Offline selections
save that target set and the matching PDF identities as one snapshot.

## Radar observations and history

`RadarCatalog` and `RadarContours` (schema version 1) describe server-prepared NOAA
MRMS/TDWR scans. Every immutable path pins station, observation time and SHA-256;
scan metadata retains the original source URL/hash and geographic bounds. Contours
carry dBZ thresholds. The catalog identifies failed station checks separately from
latest saved files. Its optional `history` array adds up to 1,200 immutable scan
references within two hours of publication, retaining schema-version-1 compatibility.
Each station/observation pair is unique within history; latest and history arrays
may reference the same file. Read-only prepared endpoints, numerical decoding,
observation-age limits, history retention, viewport demand and bounded whole-file caching are owned
by the [Radar guide](../../src/layers/weather-awc/radar/README.md).

`RadarMotionCatalog` and `RadarMotionSnapshot` (schema version 1) add independent
NOAA STI cell tracks. Catalog references pin immutable snapshot SHA-256 and size;
`availableAt` denotes collection time. Each snapshot keeps station observation
times, raw source URL/hash, cell IDs, forecast interval and current/projected
positions. Guards bound stations, tracks, coordinates, history and bytes. Motion
is never substituted across a historical gap or shown newer than the displayed
composite; [Storm motion](../../src/layers/weather-awc/radar/README.md#storm-motion)
owns selection and expiration rules.

## Off-airport landing candidates

Glide consumes delivery schema 1 (`product: glide-packages`) with independently
compressed detail blocks and published numeric overview tiles. The complete root,
including engine and record schema, is captured in `CatalogResponse.glide`; the
catalog snapshot pins saved regions without duplicating a mutable discovery file.
Regional plans enumerate inventories, dependency/local-index pages, archives,
coverage and provenance, sharing the verified whole-file cache with browsing.
Readiness validates closure membership and retained receipts, including after eviction.
The [Glide consumer contract](../../src/layers/glide/README.md#delivery-and-validation)
owns block decoding, strict bounds, tier/flag meaning, source identity and legacy
schema-4–9 compatibility. The publisher's active release must be under 5 GB;
per-block and resident-memory limits are independent of that national limit.
Route shading consumes preferred/best-effort/prepared fractions without polygon
rasterization. Exact supplied detail remains limited to calculated ownship and
selected-point ranges. Inspection retains original source-digest/record IDs and
qualification metadata for on-demand terrain-aware arrival calculation. Legacy
polygon-only feeds retain bounded browsing caches but are not regional glide packs.
