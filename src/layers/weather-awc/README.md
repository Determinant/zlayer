# AWC Weather

[Documentation](../../../docs/README.md) / Plugins / weather-awc

Map weather starts off. Saved overlays load when the [workspace opens](../../../docs/architecture/workspace-startup.md#what-loads-after-opening).
The toolbox reports preparation progress. [METAR/TAF](../metar-taf/README.md)
controls airport reports separately.

| Product | Coverage and interpretation |
| --- | --- |
| [Advisories](#advisory-ingestion-policy) | G-AIRMETs, domestic and convective SIGMETs, CWAs and freezing contours. See [geometry limits](geometry.md). |
| [PIREPs and AIREPs](pireps/README.md) | Aircraft observations, raw locations and recovered positions |
| [Progs](progs/README.md) | Regional WPC charts, NDFD coverage and global GFS pressure |
| [Radar](radar/README.md) | Current and recent NEXRAD/TDWR frames with optional storm-motion tracks |
| [Forecast grids](grids/README.md) | CONUS cloud, freezing, icing, wind and temperature. Includes preparation and offline budgets. |
| [Winds](grids/winds.md) | Vertical interpolation, barbs and [flight planning samples](grids/winds.md#route-sampling) |

[The info server](../../../tools/info-server/README.md) acquires and prepares
the shared data. The [plugin API](public.ts) supports two uses independent
of which layers the map shows.

- Routes and Ruler can request winds with the weather overlay off. Each
  supplies its own altitudes. NavLog and Weather share the departure time.
  Browsing past weather leaves flight planning on Now.
- Enabled PIREPs request [regional references](../navdata/README.md#regional-data-and-optional-integrations)
  through the bridge even with NavData disabled.

## Refresh and rendering

`controller.ts` publishes a consistent snapshot of the product data, selection
and display receipts defined in `state.ts`. `product-refresh.ts` owns advisory/Progs
restoration and product refresh demand. `clock.ts` owns expiry and app-resume
events. The plugin keeps departure expiry active across renderer failures and
map remounts. Live weather ticks require an attached map, enabled weather and
at least one active product. Hidden documents suspend timers. Enabling or
resuming reconciles the current time immediately and restores expiry scheduling. Grid interaction pauses live in
`grids/preparation-demand.ts`. A child grid publication reconfigures its peers
only when it changes the selected stop or advances Now into another hour.

Each renderer updates only when its selection, data or retry inputs change.
Display receipts leave unrelated products alone. Radar acceptance can change
storm-motion demand. Advisory selections and timeline stops reuse results
until their time, filters, catalog or altitude changes. Progress counters
cannot change a selection. Data arrivals still check the clock after mobile
suspension. Only the selected tab mounts controls. Advisory counts share
one set of accepted IDs. A closed, empty inspection skips feature scans.

Each renderer builds its own geometry and layers. Core [tracks submissions](../../core/map/source-submission.ts)
so late completions and errors cannot mark obsolete geometry as visible.
Recreate a failed source before retry. The parent `LayerScope` stops updates
before cleanup. If a child throws during disposal, the other products,
advisory resources and controller still detach.

The [October 6 benchmark](../../../docs/verification/render-preparation-2026-10-06.md)
measured JSON decoding and validation separately from MapLibre submission.
Copying parsed coordinates to a worker used extra memory and time without
shortening the larger submission pause. The experiment stayed out of production.
Checksum validation and cache publication stayed in place. The benchmark
did not establish whether large scans meet the interaction budget.

## Display and selection

The left-edge toolbox has seven core content tabs in two rows: **Advis.**,
**Progs**, **Radar**, **PIREP**, then **Cloud**, **Icing**, and **Winds**, sharing one master switch and timeline. Switching tabs or
stowing the toolbox preserves displayed weather, filters, time and altitudes.
An enabled-product dot is separate from the selected control tab. Progs and wind
barbs are independent overlays. Cloud and Icing choose one shaded field; temperature
replaces the shaded field. Icing and winds have separate altitude controls.

Use core controls, tabs, `ToolPanel`, `DetailPanel`, stowing, focus and keyboard
behavior. Product-specific layouts, discrete forecast/altitude sliders, legends and
map rendering stay in this plugin. The timeline and tabs remain above a scrolling
body. The bottom-anchored toolbox is 656px tall, capped by available map height,
so its upper edge rises by one 36px row. The master switch, product tabs,
Prev/Now/Next, forecast actions, selects, disclosures and product switches use
core's [compact controls](../../../docs/features/shared-ui.md#shared-controls)
with a 32px minimum on every device. Sliders retain their full touch targets.
The two product rows use separate core tab backgrounds with a 4px gap, matching NOTAM tabs.
Maps at most 536px tall scroll the whole toolbox. Map Display groups this plugin and
METAR/TAF under **AWC Weather** without coupling their loading or visibility.

Advisory switches distinguish G-AIRMET, non-convective SIGMET, convective SIGMET,
CWA and freezing contours. The convective switch displays **Conv. SIGMET** to fit
the compact control while retaining **Convective SIGMET** as its accessible name.
G-AIRMET also filters icing, turbulence, IFR, mountain
obscuration and wind. Unknown hazards keep their supplied names. CWA records with
a null or absent hazard use `UNK` and display **Unspecified hazard**, retaining the
original bulletin and source properties without inferring a hazard from the text.
They remain visible with the generic hazard color and inspectable until expiry.
Boundaries share opaque 2px strokes and a subtle white halo; fills use 10% opacity.
The map and legend share the hazard palette. Weather lies above terrain and below
routes and navigation at `WEATHER_LAYER_ANCHOR`, including after style recovery or remounting.
Within weather, PIREP circles sit above Progs strokes/labels, which sit above radar, which sits above other weather.
Radar sits above advisory fills/outlines, wind barbs and forecast shading, directly
below all Progs strokes and labels. Lazy loading, toggles and style recovery retain
this order regardless of which overlay becomes available first.
Progs weather shading sits below advisory outlines and wind barbs, above numeric
field shading. Its separate switch allows either or both kinds of shading.

### Timeline and departure time

The timeline contains the union of enabled G-AIRMET snapshots, SIGMET/CWA validity
boundaries, the shaded field's native times at its selected level, enabled wind
times, enabled Progs pressure/coverage forecast stops, and retained national radar observation times.
Advisory applicability must fall within 48 hours of its original source check.
This generous ingestion limit catches damaged dates; it does not change the
product's actual validity or age saved publications against today's clock.
Invalid SIGMET/CWA members retain their source evidence as validity issues;
an invalid G-AIRMET horizon rejects the package. Timeline decoration independently
caps each tick series at 512 entries, using sparser ticks only for exceptional
spans; normal hourly forecasts and five-minute radar history keep their spacing.
Radar history extends the scale before Now using five-minute spacing; its
[guide](radar/README.md#history-and-timeline) describes history selection and retention.
The horizontally scrollable forecast scale
keeps at least 11px per hour, with hourly ticks and date headers, including across
the seven-day Progs horizon. UTC labels appear every four hours and at the selected
hour, with nearby labels omitted to leave the selection readable. The heading and
accessible slider value retain the full selected time. Marks occupy actual time positions, stacking product colors when they
coincide. Inactive products contribute no stops; hourly ruler ticks do not invent
forecasts. Dragging the scale pans without changing the weather selection; dragging
the native handle, tapping its track, Prev/Next and arrow keys use the native stops.
Selection and resize reveal the handle by scrolling only the scale. Refreshes and
clock ticks preserve manual browsing. The 16px handle stays above the product marks,
with its 44px touch target and 32px Prev/Now/Next buttons.

Now follows the wall clock, including source/grid publications, explicit Now actions,
and visibility, page restoration or window-focus events after mobile suspension.
Refreshing the clock does not change source-check or chart-validity timestamps.
Selection retains absolute time across tab/field changes, even if a new field has
no coverage there. An unavailable pinned
time gets no invented tick. Next skips elapsed forecast stops; enabled radar adds
retained observation stops before Now. Now remains a separate action and, with
radar history, a stop between observations and forecasts.

NavLog's **ETD** button opens a [departure picker](../routes/profile.md) in
device-local time with a UTC option. Switching clocks only changes the display.
**Apply** sends the corresponding UTC instant to Weather. **Now** in the picker
immediately restores the live clock. Scheduled departures may lie between
published stops or outside current coverage. They do not add source ticks or
get rounded to an hour. Route U/V samples
interpolate between enclosing forecast times, while map/advisory products retain
their own frame-selection rules and explicit source times. Past ETD input is
rejected. A scheduled departure survives catalog and overlay changes, then returns to
Now when it elapses, including with overlays off or after app suspension.
Only future timeline selections set a flight departure. A pinned frame that
has elapsed or a historical radar observation stays selected on the map while
NavLog and the ruler use Now.

G-AIRMET uses the last 0/3/6/9/12-hour snapshot at or before selection, within its
package and less than one three-hour cadence old. It never shows a future snapshot
or carries polygons past the last one. The actual snapshot time remains explicit;
this depiction does not assert validity between snapshots. SIGMET/CWA use
`validFrom <= selection < validTo`, including expiry while offline. Source issue
times never stand in for validity. Successful empty frames remain selectable.
Grid selection, loading, progress and recovery follow the [grid contract](grids/README.md#time-recovery-and-budgets).

### Point inspection

Right-click/long-press offers **Inspect weather** for available data. It opens core's
Weather Details panel with numeric values and all overlapping advisories; ordinary
clicks retain navigation/route/ruler behavior. Stowing the toolbox preserves both
inspection and weather. Explicit inspection reopens details, while source updates
preserve their stowed state. Preference changes, including Cloud/Icing forecast
dropdowns, preserve the inspected location and the details panel's open or stowed
state. Open details update for the chosen field once matching data is displayed;
closed details stay closed. Turning off AWC weather clears the inspection.
The point forecast groups matching provider/run/time metadata and keeps different
sources and altitudes explicit. **Change** beside a
wind/icing altitude opens its control without changing the inspected point or time.

Advisory cards lead with hazard, product/identifier, office, altitude and validity;
issue time appears only when supplied. Full source text remains expandable. Numeric
G-AIRMET heights are hundreds of feet, SIGMET/CWA heights are feet. Preserve bulletin
TOPS TO/ABV/BLW qualifiers rather than inventing exact numeric upper bounds. G-AIRMET
severity text and numeric SIGMET severity have different source meanings. Expired
selected bulletins remain readable and labeled until selection or the feed changes.

## Acquisition, freshness and persistence

`source.ts` normalizes advisories on the server. The shared guard in
`packages/contracts/src/awc-weather.ts` validates snapshots and explicit coverage. G-AIRMET uses
one complete [AWC bulk cache](https://aviationweather.gov/data/cache/gairmets.cache.xml.gz)
for all 0/3/6/9/12-hour leads. TANGO, ZULU and SIERRA can update independently;
the [October 21 capture](../../../test/fixtures/gairmet-cycle-overlap-2026-10-21/provenance.json)
contains 161 valid records across two cycles. The canonical
`/info-server/api/weather/advisories/gairmet-v3.json` endpoint uses schema 3 for overlaps,
with sorted `cycleTimes` and the union of each cycle's five `frameTimes`.
Every member retains its actual `forecastHour`, `validFrom` and original XML.
Selection follows the preceding frame independently within each cycle's horizon.
Single-cycle publications retain schema 1 (complete) or schema 2 (partial).
The legacy `/gairmet.json` endpoint projects the newest cycle and explicitly
accounts for every other record as an issue with original evidence. Its coverage
is incomplete during overlap; it must not be used to qualify canonical feed health.
Older clients remain able to read it. The app requests v3 through the gateway;
custom endpoints retain their existing path. Separate cache keys preserve rollback
compatibility, and restart can seed the canonical key from validated legacy bytes
without changing their original check time or contacting AWC.

The bounded gzip/XML adapter rejects DTDs, incomplete envelopes and count mismatches.
Malformed individual members become explicit issues with the rejected field/rule;
valid neighbors still publish. Source-check time is capped by HTTP Last-Modified;
a missing, future or ten-minute-old publication cannot become fresh because an
intermediary returned HTTP 200. All records retain `sourceProperties.sourceXml`,
or that same evidence in an issue. Complete bulk envelopes permit up to 2,000
members, bounded by 4 MiB compressed, 8 MiB expanded XML and the existing output
byte limits. The normalizer accepts overlapping cycles only from the atomic bulk
path; separately queried frames retain the consistency check.
XML coordinates accept equivalent finite decimal and exponent spellings, including
leading signs and decimal points, as allowed by the
[AWC schema's float fields](https://aviationweather.gov/data/schema/gairmet2_0.xsd).
Original XML text stays in the evidence. Nonfinite values, malformed numbers and
the geographic bounds below remain rejected.
FZLVL isolines remain lines even when the XML calls a closed contour an area;
M_FZLVL remains an area. Foot-based XML heights become the existing hundreds-foot
source fields, retaining the original surface/missing encodings as evidence.
The [captured bulk/GeoJSON comparison](../../../test/fixtures/gairmet-bulk-2026-10-09/README.md)
covers every record and forecast hour, including those representation differences.
Unknown member geometry remains an explicit issue. Transfer-limit flags, malformed
collection envelopes and query results at the conservative 400-record ceiling reject
a replacement. Empty GeoJSON collections
are successful; a missing advisory document is not an empty snapshot.

The server checks G-AIRMET's minute-updated bulk file at most once per minute after
success, independently of readers. Failed checks retry after at least 30 seconds
and obey upstream backoff. The last complete normalized package remains readable
for the existing ten-minute freshness window, including across restart, with its
original timestamp. Failed refreshes remain errors in health and fail the strict
release probe; retention does not mark them successful. At the age limit the
package stops being available. Older publication times or a regressing cycle for
an issuer still present in the new observation cannot replace a newer retained package. One issuer advancing
does not discredit another issuer still on its earlier cycle. SIGMET/CWA retain
their existing refresh cadence and 60-second server delivery lifetime.

Member interpretation is separate from envelope completeness. Unsupported geometry,
bad interval validity or malformed fields become source issues while valid neighbors
publish. Single-cycle complete snapshots use schema 1; partial snapshots use schema 2 with
nonempty issues, so old clients cannot treat them as complete. Schema 3 uses the
same explicit issues for overlapping cycles. Enabled partial
families show **Coverage incomplete** outside the collapsed status disclosure;
the disclosure lists unavailable entries and their raw evidence. Oversized evidence
is explicitly labeled as an excerpt. All-invalid is partial, never a successful
empty result. Recovery replaces the complete family and clears its issues.

`source-geometry.ts` prepares fill and outline together from validated source paths,
preserving polygon holes and disconnected pieces when splitting at the date line.
The [geometry guide](geometry.md) owns shared longitude conventions, accuracy
boundaries and generated regression obligations across weather products.
Declared polygon rings may omit the repeated first coordinate: preparation appends
that supplied coordinate before topology validation, with the same edge and aggregate
10,000-coordinate limits. It does not close line geometry, snap nearby endpoints,
reorder vertices, or invent locations. Fewer than three distinct corners, zero area,
ambiguous closing edges and invalid topology still become source issues. Each ring unwraps independently;
each hole must have exactly one longitude-world placement contained by its exterior.
Full-area containment rejects holes crossing a concave exterior, and intersecting
or nested holes are unsupported. Empty, crossing or retraced rings are rejected
when canonicalization would change their cyclic sequence of boundary turns instead
of silently repairing them. A short reversed edge cannot hide inside a perimeter
comparison tolerance; duplicate and forward-collinear vertices remain equivalent.
Starting vertex, winding and equivalent longitude
worlds cannot change the covered area. Uncontained or empty holes become explicit
source issues instead of being silently discarded by clipping. It bounds source longitudes to
±540°, latitudes to ±90° and geometry to 10,000 points; ambiguous 180° edges remain
unsupported. Canonical wire geometry stays within ±180°, and changed records retain
their original geometry JSON. Every source line component must contain distinct
geographic positions after unwrapping; an all-duplicate component cannot disappear
from a multipart feature and leave apparently complete coverage.

### G-AIRMET coverage and server health

A rejected polygon stays off the map. [Server health](../../../tools/info-server/weather.md#advisories)
can report partial coverage as a warning when at least one record was accepted
and **every** unresolved record is a [verified crossing in the original XML](geometry.md#fidelity-and-limits).
Missing, stale or ambiguous coverage still blocks readiness. The diagnostic
samples can identify the hazard, forecast hour, valid time and crossing edges.
The server checks every issue even when the sample list is shorter.

The [October 21 TANGO 2W capture](../../../test/fixtures/gairmet-crossing-2026-10-21.json)
contains a crossing between boundary edges 5 and 7 in both bulk-derived XML evidence
and an independently retrieved AWC GeoJSON frame. The source points agree exactly;
neither representation supplies a corrected boundary. It remains an explicit issue.
Automatic union, vertex reordering or dropping a lobe would choose an interpretation
without source authority. Geometry issues carry optional bounded `geometryError`
text with the rejected rule, also exposed in health `issueSamples[].rule` after
restart. A bounded diagnostic may identify crossing edge numbers; its absence does
not establish simple topology. Unexpected geometry-library exceptions fail preparation
as `processing-failed`, preserve the previous publication at its original time and
do not quarantine valid source bytes or publish false source-geometry issues.

### CWA and SIGMET source cases

The [October 8 capture](../../../test/fixtures/cwa-dateline-2026-10-08.json)
contains seven CWAs including Anchorage 103 with longitudes below −180°.
`weather-advisory-source.test.ts` verifies all seven publish, the Alaska boundary
does not span the world, wide and date-line polygon holes survive changes of ring
representation, and malformed neighbors remain
accounted for. `advisory-text.ts` owns display labels independently of source preparation.
The [October 9 Anchorage 202 capture](../../../test/fixtures/cwa-open-ring-2026-10-09.json)
records a four-corner polygon without a repeated closing point. Its raw geometry,
properties and bulletin remain unchanged as evidence; the canonical fill and outline
both include the completed closing edge. Source and HTTP regressions cover recovery,
holes, disconnected polygons, date-line closing edges and unchanged strict wire guards.
Transformed polygons publish their original boundary as separate canonical lines;
the map draws that `outlineGeometry` while using clipped polygons for fill and
picking. Closing edges introduced by clipping must not appear as source boundaries.
Both outputs derive from the same closed source rings before clipping, so a normalized
outline cannot omit an edge that is present in the filled advisory.

The September 24, 2026 [CWA regression fixture](../../../test/fixtures/awc-cwa-null-hazard.json)
preserves the [17:54 UTC AWC response](https://aviationweather.gov/api/data/cwa?format=geojson&date=2026-09-24T17%3A54%3A00Z):
Houston CWA 103 has `hazard: null` alongside a classified Kansas City advisory.
It verifies complete-family delivery, source preservation and exclusive expiry.
Malformed hazard types, blank hazard strings and invalid interval validity become
explicit source issues.

`source-hazard.ts` separates optional classification metadata from required
identity, validity and geometry. CWA's absent/null hazard remains `UNK`; G-AIRMET
still requires its structured hazard because that selects hazard groups and
freezing contours. Domestic SIGMET can resolve absent/null metadata from its
ordered native header, following [NWSI 10-811](https://www.weather.gov/media/directives/010_pdfs/pd01008011curr.pdf)
(sections 6.1/6.2 and appendices A/B). The bounded line parser reads the WMO header,
optional AWIPS/office lines, numbered bulletin heading and validity before the
body. It never searches body or outlook prose for a category. It requires one
active bulletin, agreement with the source issuer/series, and an effective interval
contained within the printed bulletin interval. AWC may shorten that interval
when replacing a notice; it may not extend it or borrow a same-number notice from
another day. UTC midnight, month and year rollover are resolved against the
supplied interval. Parsing is bounded to 100,000 characters, 2,048 lines and 4,096
characters per line.

Normal publication periods are evidence for recovering a **missing** category,
not a substitute for comparing the actual source fields. The
[NWS directive](https://www.weather.gov/media/directives/010_pdfs/pd01008011curr.pdf)
describes two-hour convective and four-hour domestic non-convective periods;
[SCN 26-85](https://forecast.weather.gov/product.php?format=txt&glossary=0&issuedby=WSH&product=PNS&site=NWS&version=14)
announces a one-hour convective period beginning December 1, 2026. Neither is
authority to rewrite a supplied end time or call agreeing fields contradictory.

The [October 17 captured SIGMETs](../../../test/fixtures/sigmet-duration-2026-10-17.json)
contain explicit `CONVECTIVE` metadata and matching three-hour structured/printed
intervals. Such atypical periods require a complete header, agreeing issuer,
number and supplied category, and structured start/end equal to the **entire**
printed interval. Admission is bounded to six hours, a project ingestion ceiling
covering the longest SIGMET period, not a claim that a three-hour domestic
convective bulletin conforms to normal issuance guidance. No missing-category
inference or clipped atypical interval qualifies through this path. Recognized
time contradictions remain `validity-conflict`; coherent periods lacking this
proof remain `unsupported-bulletin` issues.

Qualified atypical records retain `classification.sourceDurationMs`, the exact
source interval, original properties and bulletin. Health exposes the committed
`sourceDurationAnomalies` count and a `source-duration-anomaly` warning; it does
not discard interpretable source coverage or conceal stale/failed/partial sources.
The annotation grants no freshness, adds no duration and makes no operational
applicability judgment. Legacy records without it remain readable. Regression
coverage in `weather-advisory-duration.test.ts` checks the captured cases, both
SIGMET categories, inference boundaries, calendar rollover, real contradictions,
HTTP publication, diagnostic warnings and restart without freshening source time.

A proven convective header yields `CONVECTIVE`, preserving the existing map toggle
and old-client contract. A proven non-convective header yields `UNK` when its hazard
is missing: it remains inspectable under SIGMET with **Unspecified hazard**. Present
metadata must agree with a recognized header's category; conflicts remain issues.
Unsupported grammar cannot recover a missing category, but usable supplied
metadata does not depend on complete parser support. Recognized header prefixes
still constrain issuer and category even when a later line is unsupported;
cancellation/control messages and multiple active bulletins remain blocking.
Malformed metadata cannot be overridden with text. Validity and geometry guards
still run independently; calendar overflow is rejected rather than silently shifted
by `Date.parse`.
Source properties and bulletin content remain available unchanged in the raw
properties; display text only trims surrounding whitespace. Derived hazard joins
prepared geometry in content identity so changed interpretation cannot reuse a
stale rendering receipt.

The [October 10 capture](../../../test/fixtures/sigmet-classification-2026-10-10.json)
retains both the missing-hazard KKCI 6C bulletin and a prior cycle containing a
non-convective SIGMET whose effective expiry precedes its printed expiry.
`weather-advisory-hazard.test.ts` checks every captured record, missing/invalid/
conflicting classification, header identity, bounded parsing and calendar rollover.
HTTP regressions verify publication, restart, real conflicts and recovery without
freshening source time; the advisory browser test verifies the convective toggle,
label, and inspectable bulletin.

### Advisory ingestion policy

Acquisition completeness, usable record coverage and interpretation support are
separate decisions. The adapter normalizes equivalent source representations before
the strict shared wire guard runs; parser support is not itself source validity.

| Input condition | Publication policy |
| --- | --- |
| Complete collection with no active records | Publish an explicit empty replacement; withdraw the old records. |
| Unknown fields, equivalent UTC offsets, whitespace, optional descriptive metadata | Preserve source evidence and existing applicability; do not require a release for harmless variation. |
| Missing hazard metadata | Apply the product rule: CWA may be unspecified, domestic SIGMET needs header proof, G-AIRMET needs structured classification. |
| Unsupported SIGMET header grammar with usable metadata | Retain the metadata classification and record the unsupported interpretation; known contradictions still block. |
| Invalid geometry, malformed required fields or contradictory evidence | Retain an issue with evidence; publish independent valid neighbors as partial coverage. |
| Truncated envelope, missing forecast frame or inconsistent G-AIRMET clock | Reject the replacement and retain the previous publication with the failed refresh visible. |

Each newly normalized advisory records `classification.basis` as `metadata`,
`bulletin`, or `unspecified`. SIGMET also records `classification.bulletin` as
`matched` or `unsupported`. Classification issues carry a typed `detail`, so
operator diagnostics distinguish unsupported syntax from actual identity, validity
or category conflicts. Older saved records without these additive fields are
counted as legacy rather than retrospectively claiming proof. Readiness continues
to depend on freshness and actual unresolved coverage, not on whether optional
metadata needed recovery.

Run `npm run test:info:advisories` for ingestion/recovery checks without browser or
PWA lifecycle/rendering verification. The same
tests run through `npm test` in CI. `weather-advisory-policy.test.ts` exhausts
combinations of equivalent timestamps, whitespace/line endings, field/record order,
unknown fields and missing descriptive metadata across CWA, G-AIRMET and both
SIGMET categories. Its policy matrix also injects missing/novel/malformed hazards,
unsupported syntax, contradictions and independent bad records. These invariants
complement the captured corpus and geometry invariance tests; a new incident
should extend the relevant rule and these matrices, not add an identifier-specific
exception. HTTP tests verify that provenance and diagnostic causes follow the
committed snapshot through restoration, failure and recovery without freshening it.

The browser reads normalized advisory snapshots, serially refreshing enabled families every
five minutes after completion while mounted, visible and online. Each request has
a 30-second timeout and 4 MiB decoded JSON bound. One failed family leaves others
usable. Whole successful snapshots replace their family, including withdrawals
and empty results; there is no bulletin-history archive or synthesized cancellation
feed. Before saving or showing a replacement, the client checks its upstream
`checkedAt` against the last accepted time for that endpoint and family and
the compatible saved snapshot. An older publication fails the refresh and
preserves the previous data, even if the response is empty. After clock rollback
a previous timestamp more than one minute in the future cannot block recovery.
Detaching stops acquisition. Style recovery preserves controller state.
Radar, storm motion, global pressure and advisories share the inline snapshot
checks in `publication.ts`. A future saved check beyond the one-minute
tolerance is ignored. Grid and global pressure catalogs also reject a regression
in the model cycle. Surface charts compare the leading valid time and shared
cycles so a shorter horizon can still replace an earlier publication.

Controller dependencies are named by product. `selection.ts` owns pure advisory
filtering and timeline reconciliation; renderer status updates do not change the
weather clock or selection. Source updates and clock events explicitly call
`reconcileAndPublish` with the current wall clock. `catalog-refresh.ts` shares catalog polling/cancellation for radar, storm
motion and Progs coverage. Detaching clears loading flags before destroying the
schedulers. Product retry counters isolate Progs from numeric fields, and grid
catalog retries use the shared scheduler's failure interval.

Advisory counts include only IDs accepted by the map source. Pending submissions
hide the preceding geometry. Source errors hide all advisory geometry and expose
**Retry advisories**; retry or a successful source refresh recreates the failed
source even when bulletin IDs are unchanged. Recovery preserves the wind, radar,
Progs and navigation layer order, and late completions cannot revive old output.

Source-check, issue and valid times remain distinct. Cache hits cannot advance the
source check. Errors, restored-only snapshots, clock rollback and checks older than
ten minutes show cached/unverified state. Offline data keeps its original times.
The service worker bypasses `/info-server/api/weather/` and `cache: no-store` requests so a
failed live check cannot silently become a successful cached response.

Core storage slots retain the last validated snapshot for each advisory family,
three forecast catalogs, Progs chart/coverage/global-pressure pointers, and radar/motion catalogs.
Each record is capped at 4 MiB of UTF-16 text, subject to browser quota; individual
catalog contracts impose smaller bounds. The [Progs guide](progs/README.md) describes
its larger, server-smoothed chart files and compatibility with former inline snapshots.
All carry endpoint identity;
explicit archived feeds restore only their own snapshots. Recognized former
same-origin snapshot identities can restore offline without claiming a fresh check.
Oversized/corrupt records are ignored, and optional save failure preserves live data.
Core also owns forecast file storage; the [grid guide](grids/README.md#time-recovery-and-budgets)
specifies the shared limits. Full local reset includes all weather storage. Regional
chart downloads do not imply weather coverage.

Saved advisory/radar metadata is restored when Weather is first enabled, rather
than while the workspace constructs disabled plugins. Grid catalogs restore once
per requested forecast family; Progs restoration starts when Progs is enabled.
This keeps disabled products out of startup storage/parsing work while preserving
cached-first offline activation and each product's independent freshness clock.
See [forecast download scope](grids/README.md#forecast-download-scope) for the
optional selected-and-adjacent-hours setting.

## Development and production delivery

Weather requests use `/info-server/api/weather/` on the app origin. Saved
catalogs and files keep their original `/api/weather/` keys. Only the
[network request](../../core/data/info-server.ts) changes, so an upgrade on
the same origin can still open previously downloaded weather.

`npm run dev` forwards requests to `https://zlayer.fly` by default. Production
uses an HTTPS reverse proxy to reach the info service. Direct AWC/NOAA proxy
routes are retired. Older apps must update for the native-pressure wind API.

The server normalizes advisories and prepares native HRRR/IFI fields once through
its shared cache. The PWA validates, interpolates wind altitude, renders, inspects
and saves offline using core APIs. Catalogs are published only after every listed artifact is saved. HTTP forecast
reads never acquire sources or run conversion. Feed overrides remain
for archived data and fixtures. See [local development](../../../docs/development/local-development.md#data-and-proxies)
and the [server deployment guide](../../../tools/info-server/deployment.md).

The dated JSON artifacts under [`validation/`](validation/) retain source-access
research, independent GRIB values, horizon samples and earlier encoding/timeline/
rendering measurements. Their source identities and scope describe those earlier
implementations; the guides above own current delivery and rendering contracts.
