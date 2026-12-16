# NavLog altitude profile

[Routes](README.md) / Altitude planning

The NavLog keeps its compact waypoint rows and adds a single-line **Alt MSL**
column. Click a value to edit the crossing altitude at that occurrence and the
cruise target and minimum altitude for its explicitly named incoming leg (`A → B`).
The first point has only a crossing field. Exact, at-or-above and at-or-below crossings use
`at`, `above` and `below` in saved intent. Empty fields restore automatic planning;
Reset removes the fix crossing and the incoming-leg choices. Authored crossings
use primary text; calculated crossings use muted text. A dot indicates an
incoming-leg altitude or climb override.
The leg minimum applies throughout that leg, including its starting and ending
fixes. A waypoint's at-or-above crossing applies only at that fix. To keep
`CAINS → 374151N1190040W` at or above 11,500 ft, open the coordinate's altitude
editor and set the **incoming leg minimum altitude** to 11,500. Other legs retain
automatic planning. Constraint conflicts remain visible even with the graph collapsed.
The altitude button fills its cell. Waypoint rows remain 32px high. The existing
**Leg** and **Total** columns share compact [time, distance and fuel values](#time-and-fuel).
On narrow screens,
the table scrolls horizontally; heading, GS and metric values stay on one line.
The profile and footer stay within the viewport while the table moves. The
aircraft button shows only the shared settings icon when the profile is at most
720px wide. At 640px and below, Profile and aircraft settings share the first
row. Cruise and ETD inputs align side by side below, with labels above them;
Now sits beside the ETD label. These choices follow the panel's
available width, including on tablets. NavLog reserves at least 220px of height
when space allows, bounded by the live workspace height. Its content scrolls
vertically in short landscape windows and when the keyboard reduces that space.

**Profile** above the table expands the graph; it starts collapsed and remembers
the choice. The default cruise altitude, ETD and aircraft settings stay accessible
while collapsed. The aircraft button shares the application's settings glyph.
**ETD** accepts a UTC date and 24-hour time as `YYYY-MM-DD HH:mm`; Enter or leaving the field
applies it. Invalid or past input shows an error without changing the flight.
The separate **Now** button resets to the current instant and resumes the live
clock. Typed departures return to Now when they elapse, including after app
suspension. The controls align with Cruise, with **UTC · Synced with Weather**
below them: changing ETD updates Weather's timeline, and changing the timeline
updates ETD. A typed time survives field changes and unavailable forecast data;
route winds interpolate within coverage. Unloading AWC disables the controls with
**Enable AWC Weather**.
When Terrain uses **Route + Clearance**, its **Cruise altitude** control and the
NavLog edit the same route-owned default cruise altitude through the plugin
bridge. Entering that mode reads the current route value; it never replaces the
route with a previously selected terrain altitude. Terrain's map coloring uses
that same value. The linked control accepts the route's −1,500–18,000 ft range
and preserves fractional input. Viewport clearance keeps Terrain's independent
altitude, and Elevation mode has no altitude comparison. If Routes is unloaded,
Terrain returns to its independent control; reconnecting uses the current route.
Submitting an unchanged cruise altitude from either control leaves route identity
and the completed wind solution intact.
Dialogs use core's native modal lifecycle and shared buttons/fields. Escape
closes the editor first and returns to the still-open NavLog.
The toolbar and editors use slim 32px controls, including on touch screens. The
altitude editor keeps Reset, Cancel and Apply in one footer row.
The title and action row stay visible while the form body scrolls on short screens.
Long fix names and help text wrap. Aircraft storage/save errors sit above the
actions, preserve the entered values, and remain visible without scrolling to
the end of the form. Performance assumptions use a native disclosure; fuel
inheritance guidance stays beside the performance fields.
Editor guidance uses 12px supporting text; units and secondary metadata use 11px.
Disclosures use the shared slim summary, with the same density in source notes,
failure details and aircraft assumptions. Profile status, selection and warning
blocks align to the NavLog's 12px horizontal inset. Plot axes and the terrain
legend use 10px text; airspace and clearance labels use 11px.

Profile issues use a named **Altitude planning** section with separate messages
and a wrapping **Clear unmatched** action, including while the graph is collapsed.
Terrain loading, partial coverage, refresh failure and disabled-provider states
have their own status row and recovery action. Error details are available through
a native disclosure, and disabled Terrain explains how to enable it. These states
use shared content roles and semantic caution colors.

Width, Zoom and Terrain share a compact label-column width so the first legend
swatch and both slider tracks start at the same horizontal position, including
on phones. The selected terrain range appears after its slider.
The graph supports horizontal **1–32× zoom** using its compact slider, −/+
buttons, mouse wheel or a two-finger pinch. Drag with a mouse or one finger to
pan. Horizontal wheel scrolling (or Shift+wheel) also pans; **Fit** restores the
whole route. With the graph focused, +/− zoom, arrow keys pan and Home fits.
Wheel and pinch zoom around the pointer or fingers. Plot content clips at the
axes, and fix labels remain spaced by their displayed positions.
Gestures are confined to the graph; the surrounding NavLog remains scrollable.
Zoom does not edit the route or resample terrain. It retains the existing bin
resolution, survives altitude/corridor changes, and resets when route geometry
changes. View position is not persisted.
The chart measures its container before the first paint and then observes size
changes, avoiding an initial redraw from a guessed chart width. Background wind
refreshes retain the completed profile until its replacement is ready; see
[forecast refresh behavior](winds.md).

## Altitude calculation

Routes owns the UI and user intent; `packages/domain/src/route-profile.ts` owns
the framework-free calculation used by both the table and graph.
`route-profile-geometry.ts` adapts the existing map geometry into ordered profile
distances, without changing the route's measured legs.

The optional plugin bridge exposes the completed solution as the read-only
`RoutesApi.flightProfile` store. The always-mounted RouteBar publishes the same
wind-adjusted profile used by NavLog, including when its panel or graph is closed.
Glide consumes this store for local route altitude without another profile or wind
calculation. Background refreshes retain the completed solution; route edits and
provider changes follow the same invalidation rules as the displayed flight.
Consumers share the domain's altitude interpolation and preserve unsolved gaps.

- The default cruise target applies to legs without an explicit override.
  A leg override begins at its starting fix and does not propagate to other legs.
- Crossing constraints apply only to their selected point occurrence. They bound
  the calculated path without changing a user's cruise target.
- A leg minimum bounds both endpoints and the complete leg path. Earlier legs
  climb as needed to meet it, and later legs resume automatic planning toward
  their own targets and crossings. A minimum above cruise raises the path without
  rewriting the saved cruise target. Removing the minimum restores automatic
  planning. It is a user-selected bound, not a published MEA or terrain guarantee.
- Cruise climb is the default for departure and enroute climbs; there is no
  route-wide climb selector. There is no automatic Vx/Vy/cruise switch
  at a waypoint or an assumed departure height. In the altitude editor, **Leg
  climb** selects Default · Cruise climb, Vy, Vx or Custom. Default uses the
  aircraft's cruise-climb data; a named preset reads its speed/rate from the route's aircraft
  snapshot. Custom stores KIAS and ft/min only for this directed leg. The editor
  shows the effective speed and rate, and expands numeric fields only for Custom.
  Overrides affect climbing portions, not level flight or descent. Missing
  selected preset data remains an explicit issue rather than silently falling
  back. Choosing Default removes only the climb override; Reset removes all
  choices in this editor. A saved explicit Cruise climb choice opens as Default
  and is removed when applied, since both use the same aircraft performance.
- Selected SIDs identify departure airports; if none are selected, only the first
  route entry is a departure when it is an airport. Selected IAPs identify landing
  airports; if none are selected, only the last route entry is a landing when it
  is an airport. The two fallbacks are independent. Either a SID or an IAP
  identifies an intentional ground stop. A STAR alone describes arrival routing
  and does not select an intermediate landing.
- Known elevations at those operation airports provide endpoint altitudes unless
  an explicit crossing overrides them. All other airports are enroute fixes, so
  they follow cruise planning instead of forcing a descent to field elevation.
  An enroute route start begins at its leg's cruise target. A departure with
  unknown elevation, or a section after a leg with unavailable performance,
  requests an explicit starting altitude. When a selected procedure replaces its airport marker, a runway
  departure start or approach landing endpoint uses known airport field elevation
  as an estimate. An arbitrary MAP fix never inherits field elevation. An explicit
  crossing at the runway overrides this estimate.
- When a required minimum leaves too little distance to descend to an automatic
  airport/runway elevation, keep the selected descent rate and show a solid path
  ending at the reachable altitude above the airport. The calculated crossing
  and a message give the arrival altitude and height above field elevation.
  The planner does not steepen the descent or add distance. An explicitly authored
  crossing remains a hard constraint; it can still make its interval unsolved.
- Forward and backward reachable intervals check whether crossing constraints can
  be met. Each leg then follows a path toward its target within
  climb/descent limits and the required endpoint altitudes. Climb toward cruise
  starts early; descent from cruise meets the endpoint late. A short leg retains
  its achievable peak and reports **Cruise target not reached** when a connected
  solved section never reaches default cruise. Dividing a normal climb or descent
  at automatic fixes does not add warnings. An explicit leg target is checked on
  that leg. Ordinary approach descent does not warn about missing default cruise;
  an explicit approach-leg target still receives the feasibility check.
- Incompatible crossings and leg minima retain the user's values and name the
  conflicting interval. Only the interval between incompatible bounds has no
  fabricated path; feasible sections before and after it keep their calculated
  altitudes. A leg minimum that contradicts an authored endpoint crossing withholds that
  leg. Exact crossings and known operation-airport elevations remain visible
  when the adjoining path is unavailable; a calculated arrival above the field
  displays its reachable altitude. Each remaining section still
  needs a known or explicitly bounded starting altitude. Unresolved routing between
  known fixes uses an explicitly marked direct estimate. Procedure geometry
  participates in the planning calculation, including missed approaches;
  published procedure altitude restrictions and
  vertical angles are not applied. These sections retain their original NavLog
  diagnostics and the graph identifies its altitudes as planning estimates.
- Supported planning altitudes are −1,500 through 18,000 ft MSL. The selected
  climb preset and descent preset supply constant vertical rates and indicated
  speeds. An ISA density estimate at the aircraft's current altitude converts
  low-speed IAS≈CAS to planning TAS; with no wind this is the assumed groundspeed.
  Gradient is `60 × rateFpm / planningTas`. Weight, temperature and changes in
  aircraft performance with altitude are not inferred. Cruise TAS and fuel-flow
  inputs also drive the [time and fuel calculation](#time-and-fuel).

The still-air solver uses the integral of TAS/IAS over height as its internal
coordinate. A constant IAS and vertical rate then give a constant distance
gradient, preserving the existing forward/backward envelope calculation without
another iterative solver. Authored bounds enter and leave as MSL feet. The graph
samples the resulting curved climbs/descents at intervals no larger than 100 ft
of height; flight calculations interpolate in the integral coordinate.

The graph shows calculated paths, gray dashed cruise targets and sampled terrain
maxima. Published airway minima and IFR compliance checks are outside this feature.
Terrain does not automatically alter altitude choices.

A cruise target is not a crossing requirement. At 500 ft/min, climbing from
KOAK's roughly sea-level elevation to 11,500 ft takes about 23 minutes. ALTAM
can therefore remain below cruise on the direct leg, depending on the entered
climb speed. Similarly, holding 11,500 ft through `374151N1190040W` can conflict
with reaching KMMH's field elevation on the short final leg at 500 ft/min.
The solid descent then ends above the airport, retains the selected rate, and
reports the height shortfall without erasing the earlier automatic profile. These are
examples of the fixed-rate planning model, not aircraft performance validation.

## Time and fuel

Each **Leg** and **Total** cell shows time / NM / US gallons on one line, in that order.
Compact slashes separate the values, for example `0:30/60.0/4.0`.
Headers read **Leg (Time/NM/G)** and **Total (Time/NM/G)**, with **Known (Time/NM/G)**
for partial routes. The footer and tooltips spell out elapsed time and US gallons.
Time rounds to the nearest minute and displays elapsed `h:mm`; distance and
fuel display one decimal place. Totals add unrounded values before formatting.
The first row has no incoming leg and starts cumulative values at zero.

`route-profile-performance.ts` supplies the still-air estimate. With AWC available,
`route-flight.ts` integrates the wind-adjusted altitude solution described in
[forecast winds](winds.md). Both the graph and table use that same solution.
The altitude solver and both consumption paths share `profilePhasePerformance`
for climb selection, phase speed/rate and fuel fallback.
Climbing and descending segments convert their selected indicated speeds to TAS
at the aircraft's altitude. Vertical-phase time is `abs(height change) / rateFpm`,
preserving the entered rate in both still air and wind. Level segments use entered
cruise TAS; their time is `60 × distanceNm / GS`, in minutes. Fuel is time multiplied
by the phase's GPH divided by 60. Named climb presets and descent use their own
fuel overrides, falling back to cruise GPH; a custom climb likewise uses cruise
GPH unless its saved performance explicitly supplies a flow. Zero is a valid flow.
Editing a crossing or custom climb speed/rate preserves an existing custom fuel
override; returning the leg climb to Default removes the custom override together.

The table retains its measured-route-distance contract: time and fuel cover the
same resolved incoming legs as NM. Estimated connectors and illustrative holds
are not counted as measured legs. A missing path or aircraft makes that leg's
time and fuel unknown. Missing fuel flow leaves time available but gallons
unknown. After a gap or unknown value, cumulative time/fuel stay unknown rather
than presenting a partial sum as a complete trip. Subsequent known legs can
still show their individual values. Known distance subtotals retain the **Known**
heading and existing route-gap diagnostics.

An arrival above field elevation counts travel only to the calculated endpoint,
not additional maneuvering to land. Taxi, reserves and repeated holds are not included.
The summary immediately after **Fit** is the single route-total display (NM,
elapsed `h:mm`, US gallons), including on phones; the NavLog header instead shows
wind availability. Unknown or partial route totals retain their existing rules.

## Aircraft performance and fuel

The **Aircraft Performance** dialog identifies each saved preset with **Profile
Name**, allowing multiple performance profiles for the same aircraft.

The performance table starts with **Cruise speed** (KTAS), followed by Cruise
climb, Descent, Vy and Vx (KIAS with ft/min). Its **Fuel · GPH** column uses US
gallons per hour. Cruise fuel flow is the default for all phases. Each other row
can override it; a blank field inherits the current cruise value, shown as its
placeholder. Changing cruise fuel updates inherited values without replacing
explicit overrides. All fuel fields are optional. If both a phase override and
cruise fuel are absent, that phase's fuel flow remains unknown, not zero.
An explicit zero is retained. Vy/Vx still require a complete speed/rate pair when
any value is entered in their optional row.

The aircraft snapshot stores optional `cruiseFuelGph`; each vertical performance
preset stores optional `fuelGph`. These accept finite numbers from 0 through
100,000 US gal/h for the whole aircraft, including decimals. This broad input
sanity ceiling accommodates aircraft beyond GA; aircraft-specific performance
still comes from the entered profile. The dialog and shared validation enforce
the same range for saved aircraft, route snapshots and custom leg performance.
Inherited values are not copied into overrides. Existing aircraft without fuel
fields remain valid, and the library and route snapshot retain the new fields
through save, duplicate, reload and ordinary route edits.

## Procedure geometry and holds

The profile follows the same fixed curves, schematic maneuvers and procedure
planning connections drawn on the map. Composition retains the corresponding
waypoint objects alongside each terminal path's point indices, so reused SID/STAR
boundary fixes and repeated approach occurrences keep their identity.
An open maneuver followed by a dotted connection retains both portions instead
of replacing the maneuver with a chord. Unresolved enroute entries use a direct
estimate between the nearest known fixes as well. The original route issues and
table gaps remain visible, and the estimated connection does not become a
measured route leg. Unknown leading/trailing entries have no second endpoint and
are not assigned coordinates or an extrapolated path. No extra time allowance is
inferred for these estimates; table time/fuel cover only resolved measured legs.

Each displayed hold contributes **one circuit**, level at its arrival altitude.
Its length comes from the existing racetrack geometry: published distance legs,
or the map's illustrative **3 NM/min** scale for timed legs, with the existing
turn-radius policy. No extra hold entry, repeated circuits or altitude-terminated
hold duration is inferred. This is a simple display-based planning assumption,
not an aircraft-specific holding prediction.

Estimated routing uses cyan dashes, explanatory hover text and an approximate
distance total (`≈`). The NavLog table continues to count only resolved measured
connections; it gains no extra hold rows. Terrain samples the complete ordered
profile geometry, including these estimates. An unconnected open tail with no
following fix remains outside the distance-based profile.

## Persistence and identity

The optional `profile` field in the version-2 draft stores default cruise,
an aircraft performance snapshot, crossing constraints and
directed leg overrides. Each leg override has optional `altitudeFt`,
`minimumAltitudeFt` and `climb` fields, with at least one present. `climb` contains a preset `mode` or
`{ mode: 'custom', performance: { iasKt, rateFpm } }`. Old altitude-only overrides
remain valid. `minimumAltitudeFt` uses the same supported altitude range as
crossings and cruise targets. The same validated object is
retained by Route Stash and ordinary draft edits and normalization.
Legacy route-wide `climbMode` choices are read for compatibility. Once references
finish resolving, Vy/Vx defaults become explicit overrides on the existing
directed legs without replacing local choices, and the legacy field is removed.
A legacy Cruise climb choice needs no leg overrides. Newly added legs use the
aircraft's cruise-climb data.

Point keys combine the owning entry ID with the existing feature/coordinate/phase/
occurrence identity. Leg keys name both endpoints in order. Insertion, reorder,
replacement, reference changes and route reversal cannot transfer an override to
a different point or reversed edge. Unmatched settings remain visible in Profile
and can be explicitly cleared. Expansion that creates new entry identities can
leave unmatched settings; it never guesses a mapping. A fresh route import or
clear starts a new plan.

Aircraft live in the Routes-owned `aircraft` storage slot as a validated version-1
library. Save/delete performs a locked read/change/write and checks the expected
previous record. Storage failures do not report success or overwrite unreadable
records. New, Duplicate, Save & use, and Delete operate locally. Saved routes
retain their aircraft snapshot even after a library edit or deletion; selecting
and saving another aircraft explicitly updates the route.

## Terrain bridge

Routes discovers Terrain through the existing plugin bridge. The Terrain-owned
`sampleProfile` query takes ordered geometry, along-route distances and corridor
half-width, and returns elevation bins with coverage and source identity. It is
independent of the terrain map overlay and camera zoom. Disabled Terrain leaves
the altitude planner available and reports terrain as unavailable.

The slider means **1–8 NM on each side**, defaults to ±4 NM, and saves separately
as a Routes UI preference. It changes the profile corridor; the existing map
overlay retains its documented ±4 NM core and 4–8 NM fade. A corresponding
adjustable map outline is not yet implemented.

The shadow shows maximum sampled terrain across **100%** of that corridor.
A solid terrain line shows the inner **50%**, and a dotted line shows the inner
**25%**. For ±4 NM, those lines represent ±2 NM and ±1 NM. These are maxima over
nested lateral widths, not elevation percentiles. All three share the same bins,
DEM resolution and sampling pass. Each has independent completeness; an inner
line breaks wherever its own corridor is incomplete, while unknown full-width
coverage retains its hatch. The graph includes a compact **Width** legend with
spaced swatch/percentage pairs for **100%**, **50%** and **25%** of the corridor.
These maximum-height corridors can differ from the map's interpolated contours.
In Route + Clearance, the map compares the shared default cruise altitude;
this profile uses calculated flight altitude along the route, including climb,
descent and overrides. Higher sampling
detail reduces off-corridor peak contamination, but cell and distance-bin
footprints still limit the location of a reported maximum.

Hover over the plot or tap it to inspect a distance along the route. A vertical
guide and flight-path point follow that distance. A capped bar connects the
calculated flight altitude to the **25% corridor** terrain envelope; a compact,
single-line label shows **100% / 50% / 25%** clearance in feet at that same
location. These are corridor maxima, not terrain directly under the aircraft.
Values round down to ten feet. Each number uses the map's terrain-clearance scale:
red at or below zero, orange below 500 ft, yellow from 500–999 ft, green from
1,000–1,999 ft, and white at 2,000 ft or more. Colors use the unrounded clearance;
a fixed dark text halo keeps them readable in both appearances. Zero or negative
25% clearance also uses the conflict color for the bar.
Each incomplete band carries `?`; missing terrain or unknown flight
altitude shows a dash. An unsolved path is never interpolated across a gap.
Estimated routing carries `≈`. Inspection is available at departure and landing
points too; it performs no minimum search or airport exclusion.

A matching ring-and-dot marker identifies the position on the map without moving
the camera or resubmitting route geometry. It follows the displayed route
polyline, including turns, estimated connections, one circuit of each hold and
longitude wrapping. Geometry is indexed once per profile; inspection uses the
existing terrain bins and flight-path segments without new data requests.
Routes owns a transient focus store and a separate marker adapter using the
existing core map contribution lifecycle. The focus is not persisted or exported.

Mouse inspection clears when the pointer leaves the plot. A touch tap stays
selected after release. Pan, pinch, wheel/slider zoom and Fit clear inspection;
a drag or cancelled gesture does not select a new point. With the graph focused,
Enter or Space inspects the visible center and Escape clears it. Collapse,
NavLog close, route-geometry replacement and Routes unload remove the map marker.
Altitude, terrain and corridor updates recompute values at the selected distance.
The compact label stays inside the plot on narrow screens. Airspace inspection
continues to use the tap's height as well as its distance.

Terrain owns acquisition, worker processing, bounded elevation caches and source
precedence. The query follows the profile's geometry, including explicitly
estimated procedure routing and direct estimates across unresolved sections.
See [Terrain profile sampling](../terrain/README.md#profile-sampling)
for aggregation, bounds and missing-data semantics. The consumer cancels obsolete
requests, stops demand when hidden, and rejects results from an old provider,
route, corridor or source. A completed result is reused when the profile or
NavLog reopens. Reopening, reconnect and inventory changes retry incomplete or
failed results; healthy results need no new sampling. Retries retain matching
partial terrain while loading or after failure, with an explicit status, so the
envelope and graph scale do not disappear during recovery. Repair notifications
share one active query and one pending retry; a complete result discards that
pending retry. Source/provider changes and geometry/corridor edits invalidate
the displayed terrain immediately and start a new request.

## Airspace cross-sections

The **Airspace B/C/D + SUA + TFR** option shows published FAA volumes along the route
centerline, including MOAs and TFRs from the optional NOTAM plugin, behind terrain
and the flight path. Tap a volume to inspect its floor, ceiling and published
schedule. The [airspace guide](airspace.md)
owns source coverage, altitude references, unavailable-data behavior and online
loading limits. Tower hours and SUA activation are not evaluated. TFR timing follows
the current clock and saved source schedules, not planned route ETAs.

## Verification and remaining scope

Domain tests exercise gradients, triangular short-leg profiles, crossing
inequalities, whole-leg minima, localized conflicts, direct gap estimates and
occurrence identity. Deterministic mixed-constraint cases check feasible-path
continuity, rate limits, endpoint bounds and intent preservation. Subdivision
cases verify that automatic fixes change neither the path, consumption nor
cruise warnings. The KOAK–ALTAM–MOD–KMPI–CAINS–coordinate–KMMH regression
uses fixed reference geometry with 500 ft/min climb/descent and an assumed
80 KIAS climb / 100 KIAS descent; it verifies the low ALTAM crossing and recovery
from an arrival above field elevation. Consumption tests cover phase speeds,
fuel inheritance and zero flows, missing data and unrounded cumulative totals. Procedure
cases cover fixed arcs, VTF, open maneuver prefixes, runway versus non-runway MAP
endpoints, one level hold circuit, and preservation of measured route distance.
Application tests cover draft/stash preservation, aircraft conflicts and nested
terrain maxima/coverage/wrapping. Inspection cases cover selected-distance climb/descent interpolation, internal
vertices and endpoints, negative clearance, independent partial/missing bands,
unsolved paths, disconnected geometry, bends, holds and longitude wrapping.
Browser checks exercise compact desktop/touch rows, dialogs, saved settings,
whole-leg minimum persistence, retained automatic altitudes, solid reachable
descents, Time/NM/Gal cells, fuel edits and reload,
approach profile continuity, mouse/touch/keyboard zoom and pan, route-change view
reset, mouse hover and touch selection, graph/map correspondence and marker cleanup,
clearance labels and altitude edits, and terrain queries through actual
plugin registrations and the worker. Lifecycle checks cover completed-result
reuse, failed/partial recovery, cancellation and late results. Bridge checks
cover shared cruise edits, mode changes, independent viewport altitude and
provider unload/reconnect.
`test/e2e/route-navlog-presentation.spec.ts` checks source/error disclosures,
long errors, unmatched settings, terrain failure/disablement, native altitude
validation and aircraft storage recovery. It covers desktop and phone layouts
in both themes, plus a short 2× density layout with expanded text spacing;
form actions stay reachable while their contents scroll. The 320×568 touch case
also owns compact row/control heights, single-row dialog actions, usable aircraft
field widths and successful touch edits. Legend checks compare swatch, slider and
value bounds, including separation from the zoomed distance label.

Durable offline airspace packages, terrain clearance alerts, obstructions in the graph, performance tables,
procedure VNAV and adjustable map-corridor outlines remain
future work. No MEA/MOCA display is planned as part of this increment.
