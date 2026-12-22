# Route parsing and editing

[Documentation](../../../docs/README.md) / Plugins / routes

Routes owns the editable draft, procedure choices, Preferred and TEC routes,
history, recommendations and NavLog. [NavData](../navdata/api.ts) reads the
published fixes, airways and coded SID, STAR and IAP legs even when its map
plugin is off. The domain resolver builds the flight sequence and geometry.
[Plates](../plates/README.md) opens the corresponding chart.

## Contents

| Task | Guide |
| --- | --- |
| Edit a route or inspect an expansion | [Drafts](#drafts-and-direct-edits), [published items](#selection-and-published-route-items), [resolution](#resolution) |
| Select procedures and interpret gaps | [Terminal procedures](terminal-procedures.md), [anchored approaches](#anchored-approaches), [geometry](approach-geometry.md), [coverage and evidence](approach-coverage.md) |
| Plan a flight | [NavLog profile](profile.md), [forecast winds](winds.md), [airspace and offline coverage](airspace.md) |
| Enter a radial or identify a point | [Input, geometry, saved references and export](radial-distance-plan.md) |
| Review, share or restore a plan | [Recommendations](#recommendations), [route actions](#route-actions), [persistence](#persistence-and-compatibility) |
| Trace a change in code | [Ownership](#ownership), [invariants](#invariants), [limits](#deliberate-limits) |

## Route model

A [draft](../../../packages/domain/src/route-model.ts) contains ordered entries
and an optional [profile](profile.md#persistence-and-identity). Each entry has
an ID and text. Pins, procedures, radial positions and point descriptions
travel with it. IDs survive insertion, replacement and reordering. Token
indexes are display positions. Text is an import/export format.

The resolver expands scoped segments into shared points. Each point carries
requirements, incoming connections and references to the original IDs and
display indexes. A TEC owns its airports and published children. SID/STAR
expansion uses the adjacent airport, whether supplied by a TEC or by the
outer route. The editor, recommendations and map use the same resolved
structure without reparsing expanded text or remapping indexes.

## Ownership

[The controller](use-controller.ts) manages draft changes, planning, previews
and direct-to. The workspace supplies the routing catalog, airport stations
and GPS, mounts the UI and passes map inputs to the plugin. Unloading stops
planning and clears previews while keeping the saved draft.

The [Routes API](public.ts) separates what the pilot committed from what the
map happens to display.

| State or command | Consumers |
| --- | --- |
| Committed plan | AHRS guidance, Ruler cruise estimates and NavData priority fixes |
| Selected preview | NavData also prioritizes fixes on this recommendation |
| Displayed plans | Terrain, Obstructions and Glide follow the visible geometry |
| Solved flight profile | Terrain and Glide can use NavLog heights. Terrain can also update cruise altitude. |
| Insert, replace, remove and map editing | A failed renderer revokes map editing. The plan and unrelated map selection stay available. |

[The plugin](plugin.ts) binds Terrain, AWC Weather and NOTAMs through the
[bridge](../../../docs/architecture/layer-plugins.md#inter-plugin-communication).
It supplies [RouteBar](bar.tsx) with elevation sampling, winds and TFRs,
and receives the solved flight profile and the point under inspection.
[Offline packages](offline.ts) supply regional Class B/C/D and special-use
airspace. TFR timing uses the NOTAM clock, independent of route ETAs.

### Airport references

Typed airports, pins, Route Stash and recommendations share the
[international station catalog](../navdata/README.md#international-airport-weather-stations)
with map and search. An exact ICAO match in the route's one FAA edition wins.
AWC stations keep their own identity and coordinates and add direct airport
points only. Cached stations work offline with NavData disabled. Late station
data resolves existing text again. The same immutable inputs reuse merged
collections and resolver indexes across plans, stash and previews.

References load independently. If FAA airports fail, the editor and
recommendations retain healthy fixes, navaids, airways and procedures.
Station status reports pending or failed discovery. **Retry references**
retries both FAA and station reads. Status changes alone preserve the indexes.

### Source files

| Module | Responsibility |
| --- | --- |
| `packages/domain/src/route-text.ts` | Shared delimiters, normalization and feature identifiers |
| `packages/domain/src/route-coordinate.ts` | GPS waypoint formatting and coordinate token resolution |
| `packages/domain/src/radial-position.ts`, `route-identification.ts` | Radial syntax/geometry and snapshot validation; point descriptions, station choices and bounded nearby named candidates |
| `packages/domain/src/route-sequence.ts` | Shared flight sequence for NavLog and planning connections; excludes airport bundle markers while retaining reached intermediate stops |
| `packages/domain/src/route-trip.ts` | Measured leg and trip totals, gaps, landing endpoint and profile extent |
| `src/layers/routes/use-route-flight.ts`, `flight-scheduler.ts` | One planning clock, weather demand, cancellation and the shared primary flight result |
| `src/layers/routes/navlog-rows.ts` | Drawer row labels, true course and magnetic heading |
| `packages/domain/src/route-model.ts` | Draft entries, explicit edit targets and resolved plan types; no runtime dependencies |
| `packages/domain/src/route-draft.ts` | Entry identity, text import/export and boundary adapters |
| `packages/domain/src/route-source.ts` | Shared scopes, source ownership, point requirements and incoming connections |
| `packages/domain/src/route.ts` | Index navigation, orchestrate expansion, match requirements and build connected legs/distances |
| `packages/domain/src/airways.ts` | Published V/T airway paths and inferred airway transitions |
| `packages/domain/src/terminal-procedures.ts` | Airport/transition matching and discontinuous SID/STAR waypoint previews |
| `packages/domain/src/departures.ts` | Airport-attached SID branches, exits and filing-text import |
| `packages/domain/src/tec-routes.ts` | Local airport-pair matching and scoped published children |
| `packages/domain/src/preferred-routes.ts` | Published route imports and typed point constraints |
| `src/layers/routes/draft.ts` | Atomic edits by entry ID |
| `src/layers/routes/expansion.ts` | One-level TEC/airway expansion in place, preserving adjacent airway junctions |
| `src/layers/routes/use-controller.ts` | Draft updates and shared commands for the bar, map and feature details |
| `src/layers/routes/draft-storage.ts`, `use-draft.ts` | Draft and stash validation, versioned draft codec and stale-window checks |
| `src/layers/routes/use-plan.ts` | Resolve current references and normalize draft entries after reference loading settles |
| `src/layers/routes/use-references.ts`, `resources.ts` | Reference demand, incremental merging, resource identity, partial failures and retry lifecycle |
| `src/layers/routes/editor-tokens.tsx` | Entry/token presentation and accessible action buttons; gestures and picker state stay in the editor |
| `src/layers/routes/use-resource.ts` | Recommendation/picker request identity, cancellation, manual retry and reconnect/inventory recovery |
| `src/layers/routes/composition.ts`, `composition-panel.tsx` | Read-only per-entry published components, nested paths and resolution diagnostics |
| `src/layers/routes/identification.ts`, `identification-picker.tsx`, `identification-storage.ts` | Source-preserving description edits, explicit nearby-point replacement, ID controls and unresolved-reference chooser and saved-field validation |
| `src/layers/routes/procedure-picker.tsx` | Shared picker frame, dismissal, form isolation and plate-opening helpers |
| `src/layers/routes/suggestions.ts` | Shared resolution for history, preferred/TEC and saved-route recommendations |
| `src/layers/routes/history/` | Worker client and store, plus history query and draft conversion; offline callers use `client.ts` |
| `src/layers/routes/editor.tsx`, `use-editor-gestures.ts` | Mutually exclusive menus and pickers, reorder and pointer lifecycle |
| `src/layers/routes/use-editor-input.ts` | Text entry, insertion, replacement and focus by entry ID |
| `packages/domain/src/route-geometry.ts` | Cached, bounded great-circle paths shared by rendering, fitting and terrain corridors |
| `src/layers/routes/use-reference-bearing.ts` | On-demand magnetic reference resolution for both the plan and Advise |
| `src/layers/routes/map-layers.ts` | MapLibre source and style installation |
| `src/layers/routes/map-features.ts`, `geometry.ts`, `editing.ts` | GeoJSON construction, dateline handling and edit target identity |
| `src/layers/routes/renderer.ts` | Map synchronization, preview state and drag handoff |
| `src/layers/routes/snapping.ts` | Stable snap selection and bounded retention through missing rendered hits |
| `src/layers/routes/feature-actions.tsx` | Shared detail-panel add/remove controls, derived from the selected feature and current route |
| `src/workspace/map/gestures.ts` | Shared selection, pointer events, long presses and click suppression |
| `src/layers/routes/route-drag.ts` | Route hit testing, dragging, snapping and map control restoration |
| `src/layers/routes/snap-bounds.ts` | One-time capture of rendered snap bounds through MapLibre's public query API |

Keep text helpers and shared types separate from the resolver. TEC resolution
uses preferred-route import helpers, so importing the resolver from those
helpers would create a cycle.

## Invariants

### Drafts and direct edits

- The route rests in one horizontally scrollable row. Click or tap the input
  or a gap, or focus the text field with the keyboard, to wrap the same entries
  over the map. This leaves the map size and route composition unchanged.
  Long routes scroll vertically within the available height. The active field
  stays in view when the on-screen keyboard opens. Click outside or press Escape
  to return to one row. Reduced motion skips the opening animation.
- Swipe across a chip for native touch scrolling or drag across chips or gaps
  with a mouse. A swipe stays a scroll until release. Click or tap a chip for
  actions, or use right-click or the keyboard. Hold for 450 ms to reorder
  within or across rows. Dragging near the scrolling edges scrolls continuously.
  Cancellation or a second finger never commits a move.
- Input is case-insensitive. Whitespace, dots, commas, slashes, hyphens and `>`
  separate tokens outside coordinate pairs and radial definitions.
  `DCT` and `DIRECT` are connectors. Unknown tokens stay visible
  and interrupt resolved legs. Dotted planning connections bridge the known points
  on either side for map and terrain coverage.
- Type latitude first, then longitude. Press Enter to finish a point. Pasting
  a complete pair into an empty entry adds one waypoint immediately. A pasted
  route can mix coordinates, identifiers and line breaks. Route Stash and
  map search use the same coordinate formats.
  - ForeFlight accepts slash-separated degrees (`37.75/-122.5`), decimal
    minutes (`3745.25N/12230.50W`), seconds (`374529N/1223030W`) and
    tenths of seconds (`3745294N/12230305W`).
  - Leidos / 1800WX whole minutes (`3745N12231W`, `4449N/7322W`) allow
    a two-digit longitude. Compact whole minutes with both directions omitted
    (`4449/07322` or `44497322`) default to north and west. Use explicit
    directions for other hemispheres. A single direction letter leaves the
    pair incomplete. ICAO pairs such as `44N073W` can
    omit whole minutes. Compact seconds (`374529N1223030W`) also work.
  - Google Maps accepts decimal degrees (`37.75, -122.5`), decimal minutes
    (`37 45.25, -122 30.50`) and degrees, minutes and seconds
    (`37°45′29″N 122°30′30″W`).
- Both angles must use the same units except for optional ICAO minutes. ZLayer
  checks ranges and signs before rounding to the nearest whole second for the stored
  waypoint. Whole minutes acquire zero seconds. Invalid or incomplete pairs
  stay unresolved.
- GPS labels in the route input, stash, map and fix headings show degrees and
  minutes, omitting seconds without rounding. Fix info includes a full coordinate
  with seconds. Stored identifiers, positions and
  exports retain their full precision. Map labels use an apostrophe for minutes
  from the bundled offline font; other displays use the prime symbol.
- A map-selected feature contributes one usable identifier. Display names and
  empty identifiers cannot create tokens or displace pins. Draft mutations move,
  replace or remove complete entries. Editing a missing ID is a no-op.
- Dragging a direct leg inserts the snapped navigation waypoint, or a GPS waypoint
  at an unsnapped drop. Coordinates use `DDMMSSNDDDMMSSW` tokens (with the appropriate
  hemisphere letters), rounded to the nearest second. These tokens resolve without
  navigation data or feature pins and survive route text export and saved drafts.
  Taps, cancelled drags and stale route revisions do not insert anything.
  A drag preview marks the new bend; the leg itself is the hit target, with no
  midpoint handle. The free preview follows precise pointer coordinates; rounding
  happens when saving the GPS waypoint. Leg movement updates only the bent line
  and marker in a separate source. The original leg stays available throughout
  the drag. Once preview tiles are ready, paint state swaps their visibility in
  one frame; cancellation restores the original without a source reload. Pointer
  moves during initial loading coalesce to the latest coordinate, keeping
  per-move geometry work independent of route length.
  Source-processing failure hides the affected route, comparison or drag source
  and retries its prepared collection once after 100 ms; a later camera settle
  or changed input can retry again. Failed drag uploads restore the original leg.
  Recovery still requires the expected preview feature in loaded tiles before
  swapping paint state. Empty updates hide immediately; teardown cancels retries
  and invalidates late completions. Independent scoped disposers release source
  listeners, retries, map resources and label state even if one cleanup throws.
- Snapping preserves the map's rendered label/icon hits in a box extending 24 CSS
  pixels around the pointer, ranked by anchor distance. A captured entity remains
  eligible while hit, within 36 pixels of its anchor, or within its captured
  rendered bounds plus the 24-pixel acquisition box and a 12-pixel release margin
  when symbol placement or source updates temporarily hide it. Bounds are measured
  once on acquisition, within the acquired world copy and relative to its anchor,
  and never grow with pointer motion.
  Another rendered target must be more than 6 pixels closer to take over.
  Equal-distance initial candidates use
  stable feature identity, independent of map query ordering. Distances use the
  pointer's world copy.
- Dragging an existing GPS waypoint to empty space updates that entry's coordinate;
  dropping it on a navigation feature replaces it with that feature. Its moving
  marker and label cannot snap to themselves. GPS waypoints are removed through
  the token menu. Dragging a published waypoint onto another feature replaces it;
  dropping it clear of all snap targets removes it.
- Route waypoint markers and labels select their navigation feature, including
  airports whose background symbols are hidden at the current zoom. A tap or click
  opens details without editing the route, including in recommendation previews.
  Selection restores source identity and strips route editing and label metadata
  before reusing the feature in details or saved route pins.
  An unstowed detail raises that point's existing marker/halo into the shared focus
  band, below ownship. It shares route-source recovery and keeps the same occurrence
  identity for clicks and editing; stowing restores ordinary drawing order.
  Focus removes the displaced native label/background from collision placement
  and hit testing. Route lines occupy the shared band above area fills and below
  point symbols, retaining the original halo/stroke/drag-pass sequence.
- Right-clicking empty map space (or holding on touch) opens a temporary GPS
  waypoint using the same coordinate details and actions. Its marker lasts while
  that point is selected; viewing or closing it does not change the route.
  Nearby navigation features and route points retain their existing selection menu.
  When plugins offer actions at the point, the shared map menu lists those actions
  alongside the nearby features (or the temporary GPS waypoint). Opening the menu
  alone does not select a feature or inspect weather; movement dismisses it.
- GPS waypoint details preserve existing feature elevations and otherwise include
  approximate terrain elevation in feet MSL, rounded to 10 ft. The lookup uses the finest supported DEM at the saved coordinate,
  independently of zoom and terrain-layer visibility. Saved terrain packages take
  precedence over browsing data; missing heights show **Unavailable** with **Retry**.

### Anchored approaches

Tap or right-click an airport chip and choose **Choose approach…**. Choose
a chart, then a published entry or **Vectors to final (VTF)**, preview it on the
main map and press **Add to route**. No entry is chosen implicitly. The green segment precedes the
airport in one box and shows a compact name plus the entry (for example,
`ILS Y 31 · VTF`). Click it to change the entry, switch approach or view its plate.
The box's × and **Remove approach** detach only the approach.
The airport stays in the route. Reordering moves both together, while replacing
the airport with a different entity clears the attachment. Replacing it with the
same text and feature pin is a no-op and retains its attachments. Duplicate airport
occurrences are independent.

The picker shares Advise's docked panel and map-preview path. It leaves the map
interactive and fits the selected approach into the area beside or above the
panel. Switching entries changes only the preview; **Add to route** or **Replace
approach** commits the selection. Closing the picker, returning to the approach
list, or opening a plate clears the preview and restores the saved route depiction.

#### Saved procedure identity

The attachment stores the catalog airport ID, procedure ID, display name, cycle,
and coded route/entry identity and effective date on the existing route entry.
It survives reloads. A missing or older-edition selection stays visible
and removable; the picker does not silently substitute a different edition.
The picker loads the shared cached procedure catalog and national terminal routes,
excluding deleted procedures and non-approach charts. The `terminal-procedures`
product in `nav/manifest.json` carries `approaches: ZLayerApproachRoutes`,
which `faa-downloader` builds from FAA CIFP primary records. Schema 2 requires
this field. The usual download, caching, edition and offline checks apply.
Legacy exports without approaches still load. To offer approach entries,
[rebuild and publish the products](terminal-procedures.md#build-and-refresh).
Chart title matching is conservative and keeps runway and Y/Z variants distinct.
Combined VOR/VOR-DME/NDB or GPS and VOR or TACAN titles use their conventional
coded counterpart. This does not provide separate GPS/TACAN avionics behavior.
Supported continuation pages and SA CAT I charts retain their original titles
while using their corresponding coded routes. A small set of plate-reviewed
identifier exceptions is restricted to its reviewed data edition. Helicopter
and fixed-wing titles remain distinct. Shared parallel-runway charts can reuse
identical complete source routes; otherwise the picker requires a runway choice
and saves its exact route ID and runway label. Picker and saved-route expansion
use the same association logic. See the
[reviewed associations](approach-coverage.md#reviewed-associations) for evidence and limitations.
Charts with no unambiguous coded counterpart offer **View plate**, not an invented entry.
Entry choices use the published fix names, including coded IAFs within feeder
routes and outbound FC feeder starts even when an IAF role is absent. A procedure
with no other entry and no straight VTF final can expose its explicitly coded
initial IF, labeled `(IF)`, retaining the curved final and the plate's entry requirements.
When a fix starts multiple branches, the next fix distinguishes them
(for example, `SNS via AANNE` and `SNS via ARTYY`). Selecting an internal IAF
omits its incoming feeder leg and retains any coded hold or procedure turn.
Transitions join only to the inbound approach, never to a same-name missed fix.
Reference- and course-constrained reversal joins retain the FAF and intermediate
fixes within the coded turn extent. A feeder can follow one explicit onward
transition; ambiguous continuations remain gaps. Separate ILS DME positions need
the rebuilt navigation export. See the
[geometry validation guide](approach-coverage.md#geometry-lessons-retained-in-the-implementation).
Previously saved regions retain their pinned data; use **Update to latest** to
include approach routes added by a newer export of the same FAA cycle.

#### Map connections and edits

The selected entry decompresses on the map into magenta approach legs, named
fixes/roles and dashed missed-approach legs. The preceding route connects to the
chosen entry, and a subsequent waypoint connects from the last known missed
endpoint (usually its holding fix). VTF starts at the FAF and adds a light 30 NM
final-course extension. A dotted planning connection joins the preceding known
waypoint to the FAF for terrain coverage; loading VTF does not activate a
present-position direct-to. Its workflow follows the entry
selection and final-extension conventions in the [ForeFlight pilot guide](https://cloudfront.foreflight.com/docs/ff/14.10/ForeFlight%20Mobile%20Pilot%27s%20Guide%20v14.10.pdf).

The [HSI](../ahrs/README.md#route-geometry-and-magnetic-reference) uses the
committed route's entry connector and fixed, straight inbound approach legs.
The first VTF leg retains its own extension start so the HSI can match the
depicted final course before the FAF, even when a fix occurs more than once.
The extension adds no measured distance or extra waypoint.

Drag a connecting leg into or out of an approach to insert a waypoint before or
after its airport bundle. The approach stays attached and its published legs stay
intact. The same drag insertion works on ordinary connections beside SID, STAR,
airway and TEC route items. Published internal legs and dotted planning connections
(including the arrival into VTF) do not become editable connections.

#### Leg depictions and limits

This is a route preview. TF/CF/DF show waypoint connections, RF uses its coded
center, and AF follows the published radius around the DME antenna. Arcs with
missing or inconsistent geometry retain a diagnostic and use a dotted planning
connection between their known endpoints. Older exports need rebuilding to
include AF centers and radii. The export also retains airport magnetic variation,
explicit true courses and holding leg times separately from distances.
Approach geometry comes from one ordered interpreter shared by the preview and saved
route. It produces source-constrained fixed spans, declared schematic spans, and
explained gaps. The FAA export preserves scoped station/localizer references,
station declination, radial/range conditions, altitude constraints and leg IDs.
FC legs advance their own coded distance before the following leg is interpreted;
a surveyed CF endpoint within 0.05 NM can absorb distance-field rounding. Older
exports retain the bounded shared-track fallback when both distances agree.
Fixed spans count toward route distance and terrain eligibility; no synthetic
named waypoint is added for an intermediate termination.
Published holds appear as oriented racetracks: initial holds are solid and missed
holds are dashed, with one small outbound direction chevron per racetrack at local
zoom levels. Labels show the suggested direct, parallel or teardrop entry after
`HOLD R/L`, based on the planned arrival course and mirrored FAA entry sectors.
Fix labels show only their names below zoom 10; roles, hold entries and leg lengths
appear at zoom 10 and closer, in both previews and the saved route.
Preview labels retain the connected arrival when switching from VTF or an explicitly
filed entry fix; missing arrival/course information displays `ENTRY ?`. These are planning suggestions
without wind correction, and sector boundaries allow pilot discretion
([FAA AIM 5-3-8](https://www.faa.gov/air_traffic/publications/atpubs/aim_html/chap5_section_3.html)).
Holds, procedure turns, heading intercepts, DME plan-view approximations and
altitude-dependent paths are schematic. Radial/DME conditions use the referenced
station, and successive climbs carry their synthetic endpoint into the next
instruction, including a direct return to the same station. A bounded policy can
adjust climb length to reach the following forward intercept without changing
published courses. Procedure turns retain the coded side, orientation and extent.
The arbitrary missed-climb spline fallback has been removed.
These depictions contribute terrain coverage but are excluded from route distance
and ordinary waypoint decomposition. Dotted planning connections cover remaining
gaps between successive known waypoints without cutting across existing curves
or routing back through attached airport markers. No hold-entry maneuver is drawn. Unknown references,
open-ended legs and inconsistent constraints retain a specific diagnostic.
A trailing open-ended leg cannot become
an ordinary onward leg; a planning connection can still reach the next known
waypoint. Approach children remain owned by the airport bundle and
cannot be dragged or removed individually. Direct to a landing fix can decompose
the remaining approach as described below; otherwise remove/change the bundle
to edit it. Filing text remains unchanged while attached. Legacy chart-only attachments prompt
for an entry before supplying route connections.

Approach fixes reuse an existing navigation fix or navaid when its identifier
matches and its position is within 0.01 NM (allowing reference rounding). Ambiguous
matches keep the coded approach point. Previews follow the same rule, preserving
the existing entity's details and one map label/nearby-picker entry while keeping
each approach occurrence and its role. Older coded pins and saved selections
continue to resolve when a matching navigation entity becomes available.

The [coverage guide](approach-coverage.md) describes dated chart/entry inventories,
source examples, audit commands, reporting exceptions and remaining gaps.
Its automated screening is not full chart coverage or manual validation of every
plate. An unresolved connection still retains subsequent known fixes and
available hold depictions, with a route warning and unknown hold entry when the
arrival is missing. The [geometry design](approach-geometry.md)
describes the shared interpretation and its limits.

### Direct to

With a fresh GPS fix, tap or right-click a resolved route waypoint and choose
**Direct to**. The route starts at a snapshot of the current GPS position, removes
everything before that occurrence, and keeps the target and the remaining route.
Feature details offer the standard **D→** Direct to icon immediately before **ID**.
An on-route feature uses the selected occurrence; an off-route feature asks for
an in-app confirmation, styled like the AHRS stow dialog, before replacing the
route with GPS position → target. Cancelling or pressing Escape
keeps the route. Without a fresh fix these actions are hidden, and the fix is
checked again after confirmation. If the fix becomes stale while the dialog is
open, **Direct to** pauses until a fresh fix arrives. The origin remains fixed as
GPS updates arrive.
Cutting into an airway, procedure or TEC expands the affected remainder into pinned
waypoints; unrelated route items and unresolved suffix entries are retained.
If that expansion would remove a warning or connect across a missing waypoint or
route discontinuity, Direct to leaves the route unchanged and explains the problem.
This includes procedure previews with an open connection to the airport. An intact
published suffix can still be retained, or the target can be chosen after the gap.

Selecting a displayed approach fix and pressing **D→** starts at the current GPS
position, inserts that fix and the remaining landing fixes before the airport in
the route input, and removes the airport's green approach bundle. The missed
branch and VTF extension are removed; entries after the airport stay intact. The
new ordinary waypoints pin the exact coded fixes, including runway points, and
survive reloads with the same approach data available. A missed-approach fix is not a landing target;
remaining gaps, holds or curved legs prevent decomposition because ordinary
waypoints cannot preserve them. An unresolved final endpoint or trailing vector
also prevents decomposition, even when there is no later fix to expose the gap.
Gaps before the target or in the discarded missed branch do not prevent Direct to.
Saved map selections from older approach IDs rebind to their original airport
entry and child occurrence once the route loads, and persist the current fix ID.

### Nearby navaid identification

Every feature, including temporary GPS points, has a blue **ID** button after
the route actions. It lists all eligible VOR, VOR/DME or VORTAC references within
100 NM, using the feature's navigation edition even with navaids hidden or an empty
route. GPS coordinates have no published edition: their references follow the
current regional context, including catalog revalidation and saved region updates.
Saved regions still own their navigation edition.

Stations 5–60 NM away rank first, MON candidates first within that band; other
distances are fallbacks. The top three have thin blue dashed connections, station
labels and a common target marker on the map. Each connection shows MB (magnetic
bearing/radial) and distance in NM. Connections follow great-circle paths. Labels sit at the path midpoint and
follow its local projected direction so short connections retain both values. Nearby directions use separate label offsets;
labels remain upright as the map rotates or tilts. Opaque white casing around the
dark-blue dashes and stronger white outlines around markers and labels keep them
legible over chart markings.

When the route point uses a radial description, its chosen reference is always
drawn as well, even outside the top three or when nearby data is unavailable.
Its blue dashed connection, station/target markers and labels use yellow casing
instead of white. Saved references use their stored station location and readings;
switching to Name/GPS removes this highlight. The selected table button uses the
same yellow trim. A saved true-bearing reference shows TB; magnetic bearings and
published VOR radials show MB.

Station buttons have two rows: identifier/checkmark/MON, then frequency/type.
Together the two lines keep the button at least 44px tall even on narrow phones. Adjacent columns show
station-relative bearing and horizontal distance. Radials subtract the published east-positive station declination
from the true bearing **from** the station. The list shows MB and TB (true bearing)
separately. Older exports without alignment mark MB as unavailable while retaining
distance and TB. Co-located stations are omitted. Distances do not include DME's
altitude component, and these geographic references do not verify radio reception.

Closing ID, opening Info/Plates, selecting another feature or closing details clears
the connections. The view is temporary and starts closed on reload.

### Alternative point identification

Choose **Identify point…** from a route chip to open its existing **ID** panel,
or select a route point and press **ID**. Both paths show the same controls.
Choose its original name or GPS coordinate above the **Nearby VOR/DME** table.
Select a station in that table to use its radial/ground-distance identification;
the selected row is marked. There is no second station list. Select another
station to switch references. Display changes preserve exact position,
entry identity, feature pins, route distance and published constraints. Editable named points acquire an exact pin when identified.

This also works for resolved airway, TEC and procedure children. A multi-point
item offers a numbered point selector. Repeated occurrences within the same
published item have independent descriptions; Direct To and endpoint removal
retain a child’s description when making it an ordinary point. **Nearby named points** separately lists up to twelve
airport/navaid/fix/VFR candidates within 5 NM, with offsets and a replacement
preview. **Use [identifier]** explicitly moves an ordinary editable point to that
feature. Published children and constrained anchors cannot be replaced here;
changing their description never flattens a published route or clears its gaps.

Route input accepts slash radial tokens (`CME/285/54`) and compact tokens
(`CME285054`), with decimal bearing/distance extensions in slash input. Named
fixes and airports can also be origins, independently of nearby VOR ranking or
its 100 NM radius. The [input and geometry rules](radial-distance-plan.md#input-and-geometry)
define default conventions, explicit `R`/`M`/`T` bearings, valid ranges and reference
resolution. Missing references or required alignment remain unresolved; a missing
VOR alignment never substitutes the magnetic model or zero.

Resolved points save their exact coordinate, reference/source snapshot, bearing
convention and magnetic model/time when applicable. Offline restoration or new
data cannot silently move them. The ID panel identifies saved references that
no longer match current data.

Route copy/share uses the destination's syntax. Whole-unit definitions with a
current unambiguous reference export directly where supported: ForeFlight accepts
VOR radials and `M`/`T` bearings; SkyVector retains VOR radial syntax and uses
coordinates for `M`/`T`. Other definitions use coordinates with a visible rounding
offset. Ordinary points export their chosen description. Published routes retain
required names in route export. See the [design and validation notes](radial-distance-plan.md).

### Selection and published route items

- Route tiles omit nested details such as runway and frequency lists. Clicking
  a marker or completing a snap restores the feature from the displayed plan.
  Selection checks the occurrence when present, feature identity, source key
  and revision, including during a comparison preview.

- Nearby features includes planned route points within the picking radius, even
  when their symbols or labels are hidden. Route points are marked with their
  position; repeated occurrences stay separate, while duplicate navigation symbols
  and labels are merged. Right-click or touch-and-hold opens the chooser, including
  when the hold begins on a draggable route waypoint.
- The same feature detail panel offers a red **Remove from route** action before
  **Add to end of route** whenever that feature is in the current route, including
  departure/destination airports and airway/procedure/TEC children. Selection through
  search, background symbols and route markers uses the same membership check.
  Repeated occurrences remain distinct; after removing the selected occurrence,
  the panel continues to offer removal if another occurrence remains.
- For a point supplied by or anchoring a published item, Remove offers both
  **Remove only this point** and **Remove entire route item**. Point-only removal
  replaces the affected published items with their other displayed points as direct,
  pinned waypoints; adjacent airway chains expand together. The menu explains this
  conversion. If an affected published item has unresolved points or diagnostics,
  point-only removal is disabled with its reason; whole-item removal remains an
  explicit choice. The edit command enforces the same guard. Unrelated input and entry identities stay intact. Whole-item removal
  uses the same edit as removing that token in the route editor.
- The token menu's **Show composition** opens a read-only panel for TEC codes,
  airways and resolved SID/STAR shorthand. TEC details retain the published text
  and segment types (including vectors), with nested airway and procedure waypoint
  paths below. Airway paths reflect the entry, exit and direction used in this route;
  procedure gaps, partial branches and resolution issues remain explicit. Coded
  SID/STAR selections show their chosen runway/branch and ordered fixed, schematic
  and gap spans. A coded vector ending is not labeled as an unselected branch. Details
  come from the current plan without another lookup or route edit. Repeated names
  use the selected entry's identity, and replacing/removing that entry closes its
  details. Escape, Close and installed-app Back dismiss the panel and restore token focus.
- The composition panel's **Expand** replaces the selected TEC or resolved airway in
  place by one level. A TEC becomes its immediate published entries, keeping
  airway and procedure shorthand intact. Each airway can then be expanded separately.
  Expanding an airway inserts its resolved, pinned waypoints in the flown direction; inferred
  junctions remain explicit so neighboring airways stay intact. Existing endpoint
  chips are not duplicated. Unresolved TEC children remain visible after expansion;
  incomplete airways cannot be expanded. Other entries and their attachments retain
  their identities, and stale actions cannot rewrite a changed draft.
  The button remains visible but disabled with an explanation when expansion is
  unavailable, including procedure paths that cannot be represented by ordinary
  waypoints. Expansion closes the panel and focuses the first resulting item, or
  its airport when a SID becomes an attachment.
  TEC children retain their immediate child index during resolution. On expansion,
  identification choices are assigned to that child and re-keyed for its own
  repeated-point occurrences; a description never spreads to another visit.
  SID attachment transfers those choices to its airport entry as well.
  Airport aliases keep their resolved airport pin when expansion removes the
  TEC constraint, so a same-named navaid cannot take over the endpoint.
- The token menu's **Replace route item** opens a selected inline text field.
  Enter, a delimiter, or leaving the field commits; Escape or blank input cancels.
  Changed text clears only that entry's old feature pin; unchanged text preserves
  it. Pasting several identifiers replaces the item with that segment. The edited
  entry retains its ID, and a removed or externally changed target cancels the edit.

### Resolution

- Ordinary waypoint pins choose a specific feature. Published airway/procedure
  constraints still apply: a pin cannot replace a required airway identifier, and
  a junction must satisfy both incoming and outgoing point types.
- Direct entries prefer a primary identifier over another feature's alias:
  `SFO` selects the navigation aid, while `KSFO` selects the airport. Unambiguous
  airport aliases still work. Proximity only breaks ties after that preference;
  a VOR test transmitter does not displace a navigation aid with the same identifier.
  Stable feature IDs break remaining ties.
  SID/STAR airport matching follows the same rule, and explicit feature pins win.
  Airport identifiers such as `T67` work at endpoints; an interior identifier shared
  with an airway defaults to the airway unless pinned to a feature.
- A TEC code matches its immediately adjacent airports and published direction.
  This restriction is local to that segment; ordinary entries can precede and
  follow it, and multiple TEC segments can share an airport. Ambiguous definitions
  are errors. Typed published waypoints must have unique stable identities.
- TEC children retain their originating entry throughout resolution; geometry,
  diagnostics and nested ownership need no remapping. An unresolved internal
  component is named alongside its parent TEC code in diagnostics. Internal TEC/airway/procedure
  geometry cannot be dragged as independent tokens. Their detail panel can remove
  an individual displayed point by expanding the affected segment. Explicit airports
  and ordinary connecting legs remain draggable.
- SID/STAR filing shorthand uses its immediately adjacent airport, including
  intermediate stops. Expanding a TEC preserves that airport context without
  flattening the procedure. Wrong-airport and missing-transition diagnostics
  remain explicit; a later intact departure survives direct-to edits before its stop.
- Unknown or unavailable points, missing airway segments and procedure
  discontinuities retain their diagnostics. Dotted planning connections bridge known
  points for map and terrain coverage. A missing feature pin never falls back to a
  different feature. Reported distance is the sum of resolved legs.

Adjacent airway tokens form one bounded chain between entry and exit fixes. Traversal
can run in either direction but cannot cross a published gap or disconnected
geographic component. Within one component, a repeated fix identifier or duplicate
edge in either direction makes that portion unusable. Unaffected sections remain
available. The shortest valid shared transition is inserted internally and
equivalent flown paths use the first crossover in the direction of travel. Equal-cost
candidates with different paths require an explicit transition fix.

TEC syntax is a client rule, not a universal filing rule: `KSNA CSTQ9 KSMO KVNY`
expands the published KSNA–KSMO segment and continues to KVNY. Conditions remain
visible without claiming eligibility or clearance. The source is the
[FAA Preferred Routes database](https://www.fly.faa.gov/rmt/nfdc_preferred_routes_database).

### Edit lifecycles

Route previews, replacement and preview cancellation submit immediately to
MapLibre; no queued frame may restore an old preview. Equivalent previews,
labels and unchanged alternatives skip writes, while changes in editability
invalidate the primary. Snapping and committed drops remain synchronous.

- Resolved editable waypoints and legs carry explicit edit targets. Map hit
  properties contain the target entry ID and plan revision; a stale worker result
  cannot edit the current plan even when coordinates are unchanged. New plan
  revisions cancel map drags, editor menus and reordering. Inline insertion follows
  its entry ID through data refreshes and resets if that entry is removed.
  Pointer cancellation/lost capture and teardown release timers, capture and listeners.
- Map drags also cancel on Escape, window blur, and release outside the canvas.
  Gesture cancellation clears pending long presses, restores only the map controls that
  were enabled before the drag, and cannot commit the last preview. Mouse and
  touch releases finish only their own gesture; releasing another mouse button
  does not finish a left-button drag. Map drops and chip reorders use the final
  release position, including when the last move event was coalesced. A release
  cannot start a map edit without an active drag preview. If the pointer stays
  at its last previewed position, release preserves that preview's drop target
  even when rendered query results change. A new physical press clears click
  suppression immediately; compatibility mouse events from the preceding touch
  release remain suppressed. Route-only refreshes leave independent empty-map
  long presses intact.
- Direct-to and point removal share `sameRouteDraft` to reject stale actions
  consistently, comparing entry identity, text, exact feature pins, and every
  approach/SID selection field. Re-resolution with an unchanged draft remains valid.
- Recommendation overlays carry no editing targets. Selecting a shared geometry
  still preserves the selected route's metadata. Details include every TEC segment.

Snapped edits pin the exact feature ID; coordinate insertions remain self-contained
tokens. Multi-touch cancels edits, and dateline geometry and route fitting share
the same longitude-unwrapping rule.

## Route actions

The Route icon and label open a menu for Show/Hide NavLog, Reverse Route, Copy Route, native Share when supported,
Open in ForeFlight on iPhone/iPad, Save Route, Manage Routes, and Clear Route. On phones the menu trigger
starts the second row before Advise. Wider layouts keep it before the input.
Route, Advise and Fit use compact 32px buttons on every device.
Clearing returns focus to the empty route editor. Clipboard failures offer selected
text for manual copying. Exports expand airport-attached SIDs to `SID exit` and
resolved TEC designators to their published route text. Resolved airport aliases
are exported with their canonical airport identifiers so removing TEC context cannot
turn an airport into a same-name NAVAID. Exports preserve unknown entries, and use ForeFlight's Maps URL scheme for the
app handoff. **Open in ForeFlight** automatically uses ForeFlight coordinate
syntax. When the route has a profile, the menu warns that route text omits
altitude settings. Route Stash keeps those settings. The menu does not detect
whether ForeFlight is installed.

### NavLog drawer and flight totals

**Show NavLog** reveals a compact drawer below the route input without resizing
the map. Its bezel tab remains visible while stowed, including before the first
opening, and toggles the drawer. The visible tab stays 24px high and 72px wide
on larger screens. On phones it shifts left and narrows to 64px to clear the map
zoom controls; its transparent tap area extends to 44px high on touch devices.
Drag the open drawer's bottom tab down to show more rows or up to return to
the default height. With the tab focused, Up and Down resize by 32px and Home
restores the default. The drawer grows only as far as its content and available
map height allow, keeping the tab reachable. The preferred height survives
closing and reopening the drawer until the route bar unmounts.
The Route menu also toggles NavLog. Closing
with the bezel or Escape returns focus to the opener, either the tab or the Route
button. The drawer builds rows and magnetic headings on first opening.
Closing retains rendered rows and scroll position through the animation.
Edits while stowed update the flight summary, and reopening builds rows from
the latest plan. The open drawer follows route edits,
uses the shared panel scrollbar, and keeps its column headings visible while scrolling.
Waypoint names share the route chips' type colors: ice blue airports, soft gray fixes,
lavender navaids, slate NDBs, and amber VFR waypoints. Procedure groups remain green.
Subtle alternating backgrounds across waypoint rows help track course and distance.
The header, table cells, profile notes and footer share a 12px horizontal inset.
Phone layouts retain that inset and scroll the table rather than compressing cell
padding. Rows remain 32px high. Navigation values, including time, distance and
fuel, use 12px tabular text; 11px is reserved for column labels, units and secondary
metadata. Metric columns include their padding when sizing to long values.
Rows describe the incoming leg at each expanded waypoint occurrence. **MH/TC**
pairs the average wind-corrected magnetic heading with the original true course.
Heading has an explicit true-north fallback when magnetic data is unavailable;
curved and composite paths show **Varies**. The centered **GS/Wind** heading labels
average groundspeed and compact head/tailwind arrows. **Leg (Time/NM/G)** and
**Total (Time/NM/G)** keep time, nautical miles and US gallons on one line.
Leg and Total each size their shared numeric grid tracks from the longest formatted
values in that column. Values are centered in those tracks so unused digit space
does not gather on one side of the slashes. Slashes use their natural width with
1px gaps; longer values widen the table instead of overlapping. The wind indicator
reserves space for its partial-coverage marker. Long published procedure restrictions
truncate within the waypoint cell; the full text remains in its tooltip and
accessible content, and cannot paint over altitude or navigation values.
The summary after **Fit** reads the trip endpoint from the same rows as NavLog.
It keeps distance, time and fuel visible on phones too. The NavLog
header shows wind availability. During loading or partial failure the summary,
table and cruise comparisons all identify totals as covering known legs only.
The header wraps its status and Retry action without clipping. Wind errors stay
in an expandable **Wind failure details** block; **Wind source & timing** exposes
departure and HRRR run times without requiring hover. Footer units use metadata
type, while empty states and warnings use the shared supporting-text role.
Unresolved route issues expand in place to show their full messages. These
disclosures work by keyboard and touch and remain within the panel while the
numeric table scrolls horizontally.
NavLog disclosures use the shared compact 32px summary with 4px between footer
items, matching the density of its controls. Expanded source fields share label
and value alignment. Long labels may increase the row height instead of clipping.
The footer explains units and wind arrows; partial coverage stays in the status
and each affected wind indicator's tooltip and accessible label.
Distances use resolved route geometry, with gaps,
VTF and missed-approach sections identified. Attached airport markers do not
become extra flown legs. Map planning connections and NavLog share the same
flight-sequence calculation: departure bundle markers are omitted unless an incoming
leg actually reaches that airport as an intermediate stop. Table distances show known connections only; holds and
schematic paths are excluded. The profile separately estimates displayed procedure
paths, direct connections across unresolved routing, and one circuit per hold.
Its graph supports horizontal zoom/pan, nested terrain corridor lines, and
hover/tap inspection with 100%/50%/25% clearance at the selected distance. A
vertical bar reaches the inner 25% terrain line, and a matching map marker
identifies that route position without moving the camera.
The altitude column distinguishes calculated crossings from manual requirements.
Min and Max define crossing limits. Equal values set an exact onward level.
Timing places the change between levels, and Climb applies to the incoming leg.
The graph ends at the approach endpoint for a trailing missed approach.
A collapsible profile
above the table uses saved aircraft performance and optional terrain data through
the plugin bridge. See [altitude planning](profile.md) for the calculation,
persistence, corridor and [time/fuel assumptions](profile.md#time-and-fuel).
[Forecast winds](winds.md) describes the AWC bridge, interpolation and limits.

### Reverse, copy and save

**Reverse Route**, immediately below Show/Hide NavLog, reverses the entire draft's
entry order, including input committed when opening the menu. Entry identities,
exact feature pins, coordinates, unresolved tokens and airport-attached procedures
stay with their entries, just as when reordering individual chips. Published
procedures retain their own direction; reversal does not turn a SID into a STAR
or reverse an approach. The map and NavLog resolve the new order, which persists
on reload. The action is disabled for fewer than two entries.

**Copy Route** and **Share…** each expand a format submenu on desktop, iOS/iPadOS
(including the desktop-style iPad user agent), and Android. Share passes the
selected format to the native share sheet. Arrow Right opens either format menu;
Arrow Left or Escape returns to its parent action, and a second Escape closes the
route menu. Clipboard fallback text uses the chosen format. Cancelling native
sharing keeps the format menu available for retry; a failure offers Copy Route.

**Save Route** prefills the optional name from the first and last waypoint, such as
`KSFO to KSJC`, and selects it for easy replacement. A single-waypoint route uses
that waypoint's label; coordinates use the same readable labels as the route input.
The suggestion is set once when opening Save and can be edited or cleared.
Saving captures a snapshot of the current draft, including pending input,
exact coordinates, pinned waypoints, and attached
SIDs and approaches. Empty names stay hidden. **Manage Routes** opens the **Route Stash**,
where Load replaces the active draft. Edit changes
a saved route's name or filing text without changing the active draft; unchanged
entries retain their pins and procedure attachments. Name-only/equivalent-text
edits reuse the draft. Matching removes an unchanged prefix and an unambiguous
suffix, then caps the remaining table at 1,048,576 cells (4 MiB). An edit beyond
that budget asks for smaller edits and leaves the save untouched. Repeated
waypoints retain the existing occurrence-matching rules. Remove deletes the saved route, and
Move up / Move down persist the list order with buttons usable by touch and keyboard.
The search field filters saved names and filing text without regard to case. Each
space-separated term must match, so an origin and destination can find routes with
intermediate waypoints. Search text is indexed when the stash changes; typing only
filters those strings and hidden routes do not resolve or render their chips. The
filter stays while editing and returning to the list, and clears when the dialog
closes. With a filter, Move up / Move down swap adjacent matching saves while leaving
hidden saves in place. Clearing the filter restores the full list.
The dialogs use the shared confirmation typography, native modal focus handling,
and a scrollable list that fits phone and tablet screens; search remains above the
scrolling list.
Saved-route and save-preview chips resolve against the current routing catalog
and use the route input's entity colors, including pending and unresolved states.
The stash loads those references even when the active route is empty; classification
is display-only and never rewrites the saved draft, pins or procedure attachments.

### Sharing and coordinate formats

The [Web Share API deliberately hides the chosen destination app](https://www.w3.org/TR/web-share/#privacy-considerations),
so a PWA cannot switch formats after the user picks an app in the system sheet.
Choose the destination's format before sharing, or use **Open in ForeFlight** on
iPhone/iPad for a direct handoff with automatic conversion.

| Copy / share format | Example coordinate | Precision |
| --- | --- | --- |
| ForeFlight | `374529N/1223030W` | Seconds |
| SkyVector / ZLayer | `374529N1223030W` | Seconds |
| ICAO / 1800WX | `3745N12231W` | Rounded to whole minutes |

Formatting changes only exported coordinates; the draft retains seconds. All
formats retain route endpoints, airway/procedure identifiers and unresolved
entries, and expand resolved TEC shorthand. The ICAO choice is a coordinate
format for route text, not a complete ICAO flight-plan message or validation of
Item 15 filing grammar.

Each coordinate form above can be pasted back into the route input or stash editor.
ForeFlight and SkyVector seconds round trips preserve position; ICAO reimport keeps
the exported whole-minute position and cannot recover the discarded seconds.
Saved entries use the existing compact seconds identity and storage schema; loading
supported coordinate aliases normalizes their text while retaining entry IDs,
feature pins and attachments. Subsecond precision is lost on import.

Format references: [ForeFlight coordinate entry and filing](https://support.foreflight.com/hc/en-us/articles/206074628-How-can-a-latitude-and-longitude-waypoint-be-filed),
[SkyVector format in Little Navmap's coordinate guide](https://www.littlenavmap.org/manuals/littlenavmap/release/latest/en/COORDINATES.html),
[Leidos web help, ICAO Route of Flight, p. 87](https://www.1800wxbrief.com/Website/resources/help.pdf),
[Google Maps coordinate entry](https://support.google.com/maps/answer/18539),
and [FAA ICAO coordinate conventions](https://www.faa.gov/air_traffic/publications/atpubs/fss/AppendixA.htm).

## Recommendations

**Advise** uses the first and last draft entries as airports; intermediate entries
do not affect lookup. Rows appear in **Frequency**, **Preferred**, **TEC**, then **Route Stash**
sections. Frequency shows the historical snapshot's observation dates and filed-route
counts, with an aircraft engine-category filter. FAA/ICAO aliases and equivalent
text are combined; percentages use all matching counts, including undisplayed rows.
These are filings, not verified ATC clearances or a rolling 30-day window.

Route Stash matches saved routes on this device with the same ordered airport pair,
using FAA/ICAO aliases and exact endpoint pins. Ambiguous or missing endpoint identities,
other destinations and reverse-direction routes are excluded. Saved names and list
order are retained; the aircraft filter applies only to Frequency. Preview and Use
keep the complete saved draft, including coordinates, VFR waypoints, pins and attached
procedures. Unknown intermediate entries remain visible as partial or unresolved
routes. Looking up a save never rewrites it. The section refreshes on saves, storage
events and window focus; an unreadable stash offers its own retry without hiding
the other recommendation sources.

Airport-pair lookup indexes FAA/ICAO aliases and stable IDs once per immutable
airport feature array. Ambiguous aliases and duplicate IDs remain unresolved;
replacing the navigation snapshot builds a fresh index. Stash matching reads only
the first and last entries of each save, so repeated lookups scale with the number
of saves rather than saves multiplied by the national airport count. Weak references
allow indexes for discarded snapshots to be collected.
`node --import=tsx tools/benchmark-route-stash.ts` measures initial and repeated
lookups with a synthetic 20,000-airport catalog and increasing stash sizes.

Published typed imports require a unique stable identity for every waypoint;
missing or ambiguous reference data disables import instead of dropping the
constraint. Published endpoint NAVAIDs are preserved even when an airport shares
their identifier. Text-only historical recommendations use ordinary parsing and
retain unknown procedure identifiers for the editor to flag.

Opening Advise previews up to five distinct paths in section order, initially
highlighting the first with normal route styling and fading alternatives to gray. Selecting a
row highlights its path without editing the draft; **Use** loads it and closes the
list. Closing without Use restores the editable route. Matching paths share an
overlay and map number. Only the selected row is highlighted and supplies the
preview's labels and procedure details.
Overlay identity includes resolved legs, dotted planning connections, final-course
extensions and schematic procedure depictions. Equal resolved legs alone do not
merge paths whose displayed planning geometry differs. Routes with no resolved
legs remain listed and usable, but do not offer a recommendation map preview.
Procedure segments remain dashed; dotted planning connections bridge known points
across unknown segments, and partial previews are labeled. An exact, unique historical TEC code can use the current FAA definition,
labeled **current TEC** while retaining the original filed text and counts.

The camera leaves room for the list, which becomes a bottom sheet on phones.
Restoring an open list preserves the saved camera. Panel state, aircraft filter,
selection, expanded conditions and row limits persist locally. Condition disclosure
preferences retain the latest 128 entries; saved routes and drafts are not subject
to that browsing-state limit. See
[workspace persistence](../../../docs/data/contracts.md#workspace-persistence). Recommendation sources
load independently and share national references with the planner and
[regional downloads](../../../docs/features/offline-storage.md).
Open recommendation and procedure views retry when connectivity or saved-file
inventory changes, and offer manual retry for failed sources. Their shared loader
retains usable data during and after a failed retry of the same source; recommendation
rows stay usable alongside the retry message. It hides results immediately when
the complete resource/query identity changes, and ignores late results after a
view closes or changes source. Shared reference downloads keep their own lifetime;
route-history queries receive the view's cancellation signal.

The main planner starts reference demand with the first draft entry and publishes
each validated navigation or optional route product as it arrives. Available
waypoints gain their entity colors and connected legs render while unrelated
fixes, airways, terminal procedures or preferred routes are still loading. The
loading status remains until the round settles, then reports any partial failure.
Incremental results preserve catalog order, retain healthy data during retries of
the same source, and cannot update a cleared, unloaded or replaced route view.
Acquisition state tracks whether a round is pending separately from the displayed
availability status. Automatic radial-position capture and departure attachment
wait for a successful round, including any retries. A missing product could
still hide a second station with the same name. Legacy climb migration also
waits for unresolved entries to clear and uses the final attached legs.
Progress and completion use the same merge path. Unchanged products keep their
object identities and healthy references remain available after a failed retry
of the same source.

The main planner retries partial data only while online and the document is visible,
with delays of 3, 6, 12, 24, 48 and then at most 60 seconds. Hiding the page clears its
retry timer. Resuming a failed view, reconnecting or repairing saved files retries
immediately and resets the backoff; healthy immutable products remain shared.
Initial cached-data loading still works offline or while hidden.

## Persistence and compatibility

Version 2 persists the entry array through the routes storage scope as
`zlayer-plugin:routes:draft`. Core reads the former `zlayer-route-draft-v1` slot
only when the namespaced record is absent and copies validated intent on read. Version 1
text and index-based pins migrate once on read. Subsequent reloads preserve entry
IDs. Invalid duplicate IDs or malformed entries are rejected, and storage failures
do not disable in-memory editing.

Each window remembers the last draft record it read or wrote. Before saving
a changed draft, Routes checks that record again. If another window replaced
it, local edits remain in memory. **Load other draft** reads the latest stored
version. **Keep this draft** explicitly replaces the conflicting version.
**Save Route** can preserve the local copy independently in Route Stash.
The draft check and synchronous write are separate storage operations, so
simultaneous writes can still race.

The route stash is stored separately on this device under
`zlayer-plugin:routes:stash` as `{ version: 1, routes }` through a core storage slot.
The former `zlayer-route-stash-v1` slot is read only when the new record is absent;
the next successful locked mutation writes the new slot. Opening the stash is read-only. Each saved route contains a
stable ID, optional name, and a structured draft; entry validation is shared with
active-draft persistence. Mutations read the latest saved list, and only publish
success after storage accepts the write. Unreadable records are left untouched.
A Web Lock covers each complete read/change/write so simultaneous windows cannot
overwrite unrelated saves. If another window holds the lock or browser coordination
is unavailable, the operation reports an error without writing. Dialog actions are
disabled while a write is pending. Saves refresh open stash views in the same window,
and storage events refresh them across tabs. Edits and deletions compare the
displayed record with the latest one under the lock. Both reject a changed or
removed route even if a storage event has yet to arrive. Site storage reset
also clears the stash.

The resolver still accepts filing text with optional legacy pins at the import
boundary. The application passes structured drafts directly. Published imports
resolve their typed entries once and attach pins before entering the draft or a
TEC segment. Recommendation airport-pair lookup has a derived pin adapter; there
is no separately maintained pin map in application state.

## Deliberate limits

This is a route planner and waypoint preview, not a complete flight-plan grammar
or clearance validator. Airway expansion currently supports V/T identifiers.
Coordinate input supports the latitude/longitude formats above and the documented
reference-bearing/distance forms. Speed/level annotations and other filing
constructs are not parsed.
After primary identifier matching, unpinned ordinary identifiers use the existing
layer-priority/nearest-previous selection heuristic; published ambiguity is handled
more conservatively.

Route actions have no application-level Undo/Redo history. Loading a saved Route
Stash snapshot restores that draft, including its attached approaches and pins.

SID/STAR selection attaches an explicit runway/branch and enroute transition to
its airport; see [procedure previews](terminal-procedures.md). Coded selections
use the available fixed geometry and declared schematic depictions; manual
vectors and unresolved constraints remain gaps. Legacy NASR filing previews
join published waypoint coordinates without reconstructing the full procedure.
Direct legs and dotted planning connections use great-circle samples no more
than 20 NM apart, shared by the map, route fitting and terrain/obstruction
corridors. Direct-leg paths are cached by immutable leg identity; explicit
procedure geometry is preserved. Route fitting includes curved planning connections
across unresolved gaps, starting at a maneuver's open end when supplied.
Exactly antipodal endpoints have no unique course and use a deterministic plane
for display.

Regression coverage lives in the domain route/airway/TEC/procedure tests and the
application draft, persistence, lifecycle, editor gesture, map gesture, geometry
and recommendation tests. `npm run verify` runs type checks, tests and production
builds. The local fixture `/test/browser/routes.html` supports browser checks of
paste, insertion, removal and reorder at desktop and touch-sized viewports.

Specs that open the route editor or map import `test` from
[`route-test.ts`](../../../test/e2e/route-test.ts). A fresh Helium process
can reload its first local page even without the route application. When the
configured executable is Helium, each worker opens a disposable page and
checks the local icon before starting interactions. Only that check can
retry during startup. An interrupted edit still fails the test. To check
cold starts, run the approach and Direct To specs with `--repeat-each`.
