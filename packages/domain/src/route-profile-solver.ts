import { profilePhasePerformance } from './route-profile-performance.js';
import { profileRates, profileRatePath, type ProfileRate } from './route-profile-rates.js';
import type { RouteWaypoint } from './route-model.js';
import type { AircraftPerformance, ProfileLeg, ProfilePosition } from './route-profile.js';
import { boundsAt, clamp, legBounds, PROFILE_MAX_FT, PROFILE_MIN_FT, type Bounds, type PointConstraint } from './route-profile-bounds.js';

type Capability = ReturnType<typeof profileRates>;
const epsilon = 1e-7;

/** Intersect reachable intervals in both directions. An automatic landing pins
 * the field when reachable. Otherwise the hard bounds still apply overhead. */
function reachable(original: Bounds[], points: PointConstraint[], rates: Capability[]) {
  const bounds = original.map(b => ({ ...b }));
  for (let i = 1; i < bounds.length; i++) {
    const { up, down } = rates[i - 1]!;
    const b = bounds[i]!, p = bounds[i - 1]!;
    const lowest = down.below(p.low), highest = up.above(p.high);
    b.low = Math.max(b.low, lowest);
    b.high = Math.min(b.high, highest);
    if (b.low > b.high + epsilon) {
      // Walk back to the closest incompatible bound. Keep independently
      // feasible sections on either side of the conflict.
      const required = { ...original[i]! };
      let start = i - 1;
      for (; start >= 0; start--) {
        const capability = rates[start]!;
        required.low = Math.max(capability.up.below(required.low), original[start]!.low);
        required.high = Math.min(capability.down.above(required.high), original[start]!.high);
        if (required.low > required.high + epsilon) break;
      }
      const climbing = b.low > highest;
      return { start: Math.max(0, start), end: i, climbing, limit: climbing ? highest : lowest };
    }
    const field = points[i]!.fieldFt;
    if (field !== undefined && b.low <= field + epsilon) {
      // Keep a later climb (including a missed approach) from lifting the landing.
      original[i]!.high = b.high = b.low;
    }
  }
  for (let i = bounds.length - 2; i >= 0; i--) {
    const { up, down } = rates[i]!;
    const b = bounds[i]!, next = bounds[i + 1]!;
    b.low = Math.max(b.low, up.below(next.low));
    b.high = Math.min(b.high, down.above(next.high));
  }
  return { bounds };
}

/** Display chords span at most 100 ft. Retain the phase's exact interpolation. */
function samplePath(start: number, end: number, target: number, rates: Capability) {
  const knots = profileRatePath(start, end, target, rates);
  knots[0]!.altitudeFt = start;
  knots.at(-1)!.altitudeFt = end;
  const path: ProfilePosition[] = [];
  for (const [i, point] of knots.entries()) {
    const before = knots[i - 1], endFt = point.altitudeFt;
    if (!before || before.altitudeFt === endFt) { path.push(point); continue; }
    const startFt = before.altitudeFt, step = endFt > startFt ? 100 : -100;
    const { height, linear } = (step > 0 ? rates.up : rates.down).scale;
    const initial = height(startFt), span = height(endFt) - initial;
    const interpolation = linear ? { linear: true as const } : {};
    for (let ft = (step > 0 ? Math.floor(startFt / 100) + 1 : Math.ceil(startFt / 100) - 1) * 100;
      step > 0 ? ft < endFt : ft > endFt; ft += step) {
      path.push({ distanceNm: before.distanceNm + (point.distanceNm - before.distanceNm) *
        (height(ft) - initial) / span, altitudeFt: ft, ...interpolation });
    }
    path.push({ ...point, ...interpolation });
  }
  return path;
}

/** Leave an unknown prefix blank. Resume when a fix has its own starting
 * height or bounds, without guessing the height or time across the gap. */
function anchoredSection(section: ProfileLeg[], departure: ProfileLeg, constraints: ReadonlyMap<RouteWaypoint, PointConstraint>) {
  let issue: string | undefined;
  for (const [i, leg] of section.entries()) {
    const point = constraints.get(leg.from)!;
    const bounds = boundsAt(point, undefined, leg);
    const known = point.ground ? point.fieldFt !== undefined || point.exact
      : leg === departure || bounds.low > PROFILE_MIN_FT || bounds.high < PROFILE_MAX_FT;
    if (known) return i ? section.slice(i) : section;
    issue ??= `Set a crossing altitude at ${leg.from.ident} to start this section` +
      (point.ground ? ' · field elevation unknown, set Min and Max equal' : '');
    leg.issue = issue;
  }
  return [];
}

