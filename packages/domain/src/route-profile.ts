import type { ProfileRate } from './route-profile-rates.js';
import { isRecord } from '@zlayer/contracts';
import type { RouteDraft, RoutePlan, RouteWaypoint } from './route-model.js';
import { routeIdentificationKey } from './route-identification.js';
import { routeProfileGeometry, type ProfileGeometryLeg, type ProfileGeometryPoint } from './route-profile-geometry.js';
import { performanceHeight, altitudeFromPerformance } from './route-profile-atmosphere.js';
import { solveProfile } from './route-profile-solver.js';
import { boundsAt, clamp, constrainLegs, legBounds, PROFILE_MAX_FT, PROFILE_MIN_FT, type PointConstraint } from './route-profile-bounds.js';
export { PROFILE_MAX_FT, PROFILE_MIN_FT } from './route-profile-bounds.js';
export { planningTas } from './route-profile-atmosphere.js';

export type ClimbMode = 'cruise' | 'vy' | 'vx';
// The field name carries the speed reference, including in older saved profiles.
type PhaseAirspeed = { iasKt: number; tasKt?: never } | { tasKt: number; iasKt?: never };
export type VerticalPerformance = PhaseAirspeed & { rateFpm: number; fuelGph?: number };
export type CruiseSpeedInput = { cruiseTasKt: number; cruiseIasKt?: never } | { cruiseIasKt: number; cruiseTasKt?: never };
export type AircraftPerformance = CruiseSpeedInput & {
  id: string; name: string; cruiseFuelGph?: number;
  climb: { cruise: VerticalPerformance; vy?: VerticalPerformance; vx?: VerticalPerformance };
  descent: VerticalPerformance;
};
export type AltitudeTiming = 'start' | 'finish';
export const defaultAltitudeTiming = (fromFt: number, toFt: number): AltitudeTiming => toFt > fromFt ? 'start' : 'finish';
export type CrossingAltitude = {
  /** Saved 'at' applies only at the fix. New exact entries set the onward level. */
  point: string; relation: 'level' | 'at' | 'above' | 'below' | 'between'; altitudeFt: number; maximumAltitudeFt?: number;
  timing?: AltitudeTiming;
};
export type ClimbOverride = { mode: ClimbMode } | { mode: 'custom'; performance: VerticalPerformance };
/** Retained for existing route drafts. New edits only set per-leg climb performance. */
export type LegAltitudes = { altitudeFt?: number; minimumAltitudeFt?: number; maximumAltitudeFt?: number };
export type LegProfileOverride = LegAltitudes & { from: string; to: string; climb?: ClimbOverride };
export type RouteProfileIntent = {
  cruiseAltitudeFt: number; aircraft?: AircraftPerformance;
  /** Legacy route-wide choice, converted to explicit legs after references resolve. */
  climbMode?: ClimbMode;
  crossings: readonly CrossingAltitude[]; legs: readonly LegProfileOverride[];
};
export const DEFAULT_ROUTE_PROFILE: RouteProfileIntent = {
  cruiseAltitudeFt: 5500, crossings: [], legs: [],
};
/** Broad input sanity ceiling in US gal/h for the whole aircraft. */
export const MAX_FUEL_FLOW_GPH = 100_000;
export const profileAltitudeValid = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= PROFILE_MIN_FT && value <= PROFILE_MAX_FT;
const between = (value: unknown, low: number, high: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= low && value <= high;
const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 2048;
const optionalFuel = (value: unknown): boolean => value === undefined || between(value, 0, MAX_FUEL_FLOW_GPH);
const validSpeed = (ias: unknown, tas: unknown, max: number) =>
  ias === undefined ? between(tas, 20, max) : tas === undefined && between(ias, 20, max);
export function isVerticalPerformance(value: unknown): value is VerticalPerformance {
  return isRecord(value) && validSpeed(value.iasKt, value.tasKt, 400) && between(value.rateFpm, 50, 6000) && optionalFuel(value.fuelGph);
}
export function isClimbOverride(value: unknown): value is ClimbOverride {
  return isRecord(value) && (value.mode === 'custom' ? isVerticalPerformance(value.performance)
    : value.mode === 'cruise' || value.mode === 'vy' || value.mode === 'vx');
}
export function isAircraftPerformance(value: unknown): value is AircraftPerformance {
  return isRecord(value) && text(value.id) && text(value.name) && value.name.trim().length > 0 && value.name.length <= 80 &&
    validSpeed(value.cruiseIasKt, value.cruiseTasKt, 500) && optionalFuel(value.cruiseFuelGph) && isVerticalPerformance(value.descent) && isRecord(value.climb) &&
    isVerticalPerformance(value.climb.cruise) && (value.climb.vy === undefined || isVerticalPerformance(value.climb.vy)) &&
    (value.climb.vx === undefined || isVerticalPerformance(value.climb.vx));
}
export function isRouteProfileIntent(value: unknown): value is RouteProfileIntent {
  if (!isRecord(value) || !profileAltitudeValid(value.cruiseAltitudeFt) ||
    value.climbMode !== undefined && (typeof value.climbMode !== 'string' || !['cruise', 'vy', 'vx'].includes(value.climbMode)) ||
    value.aircraft !== undefined && !isAircraftPerformance(value.aircraft) ||
    !Array.isArray(value.crossings) || value.crossings.length > 2000 ||
    !Array.isArray(value.legs) || value.legs.length > 2000) return false;
  return value.crossings.every(c => isRecord(c) && text(c.point) && profileAltitudeValid(c.altitudeFt) &&
      (c.timing === undefined || c.relation === 'level' && (c.timing === 'start' || c.timing === 'finish')) &&
      (c.relation === 'between' ? profileAltitudeValid(c.maximumAltitudeFt) && c.maximumAltitudeFt >= c.altitudeFt
        : c.maximumAltitudeFt === undefined && (c.relation === 'at' || c.relation === 'level' || c.relation === 'above' || c.relation === 'below'))) &&
    new Set(value.crossings.map(c => c.point)).size === value.crossings.length &&
    value.legs.every(l => isRecord(l) && text(l.from) && text(l.to) &&
      (l.altitudeFt !== undefined || l.minimumAltitudeFt !== undefined || l.maximumAltitudeFt !== undefined || l.climb !== undefined) &&
      (l.altitudeFt === undefined || profileAltitudeValid(l.altitudeFt)) &&
      (l.minimumAltitudeFt === undefined || profileAltitudeValid(l.minimumAltitudeFt)) &&
      (l.maximumAltitudeFt === undefined || profileAltitudeValid(l.maximumAltitudeFt) &&
        (l.minimumAltitudeFt === undefined || l.minimumAltitudeFt <= l.maximumAltitudeFt)) &&
      (l.climb === undefined || isClimbOverride(l.climb))) &&
    new Set(value.legs.map(l => profileLegKey(l.from, l.to))).size === value.legs.length;
}

/** Occurrence identity survives row insertion, but never follows a replaced point. */
export const profilePointKey = (point: RouteWaypoint) => JSON.stringify([point.source.entryId, routeIdentificationKey(point)]);

export const profileLegKey = (from: string, to: string) => JSON.stringify([from, to]);

/** Preserve an old global choice on existing directed legs, never on future legs. */
export function migrateRouteProfileClimb(draft: RouteDraft, plan: RoutePlan): RouteDraft {
  if (!draft.profile?.climbMode) return draft;
  const { climbMode, ...profile } = draft.profile;
  if (climbMode === 'cruise') return { ...draft, profile };
  const legs = new Map(profile.legs.map(leg => [profileLegKey(leg.from, leg.to), {
    ...leg, climb: leg.climb ?? { mode: climbMode },
  }]));
  for (const leg of plan.legs) {
    const from = profilePointKey(leg.from), to = profilePointKey(leg.to), id = profileLegKey(from, to);
    if (!legs.has(id)) legs.set(id, { from, to, climb: { mode: climbMode } });
  }
  const migrated = { ...profile, legs: [...legs.values()] };
  return isRouteProfileIntent(migrated) ? { ...draft, profile: migrated } : draft;
}
/** A constant-TAS vertical segment is linear in feet up to this sample. */
export type ProfilePosition = { distanceNm: number; altitudeFt: number; linear?: true };
export function interpolateProfileAltitude(fromFt: number, toFt: number, fraction: number, linear = false): number {
  if (fraction <= 0 || fromFt === toFt) return fromFt;
  if (fraction >= 1) return toFt;
  if (linear) return fromFt + (toFt - fromFt) * fraction;
  return altitudeFromPerformance(performanceHeight(fromFt) + (performanceHeight(toFt) - performanceHeight(fromFt)) * fraction);
}
/** First path sample at or beyond this distance. */
export function profilePathIndex(path: readonly ProfilePosition[], distance: number): number {
  let low = 0, high = path.length;
  while (low < high) { const mid = (low + high) >>> 1; if (path[mid]!.distanceNm < distance) low = mid + 1; else high = mid; }
  return low;
}
export function profileAltitudeAt(path: readonly ProfilePosition[], distance: number): number | null {
  if (!Number.isFinite(distance) || !path.length || distance < path[0]!.distanceNm || distance > path.at(-1)!.distanceNm) return null;
  const low = profilePathIndex(path, distance);
  const end = path[low]!;
  if (end.distanceNm === distance) return end.altitudeFt;
  const start = path[low - 1]!;
  return interpolateProfileAltitude(start.altitudeFt, end.altitudeFt, (distance - start.distanceNm) / (end.distanceNm - start.distanceNm), end.linear);
}
export type ProfileLeg = ProfileGeometryLeg & {
  targetFt: number; savedTarget?: true; minimumAltitudeFt?: number; maximumAltitudeFt?: number; path: ProfilePosition[]; issue?: string;
  windBlocked?: true;
  /** Limiting bounds of a failed performance check. These are not a solved path. */
  performanceGap?: { start: ProfilePosition; end: ProfilePosition; reachableFt: number };
  /** Display only. Never integrated for time, fuel, wind, glide or clearance. */
  reachablePath?: ProfilePosition[];
  arrivalStatus?: 'overhead' | 'unresolved';
  climb: ClimbOverride;
};
export type FlightProfile = {
  legs: ProfileLeg[];
  /** An isolated requirement or field elevation is not a calculated crossing. */
  points: (ProfileGeometryPoint & { altitudeFt?: number; anchorOnly?: true; reachableFt?: number;
    ground?: true; fieldFt?: number; changeFrom?: { ident: string; altitudeFt: number } })[];
  issues: string[]; orphaned: number;
};

export function profileAltitudeRange(path: readonly ProfilePosition[]) {
  if (!path.length) return;
  let low = Infinity, high = -Infinity;
  for (const p of path) {
    low = Math.min(low, p.altitudeFt);
    high = Math.max(high, p.altitudeFt);
  }
  return { low, high };
}

/** Procedure selections express airport operations, not every airport-shaped fix.
 * STARs describe arrival routing; they do not themselves select a landing. */
function profileGroundAirports(plan: RoutePlan): Set<RouteWaypoint> {
  const departures = plan.entries.filter(entry => entry.departure).map(entry => entry.id);
  const arrivals = plan.entries.filter(entry => entry.approach).map(entry => entry.id);
  if (!departures.length && plan.entries[0]) departures.push(plan.entries[0].id);
  if (!arrivals.length && plan.entries.at(-1)) arrivals.push(plan.entries.at(-1)!.id);
  const operations = new Set([...departures, ...arrivals]);
  return new Set(plan.waypoints.filter(point => point.layer === 'airports' && point.edit && operations.has(point.edit.entryId)));
}

const feet = (ft: number) => Math.round(ft).toLocaleString('en-US');

/** Field elevation is a floor even with a manual crossing. Only a runway
 * endpoint inherits the selected airport elevation, never an arbitrary MAP. */
function pointConstraints(plan: RoutePlan, profile: FlightProfile, intent: RouteProfileIntent) {
  const ground = profileGroundAirports(plan);
  const runways = new Map<RouteWaypoint, RouteWaypoint>();
  for (const path of plan.terminalPaths ?? []) {
    if (!ground.has(path.airport)) continue;
    const runway = path.kind === 'approach' ? path.waypoints.find(p => p.approachLandingEnd) :
      path.kind === 'departure' ? path.waypoints[0] : undefined;
    if (runway && /^RW\d{2}[LRC]?$/.test(runway.ident)) runways.set(runway, path.airport);
  }
  const crossings = new Map(intent.crossings.map(c => [c.point, c]));
  const constraints = new Map<RouteWaypoint, PointConstraint>();
  for (const position of profile.points) {
    const { point } = position;
    const key = profilePointKey(point), crossing = crossings.get(key);
    const airport = runways.get(point) ?? (ground.has(point) ? point : undefined);
    const elevation = airport && (airport.feature.properties.elevationFt ?? point.feature.properties.elevationFt);
    const fieldFt = profileAltitudeValid(elevation) ? elevation : undefined;
    const low = Math.max(fieldFt ?? PROFILE_MIN_FT, crossing && crossing.relation !== 'below' ? crossing.altitudeFt : PROFILE_MIN_FT);
    const high = crossing && crossing.relation !== 'above' ? crossing.maximumAltitudeFt ?? crossing.altitudeFt : PROFILE_MAX_FT;
    const exactWindow = crossing?.relation === 'between' && crossing.altitudeFt === crossing.maximumAltitudeFt;
    if (airport) position.ground = true;
    if (fieldFt !== undefined) position.fieldFt = fieldFt;
    constraints.set(point, { low, high, ground: !!airport, fieldFt, crossing,
      exact: exactWindow || crossing?.relation === 'at' || crossing?.relation === 'level' });
    crossings.delete(key);
  }
  profile.orphaned += crossings.size;
  return constraints;
}

/** Start works backwards from the new level, carrying earlier ceilings/floors
 * back over automatic fixes. Finish works forwards from the old level, so a
 * required change at a window isn't undone on the next leg. Only preferences
 * change here. The solver still applies every hard bound and performance limit. */
function planLevels(profile: FlightProfile, constraints: ReadonlyMap<RouteWaypoint, PointConstraint>,
  cruise: number) {
  const { legs } = profile, first = legs[0];
  let previous: { ident: string; altitudeFt: number } | undefined;
  let start = 0, activeFt = cruise;
  const targetUntil = (end: number, target: number, timing?: AltitudeTiming) => {
    const early = timing === 'start';
    for (let offset = 0; offset < end - start; offset++) {
      const i = early ? end - 1 - offset : start + offset;
      const leg = legs[i]!;
      if (timing) {
        const fix = early ? leg.to : leg.from;
        const neighbor = offset ? legs[early ? i + 1 : i - 1] : undefined;
        target = clamp(target, boundsAt(constraints.get(fix)!, leg, neighbor));
      }
      if (!leg.savedTarget) leg.targetFt = target;
    }
    start = end;
  };
  for (const position of profile.points) {
    const { point } = position, bound = constraints.get(point)!;
    const end = (position.incomingIndex ?? -1) + 1;
    if (bound.ground) {
      targetUntil(end, activeFt);
      activeFt = cruise;
      previous = undefined;
      continue;
    }
    if (previous) position.changeFrom = previous;
    const crossing = bound.crossing;
    if (crossing?.relation === 'level') {
      const { altitudeFt } = crossing;
      const timing = previous && (crossing.timing ?? defaultAltitudeTiming(previous.altitudeFt, altitudeFt));
      targetUntil(end, timing === 'start' ? altitudeFt : previous?.altitudeFt ?? cruise, timing);
      activeFt = altitudeFt;
      previous = { ident: point.ident, altitudeFt };
    } else if (point === first?.from) {
      previous = { ident: point.ident, altitudeFt: clamp(first.targetFt, boundsAt(bound, undefined, first)) };
    }
  }
  targetUntil(legs.length, activeFt);
}

function arrivalIssue(leg: ProfileLeg, point: PointConstraint, low: number, rate: number) {
  const ground = point.fieldFt, end = leg.path.at(-1)!.altitudeFt;
  if (ground === undefined) {
    if (point.exact) return;
    leg.arrivalStatus = 'unresolved';
    return `${leg.to.ident}: field elevation unknown · set an exact crossing altitude to plan the arrival`;
  }
  if (end > ground + 1) {
    leg.arrivalStatus = 'overhead';
    const reason = point.low > ground ? 'manual crossing' : legBounds(leg).low > ground ? 'leg minimum' :
      `selected descent ${rate} ft/min · ${((end - ground) / rate).toFixed(1)} more min to field elevation`;
    return `${leg.to.ident}: arrive at ${feet(end)} ft MSL, ${feet(end - ground)} ft above field elevation · ${reason}`;
  }
  if (low < ground - 1 && (leg.path.at(-2)?.altitudeFt ?? end) < end - 1e-6) {
    leg.arrivalStatus = 'unresolved';
    return `${leg.to.ident}: path climbs to field elevation (${feet(ground)} ft MSL) · review arrival altitude`;
  }
  return undefined;
}

/** Advisory checks run only after the whole section is solved. They cannot
 * change the path or turn a missed target into an infeasible leg. */
function diagnoseSection(section: ProfileLeg[], constraints: ReadonlyMap<RouteWaypoint, PointConstraint>,
  cruise: number, descentRate: number, issues: string[]) {
  let lowest = Infinity, highest = -Infinity;
  let span: { start: string; ft: number; low: number; high: number } | undefined;
  for (const leg of section) {
    const { low, high } = profileAltitudeRange(leg.path)!;
    lowest = Math.min(lowest, low);
    highest = Math.max(highest, high);
    const from = constraints.get(leg.from)!, to = constraints.get(leg.to)!;
    if (leg.hold) continue;
    if (leg.savedTarget && (leg.targetFt < low - 1 || leg.targetFt > high + 1)) {
      const nearest = clamp(leg.targetFt, { low, high });
      leg.issue = `${leg.from.ident} → ${leg.to.ident}: Cruise target not reached · target ${feet(leg.targetFt)} ft, closest ${feet(nearest)} ft`;
    }

    // Automatic fixes do not break a pair of equal authored crossings.
    if (from.exact || from.ground) {
      span = from.exact && from.low !== from.fieldFt
        ? { start: leg.from.ident, ft: from.low, low: from.low, high: from.low } : undefined;
    }
    if (span && clamp(span.ft, boundsAt(from, undefined, leg)) !== span.ft) span = undefined;
    if (span) {
      span.low = Math.min(span.low, low);
      span.high = Math.max(span.high, high);
      if (to.exact && to.low === span.ft && to.low !== to.fieldFt &&
          (span.low < span.ft - 1 || span.high > span.ft + 1))
        issues.push(`${span.start} → ${leg.to.ident}: planned ${feet(span.low)}–${feet(span.high)} ft between equal crossings`);
    }
    if (to.ground) {
      const arrival = arrivalIssue(leg, to, low, descentRate);
      if (arrival) {
        if (leg.issue) issues.push(leg.issue);
        leg.issue = arrival;
      }
    }
    if (from.fieldFt !== undefined && (leg.path[1]?.altitudeFt ?? Infinity) < from.fieldFt - 1e-6)
      issues.push(`${leg.from.ident}: path descends from field elevation · review departure altitude`);
  }
  // Only one default cruise warning per connected section.
  if (highest < cruise - 1 || lowest > cruise + 1) {
    const missed = section.find(leg => !leg.issue && !leg.hold && !leg.savedTarget && leg.targetFt === cruise &&
      clamp(cruise, legBounds(leg)) === cruise &&
      !(leg.from.approachPhase === 'approach' && leg.to.approachPhase === 'approach'));
    if (missed) missed.issue = `Cruise target not reached · default ${feet(cruise)} ft, closest ${feet(clamp(cruise, { low: lowest, high: highest }))} ft`;
  }
}

function publishCrossings(result: FlightProfile, constraints: ReadonlyMap<RouteWaypoint, PointConstraint>) {
  const heights = new Map<RouteWaypoint, Map<number, number>>();
  const unreachable = new Map<RouteWaypoint, number>();
  const setHeight = (point: RouteWaypoint, position: ProfilePosition) => {
    if (!heights.has(point)) heights.set(point, new Map());
    heights.get(point)!.set(position.distanceNm, position.altitudeFt);
  };
  for (const leg of result.legs) {
    if (leg.performanceGap?.end.distanceNm === leg.endNm) unreachable.set(leg.to, leg.performanceGap.reachableFt);
    if (leg.path.length) {
      setHeight(leg.from, leg.path[0]!); setHeight(leg.to, leg.path.at(-1)!);
    }
  }
  result.points = result.points.map(p => {
    const reachableFt = unreachable.get(p.point);
    if (reachableFt !== undefined) {
      const bound = constraints.get(p.point)!;
      const anchor = heights.get(p.point)?.get(p.distanceNm) ?? (bound.exact ? bound.low : bound.fieldFt);
      return { ...p, reachableFt, anchorOnly: true as const, ...(anchor === undefined ? {} : { altitudeFt: anchor }) };
    }
    const altitudeFt = heights.get(p.point)?.get(p.distanceNm);
    if (altitudeFt === undefined) {
      const bound = constraints.get(p.point)!;
      const anchor = bound.low <= bound.high && (bound.low === bound.fieldFt || bound.exact);
      return anchor ? { ...p, altitudeFt: bound.low, anchorOnly: true as const } : p;
    }
    const limit = p.point.procedureAltitude;
    if (limit && (limit.low !== null && altitudeFt < limit.low - 1e-6 ||
        limit.high !== null && altitudeFt > limit.high + 1e-6)) {
      const published = limit.low === null ? `≤ ${feet(limit.high!)}` : limit.high === null ? `≥ ${feet(limit.low)}` :
        limit.low === limit.high ? feet(limit.low) : `${feet(limit.low)}–${feet(limit.high)}`;
      result.issues.push(`${p.point.ident}: planned ${feet(altitudeFt)} ft conflicts with published ${published} ft`);
    }
    return { ...p, altitudeFt };
  });
}

/** Prepare the fixed geometry, constraints and targets once per wind solution.
 * A supplied baseline contributes geometry only. Never carry a previous path,
 * failure or resolved altitude into the next pass. */
export function createProfileSolver(plan: RoutePlan, intent = plan.profile ?? DEFAULT_ROUTE_PROFILE,
  geometry: ReturnType<typeof routeProfileGeometry> = routeProfileGeometry(plan)) {
  const points = geometry.points.map(({ point, distanceNm, incomingIndex }) =>
    ({ point, distanceNm, ...(incomingIndex === undefined ? {} : { incomingIndex }) }));
  const overrides = new Map(intent.legs.map(l => [profileLegKey(l.from, l.to), l]));
  const legs = geometry.legs.map(({ from, to, coordinates, startNm, endNm, hold, estimated, routeLegIndex }): ProfileLeg => {
    const key = profileLegKey(profilePointKey(from), profilePointKey(to)), override = overrides.get(key);
    overrides.delete(key);
    return { from, to, coordinates, startNm, endNm, hold, estimated,
      ...(routeLegIndex === undefined ? {} : { routeLegIndex }),
      targetFt: override?.altitudeFt ?? intent.cruiseAltitudeFt,
      ...(override?.altitudeFt === undefined ? {} : { savedTarget: true }),
      ...(override?.minimumAltitudeFt === undefined ? {} : { minimumAltitudeFt: override.minimumAltitudeFt }),
      ...(override?.maximumAltitudeFt === undefined ? {} : { maximumAltitudeFt: override.maximumAltitudeFt }),
      climb: override?.climb ?? { mode: intent.climbMode ?? 'cruise' }, path: [] };
  });
  const prepared: FlightProfile = { legs, points, orphaned: overrides.size, issues: [] };
  const initialFt = legs[0]?.targetFt ?? intent.cruiseAltitudeFt;
  const constraints = pointConstraints(plan, prepared, intent);
  planLevels(prepared, constraints, intent.cruiseAltitudeFt);
  constrainLegs(legs, constraints);
  return (rates?: readonly (readonly ProfileRate[])[]): FlightProfile => {
    const result: FlightProfile = { ...prepared, legs: legs.map(leg => ({ ...leg, path: [] })), issues: [] };
    if (intent.aircraft) {
      const sections = solveProfile(result.legs, constraints, initialFt, intent.aircraft, rates);
      for (const section of sections) diagnoseSection(section, constraints, intent.cruiseAltitudeFt, intent.aircraft.descent.rateFpm, result.issues);
      publishCrossings(result, constraints);
    }
    result.issues = [...new Set([...result.issues, ...result.legs.flatMap(leg => leg.issue ? [leg.issue] : [])])];
    return result;
  };
}

/** Published restrictions are advisory and never feed back into the solver. */
export function calculateFlightProfile(plan: RoutePlan, intent = plan.profile ?? DEFAULT_ROUTE_PROFILE, rates?: readonly (readonly ProfileRate[])[]): FlightProfile {
  return createProfileSolver(plan, intent)(rates);
}
