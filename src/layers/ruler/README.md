# Map ruler

[Documentation](../../../docs/README.md) / Plugins / ruler

Use the button below Layers to measure between two points. The ruler needs
neither GPS nor motion permission. While it is active, the workspace reads
[its state](public.ts) through the [plugin bridge](../../../docs/architecture/layer-plugins.md#inter-plugin-communication)
and suspends ordinary map selection and route editing. Close clears the
measurement and restores both. Reloading starts with the ruler closed.

- With a mouse or trackpad, click A, then B.
- On touch, tap A. B appears about 120 CSS pixels above A, or toward available
  space near an edge. Drag its labeled grip to place it.
- Drag either labeled grip to adjust. Its leader points to an open crosshair at
  the exact geographic endpoint; the grip remains offset from the finger.
- Pan, pinch and wheel zoom retain the geographic endpoints. Map taps after
  placement do not dismiss or replace them.
- Reverse swaps the endpoints and recalculates the initial bearing at the new
  start. New starts another measurement. Close clears and exits.
- Focus a grip and use arrow keys to move one screen pixel, or Shift+arrow for
  ten pixels. Escape cancels an active drag; otherwise it closes the ruler.
  Focused menus, NavLog and route-editor gestures handle Escape before ruler dismissal.

The edge card shows great-circle nautical miles and initial A-to-B magnetic
bearing (**BRG**), with true bearing directly beneath it. The rendered line follows the
same great circle, including across the antimeridian, and shares the ID overlay's
dark-blue dashes and white casing. Lines use the shared map line band beneath entity
symbols and labels; DOM endpoint grips remain above the canvas and below map
menus/panels. The WMM2025 evaluator is shared with AHRS in
`src/core/geo/magnetic-model.ts`. The catalog loader supplies validated, cached
coefficients; the ruler evaluates the field at A, at zero ellipsoid
height on the current date. Missing/expired coefficients or weak
polar fields leave magnetic bearing empty while true bearing remains available.
Coincident, antipodal, or geographic-pole starts do not produce an arbitrary bearing.

## Optional cruise estimate

With Routes enabled, choose **Aircraft Performance** in NavLog and set **Cruise**
and **ETD**. These controls work before adding a waypoint. A completed A-to-B
measurement uses the current draft's aircraft and default cruise altitude, even
with NavLog closed. Cruise KTAS is used directly. Cruise KIAS is converted
to TAS at that altitude using [NavLog's ISA model](../routes/profile.md#altitude-calculation)
for both midpoint timing and the flight estimate. Without a selected aircraft the card shows a setup hint.
Disabling Routes removes the estimate and hint while keeping both endpoints.

- **Winds** is on by default when AWC Weather is available. Switch it off
  to compare still-air time and fuel. This cancels the ruler's wind requests
  and leaves NavLog, Weather and the measured bearings unchanged. The choice
  survives New, Reverse and reopening the ruler until the app reloads.
- **HDG** and **GS** come from one wind triangle at the great-circle midpoint.
  The ruler samples the forecast at cruise altitude for the estimated midpoint
  time (ETD plus half the distance at cruise TAS). It uses the local true
  course toward B and applies midpoint magnetic variation once to the corrected
  heading. An unavailable magnetic reference leaves the heading explicitly °T.
  The bearings above still describe the initial direction from A.
- **ETE** uses midpoint groundspeed for the full distance. Fuel uses unrounded
  hours times cruise GPH. The card rounds elapsed time to the nearest minute
  (`h:mm`) and US gallons to one decimal. Missing flow shows a dash and zero
  flow displays 0.0. This assumes level cruise throughout. [NavLog](../routes/winds.md)
  samples along the route and accounts for changing winds, altitude and performance.
- **Still air** uses cruise TAS as GS and leaves HDG blank when the switch is
  off, AWC is disabled or no midpoint wind is available. The card flags outdated
  winds. If the wind prevents holding track at the midpoint, the card reports
  that limit and withholds the estimates.

Ruler reads `RoutesApi.plan` and the optional AWC
[route wind API](../weather-awc/grids/winds.md#route-sampling) through the plugin
bridge. It never edits the route or enables a provider. Moving either endpoint,
reversing, changing altitude, TAS or ETD, or replacing the weather provider
invalidates the sample immediately and debounces its replacement.
With winds enabled, the [ruler](flight.tsx) requests one midpoint sample.
Each request has a three-minute deadline. It refreshes every five minutes,
on resume, on connectivity changes and on forecast revisions. During a refresh or after a failed
check, the card keeps the matching wind, its timestamps and any blocked-track
warning. Like NavLog, it marks retained winds **Outdated forecast** when offline,
past the freshness deadline or if the clock moves behind the last check.
Closing or restarting the ruler, losing the map or provider, or hiding the
document cancels forecast demand.

## Rendering and interaction

Path subdivision checks projected quarter/midpoints against a 0.5 CSS-pixel
target at the map's maximum zoom of 18. Initial segments span at most one angular
degree; refinement stops at depth 12 or 8,192 vertices, retaining coarser segments
when a limit is reached. Endpoints and antimeridian continuity are preserved.
Geometry is reused until endpoints change, including during camera movement.

`src/layers/ruler/` owns state, measurement, renderer, pointer interaction, grips,
and the card. Workspace composition supplies the product and feed revision; the
shell places the control. The shared gesture coordinator gates feature selection,
route editing and context actions while the ruler is active. Only grip buttons
claim their drag; canvas listeners observe taps and leave native map navigation
available. A second contact, cancellation, lost capture, window blur, or an
outside release cancels the preview. Grip movement publishes the latest position
once per display frame. Pointer release commits its final position immediately;
cancellation, session replacement and cleanup discard pending moves so they cannot
restore a cancelled preview. Cleanup restores double-click zoom.

Gesture ownership requires both an open tool and an attached renderer. Detach or
failed attachment releases the claim; temporary measurement intent survives a
remount. Unavailable controls show that state and allow closing an open tool.
While open, workspace layout notifications refresh occupied rectangles after
panel mutations, size changes and completed transitions, coalesced to a frame.
The renderer does not scan the shell on every camera frame.

A failed GeoJSON submission hides the line and retries the retained geometry once
after 100 ms. A later camera settle or endpoint change can retry again. Closing
hides the line immediately even if clearing its source fails; teardown cancels
retries and invalidates late completions.

`test/ruler.test.ts` checks geometry, magnetic reference, cruise estimates,
state transitions and grip placement. `test/e2e/ruler.spec.ts` exercises real
map mouse/touch input, gesture ownership, cancellation, keyboard adjustment,
fallback labels, rotation, NavLog settings, optional provider removal and recovery,
and control layout at phone and iPad mini sizes. Physical iPad mini Safari
validation remains necessary to assess finger/hand occlusion and comfort.
