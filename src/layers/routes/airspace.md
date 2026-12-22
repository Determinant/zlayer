# Profile airspace

[Routes](README.md) / [NavLog profile](profile.md)

The expanded NavLog profile shows published FAA Class B/C/D, special-use
airspace (including MOAs), and graphical TFRs when NOTAMs is enabled.
**Airspace B/C/D + SUA + TFR** starts enabled and remembers
the user's choice. Blue solid outlines identify B, magenta solid outlines C,
blue dashed outlines D, and amber dotted outlines SUA. TFRs use solid red outlines
for active or unknown schedules and yellow for upcoming windows, matching the map.
Their graphic label is **T**; accessible labels and selection details retain the full TFR identity.
Short type labels use the shared 11px metadata size and supplement the colors. Airspace is drawn behind
the terrain and flight path.

These are intersections with the route centerline, independent of the terrain
corridor's width. Shelves above and below the planned flight altitude remain
visible within the plot's existing altitude range. Tall/unlimited airspace clips
at the plot ceiling; it does not compress the terrain and flight path to fit.
Selecting an area shows its name, type, sector, published floor/ceiling and schedule.
B/C/D intersections follow class precedence (B over C/D, C over D); SUA and TFR stay
independent. A tap lists the visible class and any overlapping SUA, TFR or same-class
volumes. Keyboard focus and Enter/Space
select an individual volume. Dragging across airspace still pans the profile.
Selection does not edit the route or move the map.

Airspace has its own compact status row below the profile controls. Loading,
unavailability with Retry, and a successful query with no B/C/D or SUA crossings
are distinct states. Failure details use a native disclosure beside that status.
**Airspace source & limits** is a single disclosure row at the end of the NavLog,
immediately above **Wind source & timing** when wind metadata is available.
Both are reachable by touch and keyboard. Airspace source details distinguish the FAA
check, preparation and each source's update time; they are not hover-only text.
Unavailable altitude/terrain bounds get a separate **Incomplete airspace display**
message beside the graph.

Selection details emphasize the full airspace name and published limits, with
type/sector, schedule and remarks as supporting fields. Shared B612 content roles
provide the heading, data and metadata hierarchy. The close action has its own header space;
long names and source text wrap, and overlapping selections have light dividers.
Class precedence and interpretation notes follow the selected data.
The details sit in a rounded, inset card with space above and below, separating
them from the graph and controls. Opening expands the card downward before
scrolling it into view; reduced-motion settings show it immediately. Changing
the selected airspace updates the open card without repeating the expansion.

Class A/E/G, TRSAs and Mode C veils are outside this display. The profile does not
evaluate tower hours, SUA activation, general NOTAM changes, clearance requirements
or airspace conflicts. Published SUA schedules remain raw source text.

