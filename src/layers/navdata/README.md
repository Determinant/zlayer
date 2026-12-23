# NavData

[Documentation](../../../docs/README.md) / Plugins / navdata

NavData reads FAA airports, NAVAIDs, IFR fixes, VFR waypoints, airways and
coded terminal procedures. The plugin adds symbols, search, airport details
and navaid identification. Its [data readers](api.ts) also work with the
plugin disabled.

For a SID, STAR or IAP, NavData supplies published legs and transitions.
[Routes](../routes/README.md#ownership) owns the selection and draft.
The domain resolver expands the flight sequence and computes geometry.
[Plates](../plates/README.md) owns the PDF and its overlay.

Manifest schema 3 combines IFR fixes and VFR waypoints in `fixes`. Both views
share the parsed file and filter by `properties.kind`. The manifest gives
the VFR count.

## Regional data and optional integrations

Map symbols and search respect each region's edition. A pending or failed
regional read never borrows a national collection from Routes. A missing saved
region sets `meta.truncated` so readers can detect gaps in identifier coverage.
Search can query hidden layers. Only visible collections affect NavData startup status,
and only visible IFR fixes request airway topology for display.

The [plugin bridge](../../../docs/architecture/layer-plugins.md#inter-plugin-communication)
connects four optional features.

| Feature | Data exchanged |
| --- | --- |
| [Routes](../routes/README.md#ownership) | NavData prioritizes fixes on the committed plan and selected recommendation. Disconnecting Routes keeps the workspace's selected fix. |
| [METAR/TAF](../metar-taf/README.md) | NavData publishes airport data and visibility. The workspace adds reports to details. |
| [NOTAMs](../notams/README.md#temporary-obstacle-map-context) | Open map previews request airport and navaid references. |
| [PIREPs](../weather-awc/pireps/README.md) | Once weather starts, enabled PIREPs request airports, navaids and fixes. |

The [workspace](../../workspace/use-navdata-demand.ts) combines these requests
even when NavData is disabled. Each reader gets only the layers it requested.
The [controller](use-controller.ts) shares reads with the map and releases a
layer when its last consumer leaves. Reference-only reads cannot enable
symbols, delay map readiness or report map failures.

### Detail tabs

NavData hosts **Info**, **Plates** and **NOTAM** in that order when available.
Navaids omit Plates. The workspace supplies the optional NOTAM body, fixed
header and content key through props. Changing the airport area resets
the scrolling body below the two tab rows. The compact navaid frame keeps
its size and scrolls long notices internally.

Saved tabs accept `info`, `plates` and `notams`. A missing provider falls
back to Info without overwriting the saved tab. Stowing or disabling NOTAMs
releases visible demand. See [airport eligibility](../notams/README.md#airport-detail-tab)
and [navaid associations and limits](../notams/README.md#navaid-detail-tab).

## Source entry points

| Entry | Responsibility |
| --- | --- |
| [plugin.tsx](plugin.tsx) | Preferences, controls and navigation/inspection/identification map contributions |
| [api.ts](api.ts) | Navigation, airway and terminal procedure readers, validation, resource identity and regional views |
| [use-controller.ts](use-controller.ts) | Map visibility, reference demand, station merging, search state and startup status |
| [data.ts](data.ts) | Identification supplements restricted to the same FAA cycle and exact station identity, and international airport merging for routes |
| [use-data.ts](data/use-data.ts), [use-search.ts](search/use-search.ts) | Visible-data loading and search orchestration |
| [airport-stations.ts](data/airport-stations.ts), [use-airport-stations.ts](data/use-airport-stations.ts) | Shared international weather-station reference for map, search and routes, with refresh and offline retention |
| [map.ts](map.ts), [layer.ts](map/layer.ts), [renderer.ts](map/renderer.ts) | Map resource lifecycle and rendering |
| [selection-marker.ts](map/selection-marker.ts) | Unstowed detail focus and the selected entity's identifier |
| [detail-card.tsx](details/detail-card.tsx), [airport-runways.tsx](details/airport-runways.tsx), [airport-frequencies.ts](details/airport-frequencies.ts) | Feature details and airport metadata |
| [fix-display.ts](map/fix-display.ts), [symbols.ts](map/symbols.ts), [identification-layer.ts](identification/identification-layer.ts) | Fix classification, symbology and navaid-identification rendering |

## International airport weather stations

NavData supplements FAA airports with the info server's
`/info-server/api/weather/airport-stations.json`, adapted from AWC's daily worldwide station
cache. Four-letter ICAO stations outside the US with METAR or TAF service appear
on the map, in identifier/name search and in typed routes, including ZUUU and ZSPD.
The same response includes US service references for fixed nearby-weather lists;
these do not add US map points or fill missing FAA facilities. FAA features win
exact ICAO matches and retain their original identity, coordinates and edition.
Station points are independent of US chart coverage and share adaptive airport
density and weather-color demand. Loading the reference does not acquire
weather for every station; visible pins and selected cards drive report requests.

One validated catalog serves map, search and route resolution, including saved
routes and recommendation previews. Loading is independent of FAA feeds and app
startup. While NavData or Routes is loaded, the visible, online app checks at
most every six hours, retrying failed checks after one minute. Optional local storage restores the last
valid catalog offline; refresh failures retain it and are visible in search and
NavData controls. Publication time remains separate from check time and report
freshness. Route recommendations also expose station failures and manual retry
through the same client and info-server endpoint. Reference demand stops when
both NavData and Routes are unloaded.
The merged map collection retains identity when unrelated route or navigation
layers change, avoiding an airport source rebuild on those interactions.
Merges are shared by immutable FAA/station input identity across views; weak keys
allow unused input collections and their merges to be reclaimed.

These are weather-station positions, not surveyed airport reference points or a
worldwide facilities database. Details identify **AWC station**, its publication
date and station elevation. Missing runway, frequency, tower and use fields remain
absent; these entries do not offer FAA Plates or NOTAM tabs. Invalid coordinates
remain listed as unlocated in the catalog and counted in controls. No guessed
positions, nearby identity joins or ICAO-prefix substitutions are used. The
[shared contract](../../../docs/data/contracts.md#international-airport-stations)
and [captured fixture](../../../test/fixtures/airport-stations.md) record source
identity and bounds. Routes retain these station positions and source identities;
this does not supply international fixes, airways or procedures, or replace the
separate PIREP location-recovery lookup.

## Interaction efficiency

Airport circles remain available from zoom 3. The bundled
[airport priority policy](airport-priorities.md) combines flight activity, urban
population/GDP and airport-linked US airspace, with runway length last. It owns
the formula, source definitions, missing-data rules and regeneration procedure.
FAA and international AWC references share one exact-identifier lookup and
world-anchored density hierarchy. Nearby airports compete for space; sparse
airports remain visible without a global top-N, country quota or TAF-based tier.

Nested cells add airports as zoom increases without removing earlier winners;
pan and rotation cannot reshuffle them. Other facilities remain detail at zoom 10.
Labels share airport ranking in one collision-placement layer; points use smaller
circles at overview zooms. The offline table changes display order only and adds
no runtime traffic request or city calculation.
The map projection is computed once per immutable airport collection and weakly
shared by NavData and METAR. Both sources use the same per-airport threshold,
so a cached observation cannot bypass decluttering and only rendered stations
enter map weather demand. Search, route resolution, source records and the IFR-fix
cutoff remain independent. [Density tests](../../../test/airport-display.test.ts)
and [real-map cases](../../../test/e2e/weather-map.spec.ts) cover sparse/dense views,
country-independent decisions, progressive detail, weather scope and camera reuse.

An unstowed feature-details panel marks its selected point with a compact, open-center
crosshair. This applies to airports, navaids, fixes, VFR waypoints, route points and
inspected coordinates, including search and restored selections. Stowing, closing,
switching to another right-hand panel or disabling NavData removes the crosshair;
reopening details restores it. The white crosshair has a black outline, follows map
movement without animation or intercepting clicks, and does not participate in
symbol collisions. Clicking the selected entity's label preserves the selection.

Every selected entity retains one identifier beside the crosshair, independent of zoom,
background visibility, weather-source updates and label collisions. While it is
present, core's selection label claim removes duplicate navigation, METAR, route and
coordinate-inspection labels from display, collision placement and hit testing;
stowing releases that claim and restores normal label
placement. GPS identifiers use the same degrees/minutes formatting as the detail
heading. Entity symbols and weather colors remain visible through the crosshair's
open center.

While details are unstowed, the selected entity's native symbol draws above ordinary
symbols and labels, including overlapping airport weather circles; ownship remains
above it. Clicks follow that drawing order. This applies uniformly to airports,
navaids, fixes, VFR waypoints, route points and inspected coordinates. Focus shares
each product's existing source, shape, colors, zoom rules and visibility, and cannot
reveal failed or disabled source data. Stowing restores ordinary drawing order.
The shared host owns the [drawing bands](../../../docs/architecture/overview.md#map-rendering-stack),
including late plugin attachment and re-enabling.
Navaid-identification connections share the line band beneath entity symbols;
their reference markers and radial/distance labels remain in the foreground.

For a single [GPS coordinate pair](../routes/README.md#drafts-and-direct-edits), search returns a local
waypoint immediately, even offline. Press Enter or select the result to center
the map and open the point's details. Its position uses the same whole-second
precision as a route waypoint.

For navigation identifiers and names, search waits 120 ms after a query change before scoring any feed, including
international stations. For that query, it keeps up to ten ranked matches per
immutable collection in a weak map. When another feed arrives, a stable merge
in catalog order selects the best ten overall. Search returns the original
airport records. The map and airport details add METARs independently, so
observation updates leave the ranked results unchanged.

Navaid identification skips unchanged projected geometry and allows one source
submission at a time; subsequent movement uses the latest camera after acceptance.
Core’s [`source-submission.ts`](../../core/map/source-submission.ts) owns source
acceptance and error invalidation; NavData retains geometry identity and its
one-at-a-time submission queue. Source errors invalidate visual reuse, including
when MapLibre resolves the failed submission; the next input or camera update can
retry unchanged geometry.
Unmounting removes the error listener and invalidates pending completions.
Geographic connections and projected label placement retain their existing meaning
through camera movement.

Background navigation and priority-fix sources track acceptance separately from
their prepared feature identities. A source-processing failure hides only that
source and retries its retained collection once after 100 ms. Later camera
settles, visibility changes or changed data can retry again. Clears hide
immediately, and recovery respects current background toggles while priority
context remains independent. Unmount cancels retries and late completions.

Waypoint inspection applies the same bounded recovery to its selected point.
The formatted label belongs to the feature, so asynchronous geometry processing
cannot pair a new label with the previous coordinate. Clears and failures hide
immediately; an obsolete completion cannot restore them.

## Airport frequencies

Info leads with elevation and longest runway, then groups radio services in this
order: weather broadcasts (ATIS/D-ATIS/AWOS/ASOS), **CD** (clearance delivery),
**Ground**, **Tower / CTAF**, **Approach**, **App / Dep** (a published combined
service), **Departure**, and **Center**. Missing services are omitted. Tower and CTAF combine
only when their displayed channels, facilities, sectors and secondary status match;
otherwise they stay separate.
Separate and combined approach/departure records retain their published roles.
The publisher keeps legacy services in `frequencies[]` and adds the new services
in optional `terminalFrequencies[]`. Center records use optional `centerFrequencies[]`
so clients that already validate the terminal service enum remain compatible.
Info combines all three lists for display; older PWAs ignore unknown extensions.

Terminal and Center channels show their servicing facility's published radio call
or name beside the frequency (for example, SOCAL, NORCAL or OAKLAND). A facility
identifier is the fallback when its name is unavailable. When distinct providers
share a published name, append their identifiers to keep both entries identifiable.
Names remain associated
with each channel and its notes, including equal frequencies served by different
facilities. Center rows retain the published altitude/sector, and their disclosures
include the RCAG site/use and remarks. Only Center frequencies explicitly associated
with the airport are included; proximity and the airport's responsible Center do
not establish a frequency assignment. The publisher resolves provider names from
its own facility records; an airport's primary approach call can name a different
facility and must not be reused blindly for secondary services or Center channels.

Summaries and expanded notes share structured channel data and the same number,
unit and context renderer; display strings are never parsed back into fields.
Within each service, VHF channels lead and primary channels precede secondary channels, with published
sectors and secondary status visible beside each channel. Precision is retained
to three decimal places. Each service's chevron opens its remarks, qualified uses
(including Tower/Ground `IC`, pre-taxi clearance and weather subtypes), and additional UHF channels. Notes for multiple
channels, including a single VHF channel with additional UHF alternatives, retain
their frequency, sector and secondary status so restrictions stay
associated with the correct channel. Combined Tower / CTAF notes label each channel’s
service explicitly. UHF-only services remain visible in the summary.
FAA `TOWER_HRS` is labeled **Tower hours** only under Tower; it is not a schedule
for the other services. A schedule shared by every Tower record appears once;
conflicting or partially missing schedules stay attached to their channels.
The [frequency contract](../../../docs/data/contracts.md#feature)
defines source identity, supported types and compatibility with older exports.

`test/feature-details.test.ts` covers service ordering, precision and note attribution;
`test/e2e/airport-summary.spec.ts` covers map/search selection, disclosures, responsive
layout and offline restoration.

## Behavior, contracts and verification

- Selected features use core's `DetailPanel`, shared with weather advisories, for
  their frame, heading/close controls, metadata styling and scroll body. NavData
  retains its actions, Info/Plates tabs, content and refresh demand.
- Airport Info/Plates/NOTAM and navaid Info/NOTAM use core's compact
  [content tabs](../../../docs/features/shared-ui.md#shared-controls), matching
  the 32px minimum of NOTAM area and weather tabs, with selected-state semantics
  and Left/Right/Home/End navigation. Selection
  remains plugin-persisted for the 128 most recently written feature-tab identities.
  Older optional tab preferences are evicted; feature selection is unaffected. Inactive panel shells stay empty; selecting another tab
  or identification unmounts the previous body, while stowing retains it.
- [Fix display](fix-display.md) owns classification, zoom/density rules, route/selection
  context and its real-map verification fixture.
- Route points show Name/GPS choices above the ID table. Station names in the
  existing sorted table select radial/distance identification and mark the selected
  row. Each button has two rows: identifier/checkmark/MON, then frequency/type,
  at least 44px tall together on narrow phones. Station actions use compact `ui-button` styles. Core
  [panel content](../../../docs/features/shared-ui.md#panel-content) supplies 12px
  table data and section headings, with 14px emphasized magnetic bearings and
  11px supporting labels and MON badges. Missing
  magnetic alignment disables selection while keeping TB visible.
  The selected radial reference is always drawn alongside the top-three map
  references, with blue dashes and yellow line/marker/label trim. Saved references
  retain their snapshot position even without current station data. The selected
  table button and map key use matching yellow trim. Typed named references need
  not appear in the nearby list; true bearings show TB. Reference lines follow
  sampled great-circle paths with midpoint labels aligned to the local direction.
  The route chip’s **Identify point…** action opens this same ID panel. Routes owns
  the saved descriptions and explicit nearby-point replacements; see [route point identification](../routes/README.md#alternative-point-identification).
- [Feature contracts](../../../docs/data/contracts.md#feature) and
  [runway metadata](../../../docs/data/contracts.md#airport-runway-details-and-wind-components)
  define identities, raw fields, units and cross-plugin wind calculations.
- [Resource identity and recovery](../../../docs/development/engineering.md#recovery-and-source-identity)
  apply to loaders; [offline storage](../../../docs/features/offline-storage.md#navigation-open-details-and-recovery)
  defines saved-edition ownership, partial-source failures and open-view repair.
- [Local verification](../../../docs/development/local-development.md#verification)
  covers repository checks; [graphics checks](../../../docs/verification/graphics-compatibility.md#run-the-checks)
  cover the rendered symbols and map behavior.

Reference acquisition admits at most two cold navigation/airway reads across
editions before whole-document parsing. Equal requests still share pending work.
Ready source, view, airway and regional caches retain at most 24 weak references
each: they cannot keep an unused national edition alive. Active map, search and
route consumers own their collections; a derived collection retains the exact
source graphs needed for reuse. Garbage collection can discard optional reuse
and cause a later saved-file read/parse. This is not a cap on active references,
MapLibre copies, or total process memory, and map visibility never evicts saved
files or invalidates another consumer. A live regional collection also retains its
cached result wrapper, so a map consumer that keeps only the collection still shares
it with later readers. That weak-key ownership cycle and its source data are
collectible once no consumer retains the result or collection. The GC regression
in `test/navigation-ownership.test.ts` checks both reuse and eventual release.

Changing visibility starts reads only for newly requested layers. Catalog
changes, reconnection and inventory repairs renew demand. Map selection
deduplicates overlapping symbol hits by source and occurrence. A lazy ID index
belongs to each immutable collection and checks the source and revision before
restoring detail fields. Retiring that collection releases its index.

Search scans features once and retains only the requested top results in a bounded
heap, preserving score, identifier ordering and stable source/edition ties. It does
not create a second normalized national search index.
