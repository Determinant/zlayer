# NavLog altitude profile

[Routes](README.md) / Altitude planning

Choose an **Alt MSL** cell or a graph label to edit a waypoint. All heights
are in feet MSL.

| Control | Effect |
| --- | --- |
| Cruise | Initial cruise altitude, also used after a ground stop. |
| Min / Max | Enter Min to fill both fields. Equal values set an exact altitude and the onward level at an enroute fix. Clear Max for a floor, clear Min for a ceiling, or enter different values for an inclusive window. These limits apply only at this fix. Clear both for automatic planning. |
| Timing | **Start at A** begins the change at A. **Finish at C** reaches the new level at C. The default is Start for a climb and Finish for a descent. The buttons appear only for a change between distinct known levels. |
| Climb | Cruise, Vy, Vx or Custom for the named incoming leg only. The aircraft supplies descent performance. |

For example, set A to 5,500 and C to 7,500 with an automatic fix B in between.
Timing in C's editor covers A to C. The climb preset in that editor covers
only B to C. Automatic fixes and crossing windows do not restart the change.
After C the planner holds 7,500 until the next change or descent to land.
To resume the initial cruise altitude, enter it at a later fix.

The table shows manual requirements in primary text and automatic crossings
in muted text. For a window or a differing calculated altitude, the planned
value appears above the requirement. A dot marks an incoming leg edit.
The editor shows the calculated crossing and the incoming leg's achieved range.
When the path is unavailable, an exact requirement or known field elevation
can still appear. **Reachable** reports a performance limit and shortfall
where one can be calculated.

