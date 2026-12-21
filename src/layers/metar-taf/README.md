# METAR and TAF weather

[Documentation](../../../docs/README.md) / Plugins / metar-taf

Airport data and visibility arrive through Navigation’s optional public API using the
[core plugin bridge](../../../docs/architecture/layer-plugins.md#inter-plugin-communication).
Provider removal clears airport demand; re-enabling reconnects to current airport data.

This plugin owns report clients and caches, station selection, airport weather
panels, runway wind components and METAR map rendering. Its registered plugin ID
is `metar`; it can be enabled or disabled independently of navigation. Forecasts and
observations keep separate meanings, freshness and demand even when shown in the
same airport card.

The independent [AWC Weather plugin](../weather-awc/README.md) owns advisory
polygons and the forecast timeline. Map Display groups the METAR and advisory
switches under one **AWC Weather** heading, while each plugin retains its own
visibility, loading and cache ownership. The advisory toolbox lives in the left
tab above Terrain; enabling advisories does not enable airport reports or change
their clocks. Unimplemented catalog weather products are not shown as controls.

**METAR/TAF** starts map and restored airport requests when the
[workspace opens](../../../docs/architecture/workspace-startup.md#what-loads-after-opening).
The map control and report cards show their own loading, cached, ready or
unavailable state. Stowing or unmounting a card releases its demand.

Navigation contributes airport data and visibility to map weather when available.
Without navigation enabled, weather stays enabled but has no airport map demand or
Info panel to enrich. Enabling either plugin does not enable the other. Disabling
weather removes METAR, TAF, and runway wind from airport Info, stops their requests
and refresh timers, and leaves airport/runway metadata available. Cached reports
remain available when weather is re-enabled, but are not shown while disabled.

## Demand, refresh and recovery

The shared [observation scheduler](../../../docs/architecture/layer-plugins.md#demand-and-freshness)
debounces changed demand, serializes refreshes and cancels obsolete work. METAR
refreshes one minute after the previous refresh completes; TAF uses five minutes.
Airport cards use zero demand debounce; map demand uses the default 250 ms.

`metar-taf/airport-weather.tsx` composes two instances of `station-weather.tsx`,
which owns selection, the station dropdown, refresh and cleanup. `nearby-stations.ts`
selects the closest reference stations independently of report state and supplies
display freshness checks.
Station selectors use core's [compact fields](../../../docs/features/shared-ui.md#shared-controls),
including shared focus styling and touch text sizing. Compact report formatting
remains plugin-owned. The METAR and TAF report views remain separate, as do their clients' validation,
request formats, retry policies and cache keys through core-managed slots (`zlayer-plugin:metar:metars` and
`zlayer-plugin:metar:tafs`). The former `zlayers.metars.v1` and `zlayers.tafs.v1`
slots are read when the new slot is absent; new cache writes stay in the plugin scope.
Selections and refresh timers remain independent. Display-age timers pause while
the document is hidden and reconcile immediately on resume. Station selection is
memoized by airport location and reference catalog, without scanning report caches.
The METAR map identity and saved
visibility setting remain `metar`; the directory name describes the module's scope.

An airport with unstowed details draws its weather circle in the shared selected-symbol
band, retaining the current category color. The focus layers share the METAR source
and its visibility/suppression lifetime, so refreshes, expiry, failures and disabling
cannot leave a stale foreground weather circle. A selected nearby navaid rises above
ordinary weather circles. See the [map stack](../../../docs/architecture/overview.md#map-rendering-stack).

Map METAR demand comes from rendered airport circles. Loading national airport references
for search does **not** fetch METAR for every airport. Manual camera movement pauses
requests until movement settles, while retaining the last settled station scope,
weather count and observation time for presentation. This keeps the flight-category
legend visible through GPS follow/track-up animations and manual pans. Once settled,
the rendered circles determine the new scope, including clearing it for an empty
view; requests resume even if the stations are unchanged. Automatic GPS follow
keeps the last settled scope active so repeated animations cannot abort slow
requests indefinitely; the next settled view still replaces obsolete station demand.
Airport visibility, the METAR toggle, document visibility, and
network availability control whether map requests run. Map METARs use gateway AWC
latest-report queries containing up to 100 station IDs, with two batches in flight, a 20-second
timeout and one retry for transient failures. For example, 250 demanded airports
need three requests, not 250 station lookups. Nearby station membership comes from
the reference catalog. Cached station checks avoid repeat requests
when revisiting a view. Queries omit `hours`: requesting two hours of history
downloads redundant observations and can reach AWC's 400-report limit in dense
views. The two-hour map-color age limit remains independent of acquisition.
Viewers share the server's [index of current reports](../../../tools/info-server/weather.md#reports-and-stations).
Overlapping map/card station demand joins pending batches;
one consumer cancelling does not abort another, and the last consumer cancels
its work. The client admits at most two station batches across all consumers.
Freshness publishes per batch, but changed observations persist together when a
refresh settles. Unchanged observations retain their content identity and do not
rewrite storage. A change in display freshness can rebuild the map source without
changing the saved report; same-time corrections still replace report content.
TAF also preserves identical report objects and writes its bounded saved cache only
when report content or retained membership changes. Successful check times still
advance independently and are not persisted as fresh source checks.
The map legend shows the absolute UTC observation timestamp, so unchanged or
offline reports cannot leave a frozen relative-age label.

While the weather plugin is loaded, an open airport Info card adds independent
METAR and TAF demand through
`metar-taf/station-weather.tsx`, even when map weather or Airports is hidden.
Each card computes at most five station choices within an inclusive 50 NM radius
from the shared AWC station reference, filtered separately by its METAR/TAF service
flags and sorted by great-circle distance then station ID. An eligible local
station has zero distance and counts toward the five-station limit. The choices
and initial selection are available before report requests finish and never depend
on cached report contents, response order, missing data, cancellation, expiry or
refresh failures.
The reference is shared with Navigation's map/search catalog; a compatible US
station extension supplies domestic weather references without replacing FAA map
features. Reference loading/failure is distinct from report loading/failure.
Deploy the info-server extension before this PWA: older catalogs remain readable
but cannot supply US nearby choices. Existing PWAs retain their international map
projection when receiving the extended catalog.

Each product requests its fixed station list in one ID batch while the card is
online and visible, on its own cadence. METAR shares station demand with the map;
TAF reuses successful checks and coalesces identical normalized batches. Selecting
another option reads the same cache immediately and does not restart the timer or
fetch another report. Closing, stowing, changing airport, or opening Plates
cancels card demand without stopping independent map demand. Stowing preserves
manual choices; reopening reads current cache state. Nearby reports are labeled
with their source and never substitute for the selected airport's map category
or runway wind.

Latest-known observations survive viewport changes and map remounts; browser storage
restores up to 5,000 stations across page loads. Observation time and successful-check
time remain separate. Empty or failed refreshes retain the previous observation and
expose its cached status in airport details. A valid observation replaces a
future-dated cached report even if its timestamp is earlier; response batches use
the same preference. TAF also prefers a non-future issue timestamp over a future-dated saved or batched
report, while preserving issue/amendment ordering among usable reports. Forecast
validity may legitimately begin in the future. Card labels and activity status
share each report type’s freshness calculation: checks older than 90 seconds for
METAR or five minutes for TAF, and future check timestamps, are cached/unverified.
Both weather clients treat negative cache age after a clock
rollback as eligible for refresh. Requests use `cache: 'no-store'` so the
service worker cannot turn a failed refresh into a successful cached response. The
product owns that fallback and its labeling.
Details show UTC observation time, age and the last successful check. These are
latest-known observations, not a weather-history archive.

METAR owns a separate `metar-airports` GeoJSON source above static navigation.
Refreshing weather does not resubmit the national navigation source. Category
colors require a usable observation no more than two hours old. Older, future-dated,
undated or NIL reports render gray. Display freshness preserves the saved report
and its original category; stale local observations remain available in details.
A failed source check alone does not remove the color
of a still-current observation. A 30-second display clock checks age even when
stationary or offline and rebuilds the source only when freshness changes. It pauses
when categories, Airports or the document are hidden and reconciles on return.
Circles also remain gray when categories are disabled; hiding Airports hides both sets of
circles. While Airports is hidden, card updates refresh the shared cache without
rebuilding the hidden map source; showing Airports submits the latest data once.
Shared airport identity ties circles, search, routes, and details together.

Weather circles and labels share Navigation's
[adaptive airport density](../navigation/README.md#interaction-efficiency), including
overview zooms. The hierarchy uses the complete airport reference, not the subset
with cached reports: obtaining weather cannot promote a hidden airport, and sparse
countries follow the same rule as dense US regions. Zooming changes filters without
rebuilding the projection or resubmitting navigation geometry.

Weather station queries respond to camera, style, resize and airport-source
changes, including late tiles. Status-only updates and visibility changes avoid
redundant GeoJSON writes. Cached input identities do not retain another joined
collection.

Map-source processing errors hide the weather source and invalidate visual reuse,
including errors emitted before `setData` resolves. One retry follows after
100 ms; later display/input/environment demand can retry again. Recovery rejoins
the retained airport/report inputs without downloading reports or keeping a
second joined collection. Clears and category-disabled replacements stay hidden
through repeat callbacks until acceptance. Accepted empty sources remain hidden;
accepted gray replacements follow current Airports visibility. Teardown cancels
pending retries and completions.

Airport runway metadata belongs to navigation. The METAR product contributes wind
components to the runway panel, using the selected airport's own observation from
the shared METAR cache. Renderer-independent component calculations live in the
domain package; the runway component adds no request loop beyond map/card demand.

## Memory and persistence bounds

Both clients consume at most 4 MiB of decoded JSON per response through core's
bounded reader, including endpoint overrides. HTTP 204, source-check timestamps,
timeouts and shared cancellation retain their existing meanings. Every report is
limited to a 128 KiB admission weight and 32 nesting levels, including preserved
upstream fields. Weights account for strings/JSON escaping, array members and
object overhead without first serializing the report; they are policy estimates,
not exact browser heap measurements. Accepted object weights are weakly cached.

Retained report weights are capped at 16 MiB for METAR and 4 MiB for TAF, alongside
the 5,000/200 station limits. A replacement that exceeds a bound fails visibly and
preserves the previous valid report and source check. Byte pressure does not evict
another station that an active consumer may need. A saturated cache can therefore
reject new reports until smaller replacements or ordinary count eviction release
capacity; this deliberately favors explicit unavailable state over silent loss of
accepted reports. Refreshes remain retryable and cached reports keep their times.
Station batches stage their selected reports and
final aggregate weight before changing live entries. Admission failure retains
every previous report and successful source check; smaller replacements can
release capacity within the same successful batch.

Optional saved records have a 2 MiB UTF-16 ceiling, checked before restore parsing.
Before serialization, each client selects complete recent reports within that
ceiling; it never truncates report text or copies the entire live cache to another
worker. Storage denial keeps one dirty state and defers retries for five minutes,
doubling to at most one hour after repeated failures. Refresh-driven retries save
the latest state; clock rollback allows recovery. There are no retry timers or
queued JSON snapshots. These limits cover report ownership, not renderer copies
or the transient bounded response parse.

## Source access and report presentation

Blank `VITE_ZLAYERS_METAR_URL` and `VITE_ZLAYERS_TAF_URL` use the same-origin
`/info-server/api/weather/metars.geojson` and `/info-server/api/weather/tafs.json` routes. The
[TypeScript info server](../../../tools/info-server/README.md) fetches each
global AWC XML cache once per minute. Map and card requests select exact
station IDs from the latest validated index. The gateway preserves the coded
text and adapts the decoded fields to the existing GeoJSON and JSON contracts.
Clients still validate and normalize reports before display.

The same reports and category rules apply to international airports. Navigation's
[AWC station catalog](../navigation/README.md#international-airport-weather-stations)
supplies global map/search points without requiring a US chart download. METARs
join by exact ICAO identifier; no nearby report colors another airport's pin.
Catalog loading is shared and infrequent, while visible pins and selected cards
retain the existing bounded station batches and report refresh cadence.

Gateway responses carry `X-Weather-Checked-At` for the acquisition of the
current file and `X-Weather-Published-At` for its publication. Cache hits,
unchanged files and failed updates preserve both. The browser's attempt time
remains separate. Saved reports retain their cached or error state on failure.

METAR batches up to 100 stations with
two requests in flight, latest reports and one-minute demand cadence; TAF
refreshes the card's station list every five minutes. Both fetch explicit station
IDs and retain station caches; no area-query cache or report-driven discovery remains.
Explicit report URLs must implement the same AWC contracts.

AWC supplies complete coded reports and station references. The retired NWS/GIS
adapters had different publication delays and incomplete nearby TAF discovery;
raw-less sensor updates cannot replace a coded METAR. Such legacy sensor caches
are ignored on restore. Coded saved reports retain original labels until refreshed.

### Report presentation and nearby weather

Raw METAR text uses the selected report's flight-category color, sharing TAF's
palette: green VFR, blue MVFR, red IFR and magenta LIFR. Unknown categories retain
neutral text; cached and nearby reports use their own observation's category.
Derived METAR and TAF categories share visibility-bound handling: `M1` remains
below 1 SM, and `P5`/`5+` remain above 5 SM at category boundaries. Reported
distances keep their original bound for presentation; supplied METAR categories
remain authoritative. METAR category derivation uses the same parsed distance as
the visibility display, including numeric strings such as `.5`, `1.` and `1e0`.
TAF retains its stricter decoded-visibility validation before applying shared bounds.
Visibility must consume the complete supplied field; negative values, contradictory
bounds, extra tokens and improper fractions remain unavailable. For example,
`11/2` may have lost a space and is not interpreted as 5.5 SM. Both visibility and
ceiling must be known to derive VFR; a known restrictive element still establishes
a restriction when the other is missing. Supplied METAR categories keep precedence.
The two rows above the raw text show Wind / Visibility, then Ceiling / Altimeter;
there is no separate flight-category field. Missing values retain their grid slots.
Altimeter settings come from the coded observation body before trends, `RMK` or
the report terminator, preserving the
reported unit: `A2992` displays as `29.92 inHg`, and `Q1013` as `1013 hPa`.
Missing or malformed pressure groups display “Unavailable”; sea-level pressure in
remarks is not substituted. See the [AWC METAR guide](https://aviationweather.gov/help/data/#metars)
and [Met Office decoding guide](https://docs.mavis.metoffice.gov.uk/guidance/metar-decode/).

Decoded METAR wind shows magnetic/true FROM bearings separated by a slash, followed
by speed and gusts, for example `327°M/340°T 6 kt`. The shared WMM2025 model uses
the selected report station's coordinates, observation time and zero ellipsoid
height, including for nearby and cached reports. Missing or out-of-validity model
data, or weak/polar fields, show the missing-value symbol (`U+2014`) for magnetic
direction while retaining true direction. Calm, variable and unavailable directions
retain their existing labels; the raw report stays unchanged. Runway components
prefer published magnetic runway headings paired with wind converted by this same
model. True runway/true wind pairs
remain a fallback for older feeds or unavailable models. With neither published
heading, numbered runway ends use an approximate magnetic heading (number × 10),
including older summaries with no `ends[]`. Estimates are labeled `≈` in the runway
row and approximate in wind tooltips/accessibility labels, and participate in
Best Wind ranking. Magnetic headings and estimates without a usable model show
an explicit unavailable state. Named ends and helipads are not estimated. Both displays share the
observation-date declination hook, and runway model demand follows airport Info visibility.
Model loading follows the open report card and selected feed revision, using the
shared reference cache and retrying on reopening or reconnection.

The station selector follows the fixed geographic ordering described under
[demand and refresh](#demand-refresh-and-recovery). It defaults to the first
station and preserves manual selection through refreshes. Missing, stale, expired,
NIL and cancelled reports remain states of that station; they never remove an
option or promote a farther station. A selected station without data shows its
own unavailable state rather than substituting another airport's report.
The nearest station is a geographic default, not a claim of equivalent local weather.

METARs and TAFs both keep product-owned, per-station caches in memory and localStorage
through core-managed slots (`zlayer-plugin:metar:metars` and
`zlayer-plugin:metar:tafs`). The former `zlayers.metars.v1` and `zlayers.tafs.v1`
slots are read when the new slot is absent; new cache writes stay in the plugin scope. Both retain the latest saved report after
empty or failed requests, restore reports without claiming freshness, revalidate
online, and bypass service-worker weather fallback with `cache: 'no-store'`.
Legacy same-origin report endpoints also explicitly bypass that fallback regardless
of request cache mode. TAFs refresh every five minutes while the Info card is visible, versus one
minute for demanded METARs, and retain up to 200 stations versus 5,000 METAR stations.
Nearby METARs and TAFs use the same station caches as other direct lookups.
Saved station references preserve the choices offline, independently of which
reports were saved; switching among fetched alternatives needs no extra request. Cached observations and forecasts remain available
offline with their timestamps and stale state visible. Only fetched weather is
saved. Regional chart downloads do not prefetch weather. The gateway
prepares the current indexes. Report display and offline caching remain in
the app.

TAF text stays coded below METAR, with one colored line per forecast period and no
separate decoded TAF panel. Cached, expired, cancelled, missing and failed-refresh
states are explicit; an empty reference range, unavailable reference catalog and
missing or failed report are distinct states.
The normalized `fcsts` entries retain the AWC-compatible contract: visibility in statute miles
and cloud bases/vertical visibility in **feet**, unlike METAR GeoJSON cloud bases
in hundreds of feet. Raw change groups are matched to the decoded periods by type
and start/end time and probability, tolerating wrapped whitespace and case variants.
Australian `INTER` groups match AWC's decoded `TEMPO` representation. Coloring uses the more restrictive ceiling/visibility category;
TEMPO/PROB and BECMG inherit unchanged elements from prevailing conditions, while
FM starts a new forecast. Unknown or mismatched data stays neutral. Temporary groups
spanning multiple prevailing periods use the most restrictive applicable category.
The match is deliberately conservative: if raw and decoded periods disagree, raw
text remains visible without category colors. This is not a general raw-TAF decoder.
The opening line shows the full validity range in the device's time zone; FM
lines show their local start time. These muted, right-aligned labels include the
abbreviated month, day, 24-hour time, and zone, plus the year when it differs from
the current year. Same-day ranges share their date and zone unless the zone
changes; see [date and currency labels](../../../docs/features/date-time-display.md).
The timestamps come from the report's validity bounds or matched FM period,
so month/year rollover and daylight saving are handled as dated instants rather
than guessed from the current date.
See the [AWC API schema](https://aviationweather.gov/data/schema/openapi.yaml) and
[ForeFlight flight categories](https://support.foreflight.com/hc/en-us/articles/204019615-What-do-the-colors-of-the-Flight-Category-dots-mean).

## Station history

The quiet **24h** control beside each report heading opens a
[history dialog](history/dialog.tsx) for that section's selected station.
METAR opens **Trends**, TAF opens **TAF log**. Each dialog keeps the same
station across tabs. It never pairs an observation with a neighboring
station's forecast. It reads the [archive](../../../tools/info-server/weather.md#station-history)
on open, manual refresh and reconnect. During a backfill, the dialog checks
for additional rows every two seconds for up to 26 follow-up reads and marks
partial or failed imports. Closing or changing stations stops the checks.
The server can finish the shared import. Map movement and card refreshes
do not request history.

The [chart](history/chart.tsx) shares a UTC axis for true wind direction,
speed and gust, altimeter, temperature and dew point, spread, ceiling and
visibility. Arrows point toward the wind source. Hover, tap or drag to
inspect the nearest actual report. Arrow keys and Prev/Next step through
individual reports including same-time corrections. Home and End select
the first and last. The curve shows the latest correction at a time and
breaks at missing measurements, unfilled collection gaps or over 90 minutes
between reports. **METAR log** opens an exact report on the chart.

**Trends** offers forecast versions already issued, available and valid at
the observation time. First receipt or the AWC database timestamp establishes
availability. Show the active prevailing group first, including the initial
group when there is no FM, followed by any temporary alternatives. A matched
group can show wind even if its flight category is unknown. When the groups
cannot be aligned, label the full coded TAF and omit the comparison fields.
**TAF log** includes later amendments and versions carried into the 24 h window.

History uses the plugin slot `zlayer-plugin:metar:history` for up to five
recent station snapshots within 192 Ki UTF-16 code units. Storage is optional.
Offline and failed refreshes retain the saved window with its timestamp.
The client never promotes historical rows to live reports. See the
[archive tests](../../../test/report-cache.test.ts) and
[browser tests](../../../test/e2e/station-history.spec.ts).

## Report parsing

Raw interpretation lives in `packages/domain/src/`; the plugin formats those
results and owns report selection, freshness and display. AWC's decoded fields
remain the primary input. Raw METAR interpretation supplies the existing cloud
fallback and pressure setting; TAF parsing identifies source groups to match
against AWC's decoded periods. It does not decode every weather element from text.

| Module | Responsibility |
| --- | --- |
| `weather-tokens.ts` | Bounded, case-normalized lexical tokens with offsets into untouched source; complete cloud/clear-sky token recognition |
| `metar.ts` | Observation, trend, remarks and end states; observation-only pressure extraction with source evidence |
| `weather.ts` | METAR decoded/raw precedence, ceiling uncertainty, visibility bounds and category derivation |
| `taf-parser.ts` | Initial text and change groups, atomic probability/time headers, remarks and end states |
| `taf-conditions.ts` | Prevailing intervals, BECMG inheritance, temporary overlaps and category evaluation |
| `taf.ts` | Source/decoded period alignment, raw reading lines and matched FM timestamps |

Small lexical patterns recognize complete tokens; explicit states control their
context. METAR ceiling and altimeter extraction share the same observation section.
Once a trend (`TEMPO`, `BECMG`, `NOSIG`), remarks (`RMK`) or end marker (`=`) is
entered, later cloud/pressure groups cannot become current observations. Casing and
wrapped whitespace do not change these boundaries. A measured decoded ceiling and
an AWC-supplied category retain their existing precedence; unknown bases remain
unknown even when another measured layer establishes a restrictive bound.
Documented `RMKAO1`/`RMKAO2` and `RMK/…` separator variants also start remarks;
the attached text is preserved rather than repaired. In raw cloud fallback,
damaged ceiling groups such as `BKN09` or `0VC003` establish uncertainty rather
than a guessed height. They cannot be silently ignored to derive VFR from the
remaining clouds. TAF uses the same uncertainty recognition.

TAF change-header states require a complete FM time or change interval before
accepting weather for that group. `PROB30 TEMPO` and `PROB 30 INTER`, including
wrapped forms, consume their probability, optional qualifier and period as one
header. Unsupported probabilities, malformed headers and empty change bodies
preserve the source with neutral colors. Remarks cannot open another forecast
group. After `=`, remarks may remain as metadata; additional forecast text stays
uninterpreted. No partial header borrows a following group's time or category.
Every source group retains its original character span.
The documented damaged markers `BEC`, `BEMG`, `TEMP0`, `TEMP`, `TEMO`, `BE CMG`
and `T EMPO` are recognized as invalid headers. They do not become weather on an
otherwise colored prevailing line, even if the provider drops their periods.
This bounded list detects uncertainty; it does not correct arbitrary spelling.

The evaluator matches each group by kind, probability and time bounds.
FM starts a new baseline with omitted conditions unknown. BECMG carries
unchanged elements forward. Both baselines are possible from transition
start until `timeBec`, even if AWC ends the previous group at transition
start or extends it to the end of the bulletin. The evaluator keeps effective
end times separate from the decoded fields. Gaps or reversed prevailing
groups prevent alignment.

Temporary groups leave the baseline untouched. The full bulletin summarizes
each temporary group using the worst category across its overlapping
baselines. Trends evaluates it only against baselines possible at the
selected instant. Missing information keeps the category neutral.

The initial raw validity interval must match the whole report's decoded bounds,
and the first decoded period must start there. Its end may precede the report's
end at an FM change. Missing or mismatched initial validity and decoded periods
outside the report stay neutral. Source station headers accept three to five
alphanumeric characters, amendment or correction markers and wrapped
validity separators. Display the XML `AMD` or `COR` marker separately,
even when it is absent from the coded header.

Interpretation is bounded to 64 KiB and 4,096 tokens per report, and 128 TAF source
groups. Exceeding a bound keeps the complete raw report available: TAF remains
neutral, and METAR's raw-derived fields stay unavailable while usable decoded
fields remain intact. These are interpretation limits, not source truncation.

## Contracts and verification

- The [September 23 NOAA/NWS captures](validation/2026-09-23-source-comparison/)
  retain the retired direct-source experiment's original bytes: KSFO's 17:56 UTC
  observation compares raw aviation groups with rounded metric fields; KSFO TAF
  pairs cover the 17:27 issuance and 20:33 `AAA` amendment; PAFA's 17:20 pair covers
  PAFA/FAI issuing-office lookup. JSON bulletins and IWXXM XML remain unchanged.
  Current clients use AWC; the amended KSFO sample also feeds the cache benchmark.
  The [NOAA bulk METAR fixture](../../../test/fixtures/nws/README.md) remains active
  parser/display regression input. [Source choices](../../../docs/data/sources.md#source-choices-and-unresolved-alternatives)
  explain the direct-source limits.
- [Source access policies](../../../docs/data/sources.md#awc-constraints-that-shape-the-system)
  describe upstream limits, gateway routing and source comparisons.
- [METAR](../../../docs/data/contracts.md#metar),
  [TAF](../../../docs/data/contracts.md#taf) and
  [runway wind](../../../docs/data/contracts.md#airport-runway-details-and-wind-components)
  define the shared data formats and units.
- [Local verification](../../../docs/development/local-development.md#verification)
  covers the repository checks. Weather changes need demand/cancellation,
  stale-cache recovery and real map/card behavior checks as described above.
- [Report grammar tests](../../../packages/domain/test/weather-reports.test.ts)
  cover irreversible section boundaries, complete probability/time headers,
  malformed groups, source-span preservation, missing fields and bounded fallback.
  [TAF tests](../../../packages/domain/test/taf.test.ts) retain captured AWC reports
  and explicit expected categories for inheritance, overlapping transitions,
  international change groups and month/year rollover. [METAR view tests](../../../test/metar-view.test.ts)
  retain captured US/international pressure and sky expectations alongside invalid
  pressure and rendered-field cases. These fixed fixtures run offline through
  `npm test`; source preservation complements independently specified meanings.
- [Curated decoder corpus](../../../packages/domain/test/fixtures/weather-decoder/README.md)
  adds pinned NASA, pyIEM, AVWX and python-metar evidence, with separately reviewed
  adapter inputs and expected results. It distinguishes original report bodies,
  upstream test strings and adapted excerpts, including intentional unknowns.
  [The corpus test](../../../packages/domain/test/weather-decoder-corpus.test.ts)
  runs in normal Node verification or alone with `npm run test:weather:corpus`.
  Passing these cases does not establish complete decoding of all weather remarks
  or validate upstream AWC decoding; the scope and remaining limits stay explicit.
- [Map freshness tests](../../../test/metar-layer.test.ts) cover offline aging,
  future/undated/NIL reports, hidden-state reconciliation and timer cleanup without
  changing saved observations. [Station browser tests](../../../test/e2e/metar.spec.ts)
  cover stale local defaults, manual nearby selection and offline restoration.
- [Nearby station tests](../../../test/nearby-stations.test.ts) cover inclusive
  radius boundaries, distance ties and the five-station cap.
  [Station reference tests](../../../test/airport-stations.test.ts) check KPAO's
  choices against captured AWC service references.
  [Combined report browser tests](../../../test/e2e/metar-taf.spec.ts) verify that
  a KOAK-only report cache still offers the fixed KPAO lists before weather
  arrives, preserving selection through missing data, expiry and failures.
- [Plugin browser regressions](../../../test/e2e/weather-plugins.spec.ts) cover
  independent weather/navigation activation, persisted disabled state, report and
  runway-wind removal, stopped refresh requests, and cached reports when re-enabled.

METAR card requests share the existing two admitted station-batch slots with map
demand. TAF batches share two slots and identical normalized ID sets coalesce.
Each consumer cancels its own wait; the last consumer cancels queued/active work.
METAR and TAF retain separate data, freshness and failure policies.

`node tools/benchmark-weather-cache.mjs chromium` (or `webkit`) measures changed
JSON serialization and synchronous localStorage calls using 5,000 METAR and 200
TAF synthetic stations expanded from captured report shapes. Results go to ignored
`tmp/weather-cache-profile/`. This is not a captured national cache, worst-case
TAF group payload, durable-write latency or physical-device RAM/energy evidence.
The production persistence policy still skips unchanged content and flushes once
per refresh; native-device capture remains necessary before replacing that policy.
