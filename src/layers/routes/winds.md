# NavLog forecast winds

[Routes](README.md) / [Altitude planning](profile.md)

Routes consumes AWC's typed `routeWindContext` store and `sampleRouteWinds` batch
query through the existing core plugin bridge. AWC owns forecast acquisition,
source identity, interpolation and caches; Routes owns aircraft performance,
altitude constraints, wind triangles and the resulting flight plan. There is no
workspace event bus or second weather implementation. Provider revocation aborts
queries; obsolete plans/results cannot publish after edits or unload. Saved
altitudes and aircraft inputs remain unchanged. AWC is optional: unloading it
in Settings stops wind demand and shows **No wind data · still-air estimate**.
Routes never loads the provider automatically. A loaded AWC provider can answer
route queries with its toolbox closed or overlays off.

AWC's selected future time sets departure time. The NavLog profile header's **ETD**
control accepts any future UTC date/time to the minute, including between published
forecast hours. Invalid or past entry cannot change the plan. Its separate **Now**
button restores the current instant; elapsed typed departures also return to Now.
Both controls update the same selection. A past observation or an elapsed pinned
frame remains visible on the weather map while ETD follows Now. Browsing history
does not restart a flight calculation for each past timestamp.
ETD has no separate route persistence. In **Now**, each new calculation request uses
the current instant, including after route or cruise edits and source revisions.
The five-minute refresh does not round departure back to the interval boundary.
Explicit Now also refreshes an already-live departure. Queries advance forecast time with the
calculated ETA along the route. Visible planning refreshes every five minutes and
on resume, even with weather overlays off. Routes and overlays share AWC's lazy
catalog checks, five-minute freshness window and explicit Retry. Concurrent
consumers share one check; failed checks share a thirty-second retry backoff.
**Retry winds** expires that shared catalog backoff through the provider's
`retryRouteWinds` command; it retains reusable immutable forecast inputs.
**Wind source & timing** exposes departure and model run in the shared UTC format
through a keyboard/touch disclosure; the header also retains its provenance tooltip.
The status summary stays concise, with full errors in **Wind failure details**
and **Retry winds** beside the header. A failed check,
restored-only data, old source check or old model run is marked outdated using
AWC's existing freshness thresholds. Unchanged time/revision publications and
unchanged cruise submissions from NavLog or linked Terrain do not restart
calculations. Forecast revisions and clock ticks let the active calculation finish,
coalescing to one pending refresh with the latest inputs. Every calculation has a
three-minute deadline; background updates cannot restart or extend it. A timeout
discards the pending refresh and remains settled until an edit, reconnect,
provider/time selection change or explicit Retry. Timeout/error exposes
**Retry winds**. Cancellation also rejects late query completions.
This is a departure assumption, not a saved
flight schedule or a climb/descent performance forecast.

Background wind refreshes keep the completed flight visible with **refreshing
winds** appended to its status. Its departure/model timestamps stay attached to
that displayed result until the replacement is complete, so the initial climb
does not jump to still air during every refresh. A failed refresh retains that
matching result and its timestamps with **refresh failed** in the status and the
full error in the disclosure. Route or performance edits, selected forecast-time changes and provider
changes invalidate the old flight immediately. Returning to an earlier departure
selection starts a new calculation even if its timestamp matches an old request.
Loading or failure without a matching completed result shows the labeled
still-air estimate. Retained results never extend the request deadline.
Weather supplies the earliest expiry of the local check, source check and
model run. The planning clock rechecks this boundary while retaining a
previous calculation, including after a timeout.

`useRouteFlight` computes the still-air baseline once per resolved plan and passes
it into the wind solver. Each foreground input owns a `flight-scheduler.ts`
instance that cancels outstanding work on disposal, enforces the deadline and
keeps only the latest pending refresh. The hook creates a new request for each
forecast revision or clock tick and keeps the departure attached to that request. The input
key includes resolved profile geometry, ground elevations, waypoint occurrences
and altitude/performance intent. Equivalent reference reloads reuse the numerical
solution, rebinding its waypoints to the current plan for row lookups and edits.
Resolver revisions and display metadata alone do not restart wind calculations.
Completed requests can publish while a newer background refresh is pending, retaining their
own provenance. Disposed owners cannot publish. Ordinary UI renders reuse the
request and baseline. Each wind solve prepares the fixed geometry, crossing
bounds and level targets once. Each pass computes fresh paths, reachable limits
and diagnostics. The summary and open NavLog share the resulting rows.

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
`60 × selected rate / wind-adjusted GS`, using IAS-to-TAS conversion at the
station's current altitude. The solver expresses this capability in the integral
height coordinate from [the altitude model](profile.md#altitude-calculation),
multiplying the physical gradient by local TAS/IAS. The existing
constraint solver integrates these capabilities in both directions and intersects
their piecewise-linear envelopes. It retains crossing windows, level changes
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

Time and fuel integrate the resulting path, split at every phase boundary and
wind cell. This preserves the entered ft/min rather than changing time on a
fixed still-air climb path. Altitude and ETA iterate to within 3 ft and 0.6 seconds
at the sampling stations, with at most twelve iterations and 8,192 stations.
Nonconvergence or excess scope is explicit and follows the refresh-failure behavior
above. These tolerances bound the iteration, not forecast error. Spatial
sampling, fixed aircraft IAS/rates, ISA conditions, and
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
and unknown departure heights or ETAs.
See [AWC verification](../weather-awc/grids/winds.md#verification) for sampling,
acquisition and offline recovery. Focused browser cases cover bridge
revocation/reconnect, coalesced background refreshes, hung-query timeout/retry,
first-climb stability during refresh and failure, terrain recovery without
rescaling, equivalent route reloads, true-course
preservation, stale results, shared totals and phone rows. These are implementation regressions;
independent operational comparison and physical-device qualification remain separate.