**Reset** removes this crossing, its timing and the named incoming leg's
saved settings. Older point-only crossings and leg limits keep their original
meaning until edited or reset. The editor identifies those saved settings.
Conflicts remain visible while the graph is collapsed.
The altitude button fills its cell. Waypoint rows remain 32px high. The existing
**Leg** and **Total** columns share compact [time, distance and fuel values](#time-and-fuel).
On narrow screens the table scrolls horizontally. Heading, GS and metric values
stay on one line.
The profile and footer stay within the viewport while the table moves.
Cruise, ETD and aircraft settings share one row above the graph. At panel widths
of 720px or less, the aircraft button shows only the settings icon. At 560px or
less, the Cruise and ETD labels move above their controls and the weather status
moves below ETD. NavLog reserves at least 220px of height when space allows,
bounded by the live workspace height. Its content scrolls
vertically in short landscape windows and when the keyboard reduces that space.

Terrain, airspace and TFR queries share one horizontal path identity. They
start on demand with the profile open. Stowing the drawer suspends these
queries and preserves the mounted plot for reopening.

The **Profile** disclosure sits directly above the graph. Its compact summary
aligns with the NavLog heading at the shared 12px inset. Click the row or use
Enter or Space to toggle it. It starts expanded and remembers the pilot’s choice.
Without an aircraft, gray dashes still show cruise targets for each leg. A
calculated flight path requires aircraft performance.
The default cruise altitude, ETD and aircraft settings stay accessible
while collapsed and before the first waypoint. This lets the
[ruler](../ruler/README.md#optional-cruise-estimate) use the same settings
without a route. The profile disclosure and graph wait for a resolved waypoint.

## Departure time

The **ETD** button shows UTC as `YYYY-MM-DD HH:mm`. Select it to open
**Departure**. The picker starts in **Local** using the device time zone.
Switching between **Local** and **UTC** converts a valid draft without changing
the departure instant. The preview shows both clocks and includes both dates
when they differ. The browser controls the date and time field formats.

- **Apply** sends the selected minute to the flight and Weather as a UTC instant.
  Invalid, skipped or past times show an error and leave the flight unchanged.
  When clocks move back, check the zone and UTC preview. Select **UTC** to
  choose either occurrence of a repeated local time.
- **Now** immediately closes the dialog and resumes the live clock. Scheduled
  departures also return to Now when they elapse, including after app suspension.
- **Cancel** and Escape discard edits.

**UTC · Synced with Weather** means changing ETD updates Weather's timeline
and selecting a future frame sets ETD. When a pinned frame elapses or the pilot
browses past observations, Weather keeps its selection and **UTC · Weather
history · ETD Now** appears below the button. A scheduled time survives field
changes and unavailable forecast data, and route winds interpolate within
coverage. Unloading AWC disables the button with **Enable AWC Weather**.

## Cruise altitude and comparisons

When Terrain uses **Route + Clearance**, its **Cruise altitude** control and the
NavLog edit the same route-owned default cruise altitude through the plugin
bridge. Entering that mode reads the current route value; it never replaces the
route with a previously selected terrain altitude. On the active route the map
uses the local NavLog flight altitude wherever the profile has a solved path.
Without an aircraft or during a route preview it uses the default cruise target.
The linked control accepts the route's −1,500–18,000 ft range
and preserves fractional input. Viewport clearance keeps Terrain's independent
altitude, and Elevation mode has no altitude comparison. If Routes is unloaded,
Terrain returns to its independent control; reconnecting uses the current route.
Submitting an unchanged cruise altitude from either control leaves route identity
and the completed wind solution intact. Invalid NavLog cruise input shows the
target still in use.

With an aircraft selected, **Compare cruise targets** in the expanded profile
shows the current route and supported targets 2,000 ft above and below it. Each
alternative runs the same calculation with the same aircraft, pilot constraints,
leg overrides and actual departure instant. The current target reuses the
main solution. The preview waits for a successful main refresh and checks
the [forecast run](winds.md#cruise-comparisons) before offering **Use**. Each row shows elapsed
minutes, fuel, wind status, the percentage of trip time with wind coverage
when known, and the first planning issue. Different coverage percentages
trigger a warning because the estimates use different amounts of still air.
The compact panel uses 12px type for
altitude, minutes and fuel, with 11px metadata for wind status and issues.
Opening the comparison starts its forecast requests. Closing the comparison,
the graph or NavLog cancels preview demand.
Only **Use** changes the default cruise target. These comparisons provide no
directional, regulatory or terrain screening.
Dialogs use core's native modal lifecycle and shared buttons/fields. Escape
closes the editor first and returns to the still-open NavLog.
The toolbar and editors use compact 32px controls, including on touch screens. The
altitude editor keeps Reset, Cancel and Apply in one footer row.
The title and action row stay visible while the form body scrolls on short screens.
Long fix names and help text wrap. Aircraft storage/save errors sit above the
actions, preserve the entered values, and remain visible without scrolling to
the end of the form. Performance assumptions use a native disclosure; fuel
inheritance guidance stays beside the performance fields.
Editor guidance uses 12px supporting text; units and secondary metadata use 11px.
Disclosures use the shared compact summary, with the same density in source notes,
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
buttons, mouse wheel or a two-finger pinch. Drag sideways with a mouse or one
finger to pan the zoomed graph. A one-finger swipe up or down on the graph
scrolls NavLog with native momentum and keeps the displayed distance range in place.
Horizontal wheel scrolling (or Shift+wheel) also pans. **Fit** restores the
whole route. With the graph focused, +/− zoom, arrow keys pan and Home fits.
Wheel and pinch zoom around the pointer or fingers. Panning and zooming affect
only the graph. The surrounding NavLog remains scrollable. Plot content clips at the
axes, and fix labels remain spaced by their displayed positions.
Zoom does not edit the route or resample terrain. It retains the existing bin
resolution, survives altitude/corridor changes, and resets when route geometry
changes. View position is not persisted.
The chart measures its container before the first paint and then observes size
changes, avoiding an initial redraw from a guessed chart width. Background wind
refreshes retain the completed profile until its replacement is ready; see
[forecast refresh behavior](winds.md).

## Altitude calculation

Routes owns the UI and user intent. In `packages/domain/src`, `route-profile.ts`
matches pilot edits to the route and diagnoses the completed solution.
`route-profile-bounds.ts` combines crossings and leg limits and checks static conflicts.
`route-profile-solver.ts` calculates reachable intervals and paths for both
the table and graph. Advisory messages cannot change a solved path.
`route-profile-geometry.ts` adapts the existing map geometry into ordered profile
distances, without changing the route's measured legs.

The optional plugin bridge exposes the completed solution as the read-only
`RoutesApi.flightProfile` store. The always-mounted RouteBar publishes the same
wind-adjusted profile used by NavLog, including when its panel or graph is closed.
Glide and Terrain consume this store for local route altitude without another
profile or wind calculation. Background refreshes retain the completed solution.
Route edits and provider changes follow the same invalidation rules as the displayed flight.
Consumers share the domain's altitude interpolation and preserve unsolved gaps.

- Initial climb and final descent at ground operations remain automatic.
  For an airborne start the first fix supplies the starting altitude. For
  later level changes the preceding exact level supplies it. **Start** favors
  the new level as early as possible, working backward through intervening
  limits. **Finish** keeps the old level as long as possible, carrying each
  required change forward. For a Finish climb from 5,500 to 9,500 ft with
  an intermediate minimum of 7,500 ft, the path stays at or above 7,500 ft
  after that fix. The solver checks every crossing and performance limit.
  Without an intervening restriction, two equal levels keep the path level.
- Legacy leg targets and limits still apply to the named leg, including both
  endpoints for limits. If the solved path changes height between equal
  crossings, the planner flags the range unless a field operation or hard
  limit precludes level flight. No published MEA or terrain guarantee is implied.
- The Cruise climb mode uses the aircraft's cruise-climb performance. Vy and Vx read the
  corresponding preset from the aircraft snapshot. Custom starts with the selected
  preset's speed, unit and rate when available. It stores KIAS or KTAS and
  ft/min for this leg. The editor shows the active speed, unit and rate and expands
  editable fields only for Custom. A missing preset remains an explicit issue.
  Choosing Cruise clears the climb override unless a legacy route-wide
  Vy/Vx selection still applies.
- Selected SIDs identify departure airports; if none are selected, only the first
  route entry is a departure when it is an airport. Selected IAPs identify landing
  airports; if none are selected, only the last route entry is a landing when it
  is an airport. The two fallbacks are independent. Either a SID or an IAP
  identifies an intentional ground stop. A STAR alone describes arrival routing
  and does not select an intermediate landing.
- Known operation-airport elevations supply automatic endpoints and remain
  lower bounds for explicit crossings. All other airports are enroute fixes, so
  they follow cruise planning instead of forcing a descent to field elevation.
  The first airborne fix starts at its leg's cruise target, clipped to the
  permitted range. The planner fixes this height before checking later fixes.
  A downstream crossing cannot move the start to rescue an infeasible climb or
  descent. A known ground departure stays at field elevation whenever its
  crossing permits it. An outbound minimum above that departure conflicts
  unless the pilot explicitly sets a higher crossing. This also applies to
  intermediate ground stops, even after an unsolved inbound leg. A departure
  with unknown elevation requires an exact crossing even with a leg limit.
  At an unknown arrival elevation, a one-sided crossing or open window still
  leaves the arrival flagged for review. The planner also flags a departure
  descending from field elevation or a final climb into the field.
  When a selected procedure replaces its airport marker, a runway
  departure start or approach landing endpoint uses known airport field elevation
  as an estimate. An arbitrary MAP fix never inherits field elevation. An explicit
  crossing can request an altitude above the runway estimate.
- A crossing window or one-sided limit that includes field elevation preserves
  the automatic landing goal. If a crossing requires an overflight, the planner
  aims for the closest permitted altitude to the field.
  When a required minimum leaves too little distance to descend to an automatic
  airport/runway elevation, keep the selected descent rate and show a solid path
  ending at the reachable altitude above the airport. The calculated crossing
  and a message give the arrival altitude, height above field and extra descent
  time at the selected rate, or identify the manual crossing or leg minimum.
  The planner does not steepen the descent or add distance. An explicitly authored
  crossing remains a hard constraint; it can still make its interval unsolved.
- Forward and backward reachable intervals check whether crossing constraints can
  be met. Each leg then follows a path toward its target within
  climb/descent limits and the required endpoint altitudes. Climb toward cruise
  starts early; descent from cruise meets the endpoint late. A short leg retains
  its achievable peak and reports **Cruise target not reached** when a connected
  solved section never reaches default cruise. Dividing a normal climb or descent
  at automatic fixes does not add warnings. An explicit leg target is checked on
  that leg in both directions. Missed targets report the closest altitude.
  Ordinary approach descent does not warn about missing default cruise;
  an explicit approach-leg target still receives the feasibility check.
- Incompatible crossings and leg limits retain the user's values and name the
  conflicting interval. Static conflicts remain visible without an aircraft.
  A leg can conflict with its neighbors at both ends. Both fixes are reported.
  A level hold at a shared fix keeps the incoming and outgoing limits in effect
  at the same crossing altitude.
  Performance conflicts show the highest or lowest reachable crossing.
  Amber dashes trace that limiting climb or descent. These estimates provide
  no planned altitude, time, fuel, terrain clearance or glide input across
  the gap. Independent sections retain their calculated altitudes. A leg limit that contradicts an authored endpoint crossing withholds that
  leg. Exact crossings and known operation-airport elevations remain visible
  when the adjoining path is unavailable; a calculated arrival above the field
  displays its reachable altitude. After an unknown start, the path resumes
  at the first known or explicitly bounded starting altitude. The intervening
  gap still breaks cumulative time and fuel. Unresolved routing between
  known fixes uses an explicitly marked direct estimate. Procedure geometry
  participates in the planning calculation, including missed approaches;
  published restrictions and vertical angles remain advisory. The planner warns
  when a calculated crossing conflicts with an unambiguous published altitude
  in feet on IF, TF, CF, DF, RF or AF legs. Flight levels, conditional or complex
  restrictions and ambiguous repeated fixes remain unchecked. The procedure
  note stays visible with the graph collapsed. Always consult the procedure chart.
- Supported planning altitudes are −1,500 through 18,000 ft MSL. The selected
  climb and descent presets supply constant vertical rates. Each phase including
  cruise holds its selected speed constant in the chosen unit. KIAS uses an ISA
  density estimate at the aircraft's current altitude to convert low-speed
  IAS≈CAS to planning TAS. KTAS supplies TAS directly. With no wind TAS is the
  assumed groundspeed. Gradient is `60 × rateFpm / TAS`. Weight, actual temperature
  and changes in aircraft performance with altitude are not inferred. Cruise speed and fuel-flow
  inputs also drive the [time and fuel calculation](#time-and-fuel).

The solver keeps crossing bounds in MSL feet. For each direction independently,
it integrates TAS/IAS over height for KIAS and uses ordinary feet for KTAS.
These coordinates give constant still-air gradients at the entered vertical
rate. The forward and backward envelopes meet directly when both phases use
the same unit. For a mixed-unit peak or valley the solver locates the intersection
by bisection in distance, comparing both altitudes in feet. The graph samples
at intervals no larger than 100 ft of height. Flight calculations and map
consumers interpolate each segment in its own coordinate.

The graph shows calculated paths, gray dashed cruise targets and sampled terrain
maxima. **TOC** and **TOD** mark the top of climb and top of descent on the solved
path. A triangular peak shares one marker. Closely spaced markers retain their
dots when labels would overlap. Published airway minima and IFR compliance checks are outside this feature.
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
Vertical-phase time is `abs(height change) / rateFpm`, preserving the entered
rate in both still air and wind. Level segments use cruise TAS at the solved
altitude, even when different from the default target. Their time is
`60 × distanceNm / GS`, in minutes. Fuel is time multiplied
by the phase's GPH divided by 60. Named climb presets and descent use their own
fuel overrides, falling back to cruise GPH; a custom climb likewise uses cruise
GPH unless its saved performance explicitly supplies a flow. Zero is a valid flow.
Editing a crossing or custom climb speed/rate preserves an existing custom fuel
override; returning the leg climb to Cruise removes the custom override together.

Each waypoint occurrence identifies its incoming profile segment before any
hold at the fix. The altitude editor, graph and table share that index.
Time, fuel and NM count the same measured legs, excluding estimated connectors
and illustrative holds. A confirmed procedure join adds zero distance. Two
visits to the same coordinates with unresolved routing between them still
have a gap. Conflicting heights at a zero-distance join also break the time
and fuel totals.

A missing path or aircraft makes that leg's time and fuel unknown. Missing
fuel flow leaves time available but gallons unknown. Once unknown, each
cumulative value stays unknown. Subsequent known legs can still show their
individual values. Known distance subtotals retain the **Known** heading and
existing route-gap diagnostics.

**Overhead** qualifies totals ending above field elevation. **Check arrival**
flags an unknown automatic field elevation or a climb to field elevation.
When a route ends with a missed approach, the summary, graph and graph's
terrain and airspace queries stop at the identified approach endpoint. The
map and table keep the missed procedure. An onward route retains the entire
connection and its final destination. No additional landing maneuver, taxi, reserves or
repeated holds are included.
The summary immediately after **Fit** is the single route-total display (NM,
elapsed `h:mm`, US gallons), including on phones; the NavLog header instead shows
wind availability. Unknown or partial route totals retain their existing rules.

## Aircraft performance and fuel

The **Aircraft Performance** dialog identifies each saved preset with **Profile
Name**, allowing multiple performance profiles for the same aircraft.

Each speed has its own KIAS or KTAS selector. **Cruise speed** defaults to
KTAS. Cruise climb, Descent, Vy and Vx default to KIAS with rates in ft/min.
Changing the unit keeps the entered number. A vertical phase spans multiple
altitudes, so no single conversion preserves its entire speed profile.
Choosing a unit alone leaves an empty optional preset unconfigured.

The **Fuel · GPH** column uses US gallons per hour. Cruise fuel flow is the
default for all phases. Each other row can override it. A blank field
inherits the current cruise value, shown as its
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
directed leg overrides. New exact entries use `level`, with optional
`timing` set to `start` or `finish`. Timing follows the destination occurrence
and refers to its preceding level. A missing timing uses the direction default.
Existing `at` entries retain their point-only meaning. A crossing floor uses
`above`, a ceiling uses `below`, and a window uses `between`.
Only `between` adds a required `maximumAltitudeFt` at or above `altitudeFt`.
Each leg override has optional `altitudeFt`, `minimumAltitudeFt`, `maximumAltitudeFt`
and `climb` fields, with at least one present. `climb` contains a preset `mode` or
a custom value such as `{ mode: 'custom', performance: { tasKt, rateFpm } }`.
Cruise requires exactly one of `cruiseTasKt` or `cruiseIasKt` (20–500 kt).
Each configured climb, descent or custom performance requires exactly one
of `iasKt` or `tasKt` (20–400 kt). This keeps the units of older aircraft,
drafts and stash snapshots explicit without rewriting their values. Old altitude-only overrides
remain valid. Both leg bounds use the supported altitude range and inverted
ranges are rejected. The same validated object is
retained by Route Stash and ordinary draft edits and normalization.
Legacy route-wide `climbMode` choices are read for compatibility. Until all
references and entries resolve, the editor shows the effective climb and a
local Cruise choice overrides inherited Vy/Vx. After departure attachment,
Vy/Vx defaults become explicit overrides on the existing directed legs without
replacing local choices. Migration removes the legacy field only if the result
fits the saved profile limits.
A legacy Cruise climb choice needs no leg overrides. After migration, newly
added legs use the aircraft's cruise-climb data.

Point keys combine the owning entry ID with the existing feature/coordinate/phase/
occurrence identity. Leg keys name both endpoints in order. Insertion, reorder,
replacement, reference changes and route reversal cannot transfer an override to
a different point or reversed edge. Profile reports unchecked settings during
reference loading, retries, partial failures and unresolved routing. **Clear unmatched**
becomes available only after a successful, settled reference load with all entries
resolved. The action rechecks draft identity before deleting settings.
An open altitude editor follows the selected occurrence across equivalent
reference reloads and wind updates. If that occurrence, the incoming leg,
its constraints or the aircraft changes, the editor preserves the entered
values and blocks Apply and Reset until reopened.
Expansion that creates new entry identities can
leave unmatched settings; it never guesses a mapping. A fresh route import or
clear starts a new plan.

Aircraft live in the Routes-owned `aircraft` storage slot as a validated version-1
library. Save/delete performs a locked read/change/write and checks the expected
previous record. Storage failures do not report success or overwrite unreadable
records. New, Duplicate, Save & use, and Delete operate locally. Saved routes
retain their aircraft snapshot even after a library edit or deletion.
The selector lists **Route aircraft snapshot** separately. If its ID now
belongs to a different library version, **Save copy & use** keeps that version
intact and attaches a new aircraft to the route. Selecting a saved aircraft
explicitly loads its current library values.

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
In [Route + Clearance](../terrain/README.md#selected-altitude-and-clearance),
the map and graph share the calculated climb, descent and overrides. Map colors
compare the local altitude with the upper edge of each contour band. The graph
subtracts the sampled maxima in its selected corridor. Higher sampling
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
windows, whole-leg limits, localized conflicts, direct gap estimates and
occurrence identity. Deterministic mixed-constraint cases check feasible-path
continuity, rate limits, endpoint bounds and intent preservation. Adding bounds
already satisfied by the solution preserves the path, time and fuel. Subdivision
cases verify that automatic fixes change neither the path, consumption nor
cruise warnings. The KOAK–ALTAM–MOD–KMPI–CAINS–coordinate–KMMH regression
uses fixed reference geometry with 500 ft/min climb/descent and an assumed
80 KIAS climb / 100 KIAS descent; it verifies the low ALTAM crossing and recovery
from an arrival above field elevation. Mixed-unit cases check peak and valley
intersections, cruise at a constrained level, and wind-adjusted distances.
Consumption tests cover phase speeds,
fuel inheritance and zero flows, missing data and unrounded cumulative totals. Procedure
cases cover fixed arcs, VTF, open maneuver prefixes, runway versus non-runway MAP
endpoints, one level hold circuit, and preservation of measured route distance.
Application tests cover draft/stash preservation, aircraft conflicts and nested
terrain maxima/coverage/wrapping. Inspection cases cover selected-distance climb/descent interpolation, internal
vertices and endpoints, negative clearance, independent partial/missing bands,
unsolved paths, disconnected geometry, bends, holds and longitude wrapping.
Browser checks exercise compact desktop/touch rows, dialogs, saved settings,
changes across automatic fixes, timing and reset, crossing windows,
wind-aware cruise comparisons, saved leg settings, retained automatic altitudes, solid reachable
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
