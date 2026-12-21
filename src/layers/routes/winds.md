# NavLog forecast winds

[Routes](README.md) / [Altitude planning](profile.md)

AWC supplies forecast times, samples and source information through
`routeWindContext` and `sampleRouteWinds` on the plugin bridge. It owns
[acquisition, interpolation and caching](../weather-awc/grids/winds.md#route-sampling).
Routes combines those winds with the aircraft and altitude constraints. Closing
the Weather toolbox or hiding overlays leaves planning available. Unloading AWC
cancels requests and shows **No wind data · still-air estimate**. Routes never
loads AWC automatically or changes saved aircraft and altitudes to match a forecast.

## Departure and refresh

[ETD](profile.md#departure-time) follows Weather's future selection, including
minutes between forecast hours. An elapsed selection or past observation leaves
the weather map on that frame and planning on **Now**. Browsing history does
not restart each calculation. ETD is a shared planning assumption. Routes
does not save a separate schedule.

With **Now**, the main plan takes the actual time at each edit, cruise change,
forecast revision or refresh. Choosing **Now** again also refreshes it. ETAs
advance along the route from that instant. Visible planning checks every five
minutes and on resume. The interval never rounds the departure time.

| Situation | What NavLog shows |
| --- | --- |
| First request, no matching result | A labeled still-air estimate while loading or after failure. |
| Background refresh | The completed flight, including the initial climb, with **refreshing winds** and the original departure and model run. |
| Refresh failure | The matching flight and timestamps with **refresh failed**. Open **Wind failure details** for the error. |
| Change of route, performance, departure selection or provider | The old result is discarded immediately. Returning to an earlier selection starts a new calculation. |

**Wind source & timing** shows departure and model run in UTC by touch or
keyboard. The header tooltip also identifies the displayed result. NavLog and
the [ruler](../ruler/README.md#optional-cruise-estimate) mark retained forecasts
outdated when offline, after clock rollback or past the earliest of AWC's local
check, source check and model-run deadlines. A failed catalog check or data
restored without verification also counts as outdated. A timed-out solve cannot
extend those deadlines.

## Calculation lifetime

`useRouteFlight` computes one still-air baseline per resolved plan. Its input
key covers geometry, ground elevations, waypoint occurrences, constraints and
aircraft performance. Equivalent reference reloads rebind the solution to the
current waypoints for row lookup and editing. Display metadata, resolver
revisions, unchanged Weather updates and unchanged cruise submissions from
NavLog or Terrain do not restart the calculation.

- `flight-scheduler.ts` lets an active solve finish and keeps only the newest
  pending refresh. Each result carries its own departure time, even when a
  newer request is waiting. Changing inputs or unloading cancels outstanding
  work and prevents late publication.
- Each solve has three minutes. Background refreshes never reset the deadline.
  A timeout discards the pending refresh and waits for an edit, reconnect,
  provider or time selection change, or **Retry winds**. Retry also clears
  AWC's [shared catalog backoff](../weather-awc/grids/winds.md#route-sampling)
  while keeping reusable immutable inputs.
- A solve prepares fixed geometry, crossing bounds and level targets once.
  Each pass recomputes paths, reachable limits and diagnostics. A model run
  change between passes fails the solve. The bar and open NavLog share trip
  totals. Only the drawer formats rows and computes magnetic headings.

## Cruise comparisons

[Compare cruise targets](profile.md#cruise-altitude-and-comparisons) reuses the
current result. Each alternative runs a cancellable solve with the main plan's
departure instant, Weather subscription, connectivity and retry cycle, even
when opened later. Comparison waits for the primary solve and pauses if it
fails. Failed alternatives and those from a different model run cannot be
applied. **Retry** restarts the main solve and both previews together.

Wind coverage measures the fraction of trip time through the destination,
excluding a trailing missed approach. Unknown or zero duration has no percentage.
Partial coverage at either extreme shows **<1%** or **>99%**. A different
displayed percentage warns that time and fuel estimates assume different amounts
of still air. The pilot can still choose that target.

## One wind-adjusted flight solution

Ground track is route geometry. Wind changes required **heading** and **GS**;
it does not rotate the route's course. The wind triangle uses earth-relative U/V
components. Along-track wind is added to `sqrt(TAS² − crosswind²)` after crabbing
to cancel drift. A crosswind above TAS or nonpositive resulting GS is unflyable;
those times and speeds are unavailable. At exactly TAS crosswind, a 90° correction
is mathematically valid if a tailwind still provides forward progress. The solver
clamps only machine roundoff at this tangent and rejects near-zero GS rather than
creating a nearly infinite flight time. If strong tailwind admits two headings,
planning uses the forward-facing, higher-GS solution.

`route-flight.ts` divides the existing path into fixed cells no longer than 1 NM,
including geometry and leg boundaries. Midpoint samples follow the current
altitude and ETA. At each cell, climb and descent capability is
`60 × selected rate / wind-adjusted GS`. KIAS inputs convert to TAS at the
station's current altitude. For those phases the solver multiplies the physical
gradient by local TAS/IAS in the [integral height coordinate](profile.md#altitude-calculation).
KTAS inputs use the entered TAS and the physical gradient in feet per NM.
The constraint solver integrates each direction in its own coordinate and
intersects the envelopes in feet. It retains crossing windows, level changes
and their timing, legacy whole-leg limits,
localized conflicts and the reachable arrival-above-field behavior.

If wind prevents progress at climb speed in the first cell of a required
departure climb, the flight cannot start. The same rule applies at descent speed
in the last cell of a landing. The solver reports the affected phase, withholds
the path and breaks ETA. It cannot substitute level cruise at field elevation.
An airborne level segment uses cruise TAS even if climb or descent is unavailable.

When climb or descent performance falls short in still air, the first wind
query can estimate a path between the two limiting bounds. For example, a
climb into a window uses its lower edge and a descent uses its upper edge.
This lets a headwind make a previously unreachable crossing feasible.
Conflicting pilot inputs and unknown departure elevations get no such estimate.
Every displayed path and time still passes through the performance and constraint solver.

Time and fuel integrate the resulting path at the entered ft/min, splitting
at phase boundaries, cell edges and the first and last forecast times.
When a forecast edge falls inside a cell, the solver uses still air outside
the interval and samples at the covered portion's midpoint in time and altitude.
It keeps the cell's geographic midpoint fixed for column reuse. The next pass
places the change in climb and descent gradients using elapsed time and local
groundspeed. Moving the cutoff across a cell midpoint can otherwise switch
the whole cell between forecast wind and still air on successive passes.
Interior missing samples still contribute no wind.

Altitude and ETA iterate to within 3 ft and 0.6 seconds at the sampling
stations. A forecast edge inside a cell must also settle within 0.0001 NM.
The limits are twelve iterations and 8,192 stations.
Nonconvergence or excess scope is explicit and follows the refresh-failure behavior
above. These tolerances bound the iteration, not forecast error. Spatial
sampling, fixed phase speeds and rates, ISA conditions, and
the model grid remain planning approximations. Temperature, weight-dependent
performance tables and procedure VNAV are not inferred.
If wind makes a hard crossing infeasible, keep that diagnosis and withhold the
path and time for the full conflicting interval. An unsolved interval or an
unflyable track breaks the forecast ETA. Subsequent independent legs use still
air for altitude, time and fuel, with no forecast coverage or wind component.
Every station reached before a blockage still iterates, including stations
within the affected leg. A late still-air ETA can put the first attempt in
stronger wind than the aircraft will encounter. The next pass shifts the
unsolved part of that leg or constraint interval by the last known ETA
correction. These provisional times never reach subsequent legs or displayed
totals. Cumulative time and fuel remain unknown while the blockage persists.
A solved zero-duration leg needs no wind coverage.

For a solved leg, still-air and forecast calculations use the same cells and
phase boundaries. Heading is a circular average weighted by elapsed time, even
on a great-circle leg whose track changes in still air. GS is total distance
divided by elapsed time. Beyond the 8,192-cell budget, the phase durations
still give time, GS and fuel in still air. The average heading is unavailable.
For magnetic heading, the integrator groups time-weighted true heading vectors
by great-circle span (up to 20 NM). NavLog rotates each sum by WMM declination at
the span midpoint before taking the circular mean. It uses the departure date
and the model's zero-height fallback. A missing model or horizontal field below
6,000 nT at any sample keeps the entire heading explicitly true. Without aircraft
performance the initial bearing uses variation at the start.
**MH/TC** keeps this heading beside the
original geometric true course, including when wind makes heading unavailable.
Curved paths retain **Varies**. **GS/Wind** labels the combined groundspeed and wind-indicator column.
The shared runway SVG arrows point up for
tailwind (amber), down for headwind (blue-gray), and both ways for a component
rounding to zero (muted). The number is the time-weighted component in
knots over covered parts of the leg. Accessible labels and tooltips explain the integrated altitudes
and `*` marks partial coverage, matching the status **\* Partial winds · still air
outside coverage**. This is not just wind at the destination fix.

AWC interpolates U/V at each surrounding grid cell using actual MSL heights and
forecast times, then blends the resulting vectors by position. Missing intermediate
records can be bridged by valid enclosing heights or forecast hours. Terrain-masked
neighbors do not erase valid adjacent columns. Samples require enclosing heights
and forecast times within geographic coverage, apart from the bounded surface-layer
estimate described below.

Missing forecast coverage uses still air only for uncovered portions and is
explicitly labeled. With current HRRR catalogs, AWC fills the near-ground bracket
using the same forecast hour's 10 m wind and model terrain, interpolating components
up to the lowest valid pressure level. Within the shallow surface layer it uses
the 10 m vector; at/below model terrain remains unavailable. These sampled portions
count as covered, so a small gap below the first pressure level no longer forces
the whole flight to report partial winds. Older pressure-only catalogs retain
their original limits. See [surface wind sampling](../weather-awc/grids/winds.md#route-sampling).
A displayed estimated
connection or one hold circuit advances the planning ETA, allowing time-specific
wind queries downstream. Wind coverage and capability status include these
estimated sections. An unsolved path or unflyable track still makes downstream
ETA unknown. The measured-leg and unknown-total contracts remain unchanged. Missing aircraft,
fuel, altitude solutions and providers keep their existing independent fallbacks.
The summary, NavLog and terrain graph consume one result, including when the
NavLog is collapsed.

## Verification

Run `node --import=tsx --import=./test/helpers/assets.ts tools/benchmark-route-winds.ts`
to time the two alternative solves after the current target has warmed the
column cache. The benchmark reports the median of 19 runs after six warmups,
load counts and trip totals for two synthetic grid spacings. It also compares
3,840 repeated column queries at an exact height with an outage across
19 forecast hours and 15 pressure levels. Timings exclude
network, storage, rendering and magnetic table formatting.

`packages/domain/test/route-wind.test.ts` retains six numeric heading/WCA/GS
examples from `archive/2024-spring/da40-computer/src/e6b.ts`, plus tangent,
zero-progress and strong-tailwind cases. The 2026-12-13 comparison executed that
archived source (SHA-256 `3692f39d593c1610d914955ac3a16833f2fb42ed9a339fa5fc4f740ff2dc7256`)
against 25,007 input combinations. With wind below TAS, heading/GS differences
were below 1.2e-13 degrees/knots; tangent differences were below 5e-6. Sixteen
archived tangent results were roundoff-only GS below 1e-5 kt, which ZLayer rejects.
The archive uses west-positive variation; ZLayer uses east-positive declination.
Converting that sign made magnetic headings identical. These measurements apply
to that comparison, not forecast accuracy or operational qualification.

`packages/domain/test/route-flight.test.ts` checks blocked tracks and a flyable
track in increasing crosswind with and without a midpoint. It also covers calm
equivalence, climb reach, 500 ft/min continuity, phase fuel, estimated connections,
altitude shear, wind-resolved constraints against independent distance integration
and unknown departure heights or ETAs. Constant-speed tests compare coverage,
time and fuel against closed-form results for forecast edges during climb,
cruise and descent. The route wind client test covers three nearby departure
times that previously produced discontinuous headwind estimates.
See [AWC verification](../weather-awc/grids/winds.md#verification) for sampling,
acquisition and offline recovery. Focused browser cases cover bridge
revocation/reconnect, coalesced background refreshes, hung-query timeout/retry,
first-climb stability during refresh and failure, terrain recovery without
rescaling, equivalent route reloads, true-course
preservation, stale results, shared totals and phone rows. These are implementation regressions;
independent operational comparison and physical-device qualification remain separate.