/** Solve connected sections independently. Only hard conflicts split a section. */
export function solveProfile(legs: ProfileLeg[], constraints: ReadonlyMap<RouteWaypoint, PointConstraint>,
  initialFt: number, aircraft: AircraftPerformance, winds?: readonly (readonly ProfileRate[])[]) {
  const capabilities = new Map<ProfileLeg, Capability>();
  const pending: ProfileLeg[][] = [], solved: ProfileLeg[][] = [];
  let run: ProfileLeg[] = [];
  for (const [index, leg] of legs.entries()) {
    const climb = profilePhasePerformance(leg, aircraft, leg.hold ? 0 : 1, 0);
    if (!climb) leg.issue ??= `${leg.from.ident} → ${leg.to.ident}: selected climb performance is unavailable`;
    if (leg.issue || run.at(-1)?.to !== leg.from) run = [];
    if (leg.issue || !climb) continue;
    if (!run.length) pending.push(run);
    run.push(leg);
    const descent = leg.hold ? climb : profilePhasePerformance(leg, aircraft, -1, 0)!;
    capabilities.set(leg, profileRates(leg.startNm, leg.endNm, climb, descent, leg.hold ? undefined : winds?.[index]));
  }

  sections: while (pending.length) {
    const section = anchoredSection(pending.pop()!, legs[0]!, constraints);
    if (!section.length) continue;
    const fixes = [section[0]!.from, ...section.map(leg => leg.to)];
    const points = fixes.map(fix => constraints.get(fix)!);
    const rates = section.map(leg => capabilities.get(leg)!);
    const original = points.map((p, i) => boundsAt(p, section[i - 1], section[i]));
    const first = points[0]!, start = original[0]!;
    // Fix the departure before looking ahead. This also protects a known
    // ground stop when the inbound leg was unsolved.
    const preferred = first.fieldFt ?? (section[0] === legs[0] ? initialFt : section[0]!.targetFt);
    if (section[0] === legs[0] || first.fieldFt !== undefined) start.low = start.high = clamp(preferred, start);
    const result = reachable(original, points, rates);
    if (!result.bounds) {
      const { start, end, climbing, limit: reachableFt } = result;
      const issue = `${fixes[start]!.ident} → ${fixes[end]!.ident}: altitude constraints exceed the selected climb or descent performance · ` +
        `${climbing ? 'highest' : 'lowest'} reachable ${Math.round(reachableFt).toLocaleString('en-US')} ft MSL at ${fixes[end]!.ident}`;
      // A retry with forecast winds seeds one continuous slope across the gap.
      const linear = rates.slice(start, end).every(rate => (climbing ? rate.up : rate.down).scale.linear);
      const gap = {
        reachableFt,
        start: { distanceNm: section[start]!.startNm, altitudeFt: climbing ? original[start]!.high : original[start]!.low },
        end: { distanceNm: section[end - 1]!.endNm, altitudeFt: climbing ? original[end]!.low : original[end]!.high,
          ...(linear ? { linear: true as const } : {}) },
      };
      // Trace the limiting climb/descent backward, using the same per-leg
      // capability as the failure check. Keep it separate from leg.path.
      let remaining = reachableFt;
      for (let i = end - 1; i >= start; i--) {
        const leg = section[i]!, rate = rates[i]!;
        leg.issue = issue;
        leg.performanceGap = gap;
        const before = climbing ? rate.up.below(remaining) : rate.down.above(remaining);
        leg.reachablePath = samplePath(before, remaining, remaining, rate);
        remaining = before;
      }
      if (start) pending.push(section.slice(0, start));
      if (end < section.length) pending.push(section.slice(end));
      continue;
    }
    const { bounds } = result;
    let altitude = clamp(preferred, bounds[0]!);
    for (const [i, leg] of section.entries()) {
      const capability = rates[i]!, { up, down } = capability;
      const b = bounds[i + 1]!;
      if (leg.hold) leg.targetFt = altitude;
      const target = clamp(leg.targetFt, legBounds(leg));
      const goal = points[i + 1]!.fieldFt;
      const end = clamp(goal ?? target,
        { low: Math.max(b.low, down.below(altitude)), high: Math.min(b.high, up.above(altitude)) });
      // Zero vertical capability can permit an airborne level-off. At a field
      // it would substitute cruise at ground level for takeoff or landing.
      const field = points[i]!.fieldFt;
      const departure = field !== undefined && altitude === field && Math.max(target, end) > altitude &&
        capability.knots[0]!.climbPerNm === 0;
      const arrival = goal !== undefined && end === goal && Math.max(target, altitude) > end &&
        capability.knots.at(-1)!.descentPerNm === 0;
      if (!leg.hold && leg.endNm > leg.startNm && (departure || arrival)) {
        leg.windBlocked = true;
        leg.issue = departure ? `${leg.from.ident}: wind prevents the departure climb` : `${leg.to.ident}: wind prevents the final descent`;
        if (arrival && !departure) leg.arrivalStatus = 'unresolved';
        if (i) pending.push(section.slice(0, i));
        if (i + 1 < section.length) pending.push(section.slice(i + 1));
        continue sections;
      }
      leg.path = samplePath(altitude, end, target, capability);
      altitude = end;
    }
    solved.push(section);
  }
  return solved.reverse(); // Pending sections were processed last to first.
}