TFR timing uses the NOTAM plugin's current clock and retained published schedules,
matching the [TFR map](../notams/README.md#persistent-tfr-chart); it does not predict
activation at route ETAs. Selecting a TFR shows the current/next window, detail check,
raw NOTAM and FAA link. Details identify boundaries and altitudes derived from
[NOTAM text](../notams/README.md#graphical-tfr-source). Source conflicts and stale detail remain qualified without
changing the saved schedule's colors. Expired areas disappear at the provider's clock
boundary. Unknown altitude limits produce an incomplete-display warning, not an
invented band. Missing boundaries cannot be located along the route. The
profile separates national source-review counts from fresh unmapped notices
without FAA graphics and directs readers to the full text in Layers and the FAA index.
Surface/AGL and flight-level limits use the same altitude rules as other profile
airspace, retaining original labels, including excluded boundaries.

## Source and lifecycle

Routes owns the complete consumer pipeline:

- `offline.ts` selects regional packages and finds a saved publication that covers the route.
- `airspace-source.ts` authenticates and loads the published files through core
  readers and storage, then prepares compact route crossings.
- `airspace-client.ts` and `airspace.worker.ts` run that preparation in a
  request-owned worker.
- `use-profile-airspace.ts` owns visible demand, freshness and recovery.
- The optional NOTAM bridge supplies its existing `tfrs` display store; Routes
  creates no TFR fetcher, cache or clock. Geometry intersections run in the same
  airspace worker module, independently of published B/C/D/SUA availability.
  Route bounds exclude distant national geometry before worker transfer, including
  wrapped date-line routes.
  Timing/freshness updates reuse completed intersections. Closing the profile
  releases its subscriptions and pending work; reopening reuses unchanged results.
  Unloading NOTAMs clears TFRs immediately and re-enabling reconnects the profile.
- `useNavLogProfile` shares the current profile result between the graph and
  footer, without another airspace query or a copied source snapshot.
- `profile-airspace.ts` owns the pure intersection, altitude and class-composition
  functions; `profile-airspace-view.tsx` owns rendering and details.

The publisher prepares complete FAA Class B/C/D and SUA snapshots at
`<chartRoot>/airspace/manifest.json`. Run `npm run build:airspace` in
`faa-downloader`. Airspace has its own schedule, independent of chart and
PDF builds. The browser consumes
this feed through the same configured chart root as navigation; it makes no
requests to FAA. Source normalization and raw FAA acquisition belong to the
publisher, while Routes owns route intersections and terrain conversion.

The schema-1 `ZLayerAirspaceManifest` declares both source identities,
ordered Class then SUA, and up to 512 immutable geographic gzip JSON packages.
Each descriptor includes file name, compressed SHA-256 and byte count, decoded
byte count, record count, enclosing bounds and source identity. Each
`ZLayerAirspace` document repeats that identity and retains source-scoped volume
IDs, original rings/attributes, conservative bounds, floor/ceiling references,
sector, schedule, remarks and exclusion metadata. The shared
[`airspace.ts` contract](../../../packages/contracts/src/airspace.ts) validates
complete family coverage, per-source package count totals, source identity and
geometry bounds. Wire hashes
are authenticated before decoding. Limits are 4 MiB compressed, 16 MiB decoded
and 128 volumes per package, with at most 10,000 records per source. Whole
polygons are grouped by 10-degree bounding-box center cells, then divided to meet
size limits without clipping or simplifying geometry. Package bounds include
volumes extending beyond the assigned cell. Profile reads only packages intersecting
individual route segments, one at a time. It retains only route candidates after
decoding. Bounds split at the dateline and do not bridge route gaps or enclose the
empty interior of a turning route.

Fetching, hash validation, decompression, parsing and horizontal intersections
run in the worker. Only compact crossing intervals and source details return to
the UI; full polygon rings stay in preparation. Cancellation terminates the
request's worker, including synchronous geometry work. Worker errors and timeouts
settle as recoverable failures; Retry creates a fresh worker. The main thread
resolves crossings against terrain and composes classes, then memoizes outlines
for graph navigation.

The publisher queries the FAA's public
[Class Airspace](https://services6.arcgis.com/ssFJjBXIUyZDrSYZ/ArcGIS/rest/services/Class_Airspace/FeatureServer/0)
and [Special Use Airspace](https://services6.arcgis.com/ssFJjBXIUyZDrSYZ/ArcGIS/rest/services/Special_Use_Airspace/FeatureServer/0)
services. Class queries require `TYPE_CODE=CLASS` and `CLASS IN (B,C,D)`.
It verifies the complete object-ID sets and source editions before and after
acquisition, rejecting partial or mixed snapshots. Coverage is the FAA
publication; foreign CTR/TMA interpretations are not added. The FAA describes
these as public-use datasets published every eight weeks. Source updates,
publisher preparation and successful FAA checks are separate timestamps in the
source disclosure. None is relabeled as a NASR effective or expiration date.

Profile queries start only with an active, expanded profile and the option enabled.
Changing route geometry or hiding the profile cancels obsolete demand, and late
results cannot publish. One route-filtered result is retained in the mounted
NavLog for up to one hour. Reopening, reconnecting and explicit Retry recover
failures; visible results refresh after an hour. Timer and reconnect checks let
an existing refresh finish rather than repeatedly cancelling slow requests.
Clock rollback invalidates reuse. Panning, zooming, altitude changes and
terrain-width changes reuse the prepared crossings. Route replacement hides the
old result immediately.

**Regional downloads** pin the full manifest and save only packages whose bounds
intersect the region's envelopes. The shared archive cache verifies each file's
size and SHA-256. The final check also verifies membership against the pinned
manifest. Older downloads keep their scope until **Update to latest**.

Profile prefers the most recently checked saved manifest covering the route.
Several regions can supply files for one route if every required package matches
that manifest. **Airspace source & limits** identifies a saved source and retains
its original check and update times. On a cold read the service worker checks
the saved package's hash and attempts to replace damaged bytes from the same
URL. Profile validates and decodes the same gzip format for saved and online
reads. A saved-file repair retries an open failed Profile even when its route
and manifest are unchanged.

Without a complete saved match, Profile checks the online manifest first and can
fall back to its validated cached copy. Routes keeps up to 64 on-demand files
and 128 MiB for 56 days since use. These limits apply only to the browsing cache.
An optional cache write failure still allows a verified online response.

The UI reports **Airspace unavailable** with Retry if any required package fails; it
never treats partial data as empty airspace. Unknown altitude references retain
their horizontal crossing but cannot draw a volume, and the graph explicitly
counts unavailable bounds. Tower/SUA activation evaluation and operational
qualification remain separate from publication and transport validation. TFR
timing comes from the optional NOTAM plugin as described above.

## Geometry and altitude meaning

Intersections follow the same displayed polyline and Mercator projection as
terrain sampling, allocating each segment its share of the profile's distance.
For each candidate segment, a single pass over the polygon edges finds crossings
of the line through the segment. Pairing the sorted crossings across all rings
before clipping to the segment preserves holes, islands, narrow shelves and
segments that start inside a volume. The profile includes any distance flown
along a boundary, including a hole edge. A single point of contact has no span.
Longitude unwrapping preserves dateline crossings. Overlapping or touching
intervals merge within a volume. Turns, repeated visits, gaps and different
volumes retain their own positions.
Prepared crossings are reused while navigating the graph.

Contiguous terrain samples within one source volume share a continuous outer
outline. Sample boundaries must not appear as vertical walls through the
airspace interior. The outline retains the sampled floor and ceiling steps;
separate crossings, missing AGL sections and vertically disjoint bands stay
separate. After altitude resolution, rectangle subtraction removes only the
parts occupied by a higher class, following
[14 CFR 71.9](https://www.ecfr.gov/current/title-14/section-71.9). This includes
Oakland C beneath SFO B and Moffett D beneath San Jose C, whose FAA source records
overlap in three dimensions. SUA does not participate in this class hierarchy.
Unknown altitude bounds cannot mask another volume. Original source identities,
limits and attributes remain intact for inspection; class composition does not
interpret schedules or establish current activation.

Drawing and hit testing use the same composed slices. The renderer unions each
volume's connected bands before outlining, retaining holes and split/rejoined
bands without internal subdivision lines. Labels use only the remaining visible
bands. Labels move down within their visible band to avoid one another and are
omitted when no space remains; all volumes remain selectable. Shared boundaries
select the higher class; SUA and TFR remain independently
selectable. Changing cruise altitude changes the plot range, not class precedence.

The [FAA data dictionary](https://aeronav.faa.gov/Open_Data_Supp/Data_Dictionary.pdf)
defines altitude values, units, reference codes and exclusion metadata.
Each record's own geometry and published altitude limits define its source
volume before class precedence is applied. `EXCLUSION=1` identifies an exclusion sector; it is not an instruction to
subtract that record's entire published altitude range. For example, a sector
whose remark excludes the surface through 1,500 ft AGL may itself publish a
1,500 ft AGL floor. Polygon holes already exclude their horizontal area.

- `FT/MSL` limits use their numeric feet directly. Exclusive upper limits (`TNI`)
  and above-only lower limits (`ANI`) remain explicit in the detail label.
- `FT/SFC` with zero means the surface; a nonzero value is an AGL offset.
  AGL uses complete sampled **centerline** terrain from the existing terrain
  bins, never a lateral corridor maximum. A binary search finds the first
  overlapping bin. The profile walks the overlapping bins in distance order
  and leaves gaps explicit. The approximation is limited by bin resolution.
  Missing terrain prevents nonzero AGL limits from being drawn.
  For a surface floor only, shading extends to the plot base when terrain is
  unavailable; its label stays **SFC**, without claiming a numeric MSL floor.
- `FL/STD` retains an FL label and plots at nominal hundreds of feet. No pressure
  correction to geometric MSL is applied; details state that approximation.
- `UNLTD` is open-ended and clips at the current plot ceiling.
- Missing, unsupported or contradictory limits trigger an incomplete-display
  warning once per volume. This includes equal or inverted limits with the
  same reference, even for AGL. Where terrain raises a valid AGL floor above
  a fixed ceiling, the band ends locally without a warning. Available MSL
  volumes remain usable when terrain is unavailable.

Airspace does not alter the altitude solver, terrain clearance calculation,
route distance, time or fuel.

## Verification

`test/route-profile-airspace.test.ts` checks actual publisher fixtures, complete
source identities, authenticated loading, offline reuse, corruption recovery,
segment-based acquisition bounds and compact worker results,
holes/islands, class precedence, independent SUA overlaps, captured KOAK–KSJC–KSFO
B/C and C/D overlaps, narrow crossings, re-entry, gaps, wrapping, independent
centerline terrain coverage and continuous outlines with preserved gaps.
`test/e2e/offline-restart.spec.ts` downloads a region, restarts offline, then
creates a new route and checks both class and special use airspace in Profile.
`test/e2e/region-downloads.spec.ts` checks adding airspace to an older download
and retaining that selection if the publisher stops serving the manifest.
`test/route-airspace-lifecycle.test.ts` checks freshness, slow refreshes,
reconnect recovery, clock rollback and cancellation of obsolete demand. TFR cases
also check geometry reuse through timing/freshness updates, closing/reopening,
provider removal and replacement, retry and rejection of late worker replies.
`test/route-profile-tfr.test.ts` checks normalized TFR altitude references,
source identity, schedule/detail-age boundaries, retained-source warnings,
independent overlaps, centerline AGL and missing bounds.
Run [`node --import=tsx tools/verify-publisher-contracts.mjs`](../../../tools/verify-publisher-contracts.mjs)
from ZLayer to check publisher output against the client contract. It uses
captured FAA inputs from `../faa-downloader`. Pass a different checkout path
as the last argument if needed. Publisher parser and acquisition tests live
in `faa-downloader/test/integration/airspace.test.ts`.
`test/e2e/route-airspace.spec.ts` checks surface Class D over varying terrain for
internal stroke artifacts at desktop and phone widths, and covers mouse/touch
selection, class precedence and independent SUA details, keyboard access,
zoom/pan reuse, compact layout, persisted visibility, unavailable data, retry,
worker failure, offline reuse across worker/page restarts and cancelled demand
against the same immutable feed shape. It also covers loading/error/empty states,
source and failure disclosures, unavailable altitude bounds and long selection
details at phone/desktop widths in light/dark appearance, with expanded text
spacing and a 2× density layout. The TFR cases exercise the real NOTAM plugin,
source sharing without a mounted map, independent feed recovery, activation and
expiry, enable/disable, source disclosures and unchanged worker counts across
clock updates and profile reopening. Existing profile regressions retain terrain,
editing and gesture coverage.
