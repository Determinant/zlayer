import { profileRates, profileRatePath, type ProfileRate } from './route-profile-rates.js';
import { isRecord } from '@zlayer/contracts';
import type { RouteDraft, RoutePlan, RouteWaypoint } from './route-model.js';
import { routeIdentificationKey } from './route-identification.js';
import { routeProfileGeometry, type ProfileGeometryLeg } from './route-profile-geometry.js';
import { performanceHeight, altitudeFromPerformance } from './route-profile-atmosphere.js';
import { profilePhasePerformance } from './route-profile-performance.js';
export { planningTas } from './route-profile-atmosphere.js';

export type ClimbMode = 'cruise' | 'vy' | 'vx';
export type VerticalPerformance = { iasKt: number; rateFpm: number; fuelGph?: number };
export type AircraftPerformance = {
  id: string; name: string; cruiseTasKt: number; cruiseFuelGph?: number;
  climb: { cruise: VerticalPerformance; vy?: VerticalPerformance; vx?: VerticalPerformance };
  descent: VerticalPerformance;
};
export type CrossingAltitude = { point: string; relation: 'at' | 'above' | 'below'; altitudeFt: number };
export type ClimbOverride = { mode: ClimbMode } | { mode: 'custom'; performance: VerticalPerformance };
export type LegProfileOverride = { from: string; to: string; altitudeFt?: number; minimumAltitudeFt?: number; climb?: ClimbOverride };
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
  typeof value === 'number' && Number.isFinite(value) && value >= -1500 && value <= 18000;
const between = (value: unknown, low: number, high: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= low && value <= high;
const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 2048;
const optionalFuel = (value: unknown): boolean => value === undefined || between(value, 0, MAX_FUEL_FLOW_GPH);
export function isVerticalPerformance(value: unknown): value is VerticalPerformance {
  return isRecord(value) && between(value.iasKt, 20, 400) && between(value.rateFpm, 50, 6000) && optionalFuel(value.fuelGph);
}
export function isClimbOverride(value: unknown): value is ClimbOverride {
  return isRecord(value) && (value.mode === 'custom' ? isVerticalPerformance(value.performance)
    : value.mode === 'cruise' || value.mode === 'vy' || value.mode === 'vx');
}
export function isAircraftPerformance(value: unknown): value is AircraftPerformance {
  return isRecord(value) && text(value.id) && text(value.name) && value.name.trim().length > 0 && value.name.length <= 80 &&
    between(value.cruiseTasKt, 20, 500) && optionalFuel(value.cruiseFuelGph) && isVerticalPerformance(value.descent) && isRecord(value.climb) &&
    isVerticalPerformance(value.climb.cruise) && (value.climb.vy === undefined || isVerticalPerformance(value.climb.vy)) &&
    (value.climb.vx === undefined || isVerticalPerformance(value.climb.vx));
}
export function isRouteProfileIntent(value: unknown): value is RouteProfileIntent {
  if (!isRecord(value) || !profileAltitudeValid(value.cruiseAltitudeFt) ||
    value.climbMode !== undefined && (typeof value.climbMode !== 'string' || !['cruise', 'vy', 'vx'].includes(value.climbMode)) ||
    value.aircraft !== undefined && !isAircraftPerformance(value.aircraft) ||
    !Array.isArray(value.crossings) || value.crossings.length > 2000 ||
    !Array.isArray(value.legs) || value.legs.length > 2000) return false;
  return value.crossings.every(c => isRecord(c) && text(c.point) &&
      typeof c.relation === 'string' && ['at', 'above', 'below'].includes(c.relation) && profileAltitudeValid(c.altitudeFt)) &&
    new Set(value.crossings.map(c => c.point)).size === value.crossings.length &&
    value.legs.every(l => isRecord(l) && text(l.from) && text(l.to) &&
      (l.altitudeFt !== undefined || l.minimumAltitudeFt !== undefined || l.climb !== undefined) &&
      (l.altitudeFt === undefined || profileAltitudeValid(l.altitudeFt)) &&
      (l.minimumAltitudeFt === undefined || profileAltitudeValid(l.minimumAltitudeFt)) &&
      (l.climb === undefined || isClimbOverride(l.climb))) &&
    new Set(value.legs.map(l => JSON.stringify([l.from, l.to]))).size === value.legs.length;
}

/** Occurrence identity survives row insertion, but never follows a replaced point. */
export const profilePointKey = (point: RouteWaypoint) => JSON.stringify([point.source.entryId, routeIdentificationKey(point)]);

/** Preserve an old global choice on existing directed legs, never on future legs. */
export function migrateRouteProfileClimb(draft: RouteDraft, plan: RoutePlan): RouteDraft {
  if (!draft.profile?.climbMode) return draft;
  const { climbMode, ...profile } = draft.profile;
  if (climbMode === 'cruise') return { ...draft, profile };
  const key = (from: string, to: string) => JSON.stringify([from, to]);
  const legs = new Map(profile.legs.map(leg => [key(leg.from, leg.to), {
    ...leg, climb: leg.climb ?? { mode: climbMode },
  }]));
  for (const leg of plan.legs) {
    const from = profilePointKey(leg.from), to = profilePointKey(leg.to), id = key(from, to);
    if (!legs.has(id)) legs.set(id, { from, to, climb: { mode: climbMode } });
  }
  return { ...draft, profile: { ...profile, legs: [...legs.values()] } };
}
export type ProfilePosition = { distanceNm: number; altitudeFt: number };
/** Interpolate in the same integrated ISA-height coordinates used by the solver. */
export function interpolateProfileAltitude(fromFt: number, toFt: number, fraction: number): number {
  if (fraction <= 0 || fromFt === toFt) return fromFt;
  if (fraction >= 1) return toFt;
  return altitudeFromPerformance(performanceHeight(fromFt) + (performanceHeight(toFt) - performanceHeight(fromFt)) * fraction);
}
export function profileAltitudeAt(path: readonly ProfilePosition[], distance: number): number | null {
  if (!Number.isFinite(distance) || !path.length || distance < path[0]!.distanceNm || distance > path.at(-1)!.distanceNm) return null;
  let low = 0, high = path.length;
  while (low < high) { const mid = (low + high) >>> 1; if (path[mid]!.distanceNm < distance) low = mid + 1; else high = mid; }
  const end = path[low]!;
  if (end.distanceNm === distance) return end.altitudeFt;
  const start = path[low - 1]!;
  return interpolateProfileAltitude(start.altitudeFt, end.altitudeFt, (distance - start.distanceNm) / (end.distanceNm - start.distanceNm));
}
export type ProfileLeg = ProfileGeometryLeg & {
  targetFt: number; minimumAltitudeFt?: number; path: ProfilePosition[]; issue?: string;
  climb: ClimbOverride;
};
export type FlightProfile = {
  legs: ProfileLeg[]; points: { point: RouteWaypoint; distanceNm: number; altitudeFt?: number }[];
  issues: string[]; orphaned: number;
};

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

/** One planning solution shared by the table and graph. Procedure geometry is
 * reused from the map; this does not calculate published procedure VNAV. */
export function calculateFlightProfile(plan: RoutePlan, intent = plan.profile ?? DEFAULT_ROUTE_PROFILE, rates?: readonly (readonly ProfileRate[])[]): FlightProfile {
  const geometry = routeProfileGeometry(plan);
  const groundAirports = profileGroundAirports(plan);
  const runwayElevations = new Map<RouteWaypoint, number>();
  for (const path of plan.terminalPaths ?? []) {
    const elevation = path.airport.feature.properties.elevationFt;
    if (!groundAirports.has(path.airport)) continue;
    const runway = path.kind === 'approach' ? path.waypoints.find(point => point.approachLandingEnd) :
      path.kind === 'departure' ? path.waypoints[0] : undefined;
    // The editable airport marker is not part of the flown procedure. Use its
    // field elevation only at a runway endpoint, never at an arbitrary MAP fix.
    if (runway && /^RW\d{2}[LRC]?$/.test(runway.ident)) {
      groundAirports.add(runway);
      if (profileAltitudeValid(elevation)) runwayElevations.set(runway, elevation);
    }
  }
  const result: FlightProfile = { legs: [], points: geometry.points, issues: [], orphaned: 0 };
  const used = new Set<string>(), keys = new Set(geometry.points.map(p => profilePointKey(p.point)));
  const crossings = new Map(intent.crossings.map(c => [c.point, c]));
  const overrides = new Map(intent.legs.map(l => [JSON.stringify([l.from, l.to]), l]));
  for (const leg of geometry.legs) {
    const key = JSON.stringify([profilePointKey(leg.from), profilePointKey(leg.to)]);
    used.add(key);
    const override = overrides.get(key);
    result.legs.push({ ...leg, targetFt: override?.altitudeFt ?? intent.cruiseAltitudeFt,
      ...(override?.minimumAltitudeFt === undefined ? {} : { minimumAltitudeFt: override.minimumAltitudeFt }),
      climb: override?.climb ?? { mode: intent.climbMode ?? 'cruise' }, path: [] });
  }
  result.orphaned = intent.crossings.filter(c => !keys.has(c.point)).length + intent.legs.filter(l => !used.has(JSON.stringify([l.from, l.to]))).length;
  const aircraft = intent.aircraft;
  if (!aircraft) return result;
  // Solve in integrated ISA speed coordinates. Bounds remain authored MSL;
  // retain exact authored values when converting solved endpoints back to feet.
  const altitudes = new Map<number, number>();
  const height = (altitude: number) => {
    const value = performanceHeight(altitude); altitudes.set(value, altitude); return value;
  };
  const altitudeAt = (value: number) => altitudes.get(value) ?? altitudeFromPerformance(value);
  const minimum = height(-1500), maximum = height(18000);
  const down = aircraft.descent.rateFpm * 60 / aircraft.descent.iasKt;
  const gradient = (leg: ProfileLeg) => {
    if (leg.hold) return 0;
    // Sea-level TAS equals IAS: this is the gradient in integral height coordinates.
    const climb = profilePhasePerformance(leg, aircraft, 1, 0);
    return climb ? climb.rate * 60 / climb.tas : undefined;
  };
  const capabilities = new Map(result.legs.map((leg, index) => [leg, profileRates(leg.startNm, leg.endNm,
    gradient(leg) ?? 0, leg.hold ? 0 : down, leg.hold ? undefined : rates?.[index])]));
  const arrivalsAboveField = new Set<RouteWaypoint>();
  const arrivalElevation = (point: RouteWaypoint): number | undefined => {
    if (point === geometry.points[0]?.point || crossings.has(profilePointKey(point))) return;
    const elevation = runwayElevations.get(point) ?? (groundAirports.has(point) ? point.feature.properties.elevationFt : undefined);
    return profileAltitudeValid(elevation) ? elevation : undefined;
  };
  const pointBounds = (point: RouteWaypoint) => {
    const crossing = crossings.get(profilePointKey(point));
    if (crossing) return { low: crossing.relation === 'below' ? -1500 : crossing.altitudeFt,
      high: crossing.relation === 'above' ? 18000 : crossing.altitudeFt };
    const elevation = runwayElevations.get(point) ?? (groundAirports.has(point) ? point.feature.properties.elevationFt : undefined);
    if (profileAltitudeValid(elevation)) return { low: elevation, high: arrivalsAboveField.has(point) ? 18000 : elevation };
    return { low: -1500, high: 18000 };
  };
  let run: ProfileLeg[] = [];
  const solveSection = (section: ProfileLeg[]): ProfileLeg[][] => {
    if (!section.length) return [];
    const points = [section[0]!.from, ...section.map(leg => leg.to)];
    const original = points.map((point, i) => {
      const bound = pointBounds(point);
      bound.low = Math.max(bound.low, section[i - 1]?.minimumAltitudeFt ?? -1500, section[i]?.minimumAltitudeFt ?? -1500);
      bound.low = height(bound.low); bound.high = height(bound.high);
      return bound;
    });
    const bounds = original.map(bound => ({ ...bound }));
    if (bounds[0]!.low === minimum && bounds[0]!.high === maximum) {
      if (points[0] === geometry.points[0]?.point && !groundAirports.has(points[0]!)) {
        // An enroute start is already airborne. Gaps and unknown departure
        // elevations still need an explicit start instead of a guessed climb.
        bounds[0] = { low: height(section[0]!.targetFt), high: height(section[0]!.targetFt) };
        original[0] = { ...bounds[0] };
      } else {
        section.forEach(leg => { leg.issue = `Set a crossing altitude at ${points[0]!.ident} to start this section`; });
        return [];
      }
    }
    for (let i = 1; i < bounds.length; i++) {
      const leg = section[i - 1]!, { up, down: descent } = capabilities.get(leg)!.total;
      const b = bounds[i]!, p = bounds[i - 1]!;
      b.low = Math.max(b.low, p.low - descent); b.high = Math.min(b.high, p.high + up);
      const elevation = arrivalElevation(points[i]!);
      if (b.low > b.high + 1e-7 && elevation !== undefined && b.low > height(elevation) + 1e-7) {
        // Field elevation is the automatic landing goal, not permission to
        // exceed the selected descent rate. Show the reachable arrival instead.
        arrivalsAboveField.add(points[i]!);
        original[i]!.high = maximum;
        b.high = Math.min(maximum, p.high + up);
      }
      if (b.low > b.high + 1e-7) {
        // Find the nearest earlier incompatible bound. Only that interval is
        // unsolved; independently feasible portions retain automatic planning.
        let start = i - 1, required = { ...original[i]! };
        for (; start >= 0; start--) {
          const { up, down } = capabilities.get(section[start]!)!.total;
          required.low -= up;
          required.high += down;
          required.low = Math.max(required.low, original[start]!.low);
          required.high = Math.min(required.high, original[start]!.high);
          if (required.low > required.high + 1e-7) break;
        }
        start = Math.max(0, start);
        const issue = `${points[start]!.ident} → ${points[i]!.ident}: altitude constraints exceed the selected climb or descent performance`;
        section.slice(start, i).forEach(affected => { affected.issue = issue; });
        return [section.slice(0, start), section.slice(i)];
      }
    }
    for (let i = bounds.length - 2; i >= 0; i--) {
      const leg = section[i]!, { up, down: descent } = capabilities.get(leg)!.total;
      const b = bounds[i]!, n = bounds[i + 1]!;
      b.low = Math.max(b.low, n.low - up); b.high = Math.min(b.high, n.high + descent);
    }
    let altitude = clamp(height(section[0]!.targetFt), bounds[0]!.low, bounds[0]!.high);
    for (const [i, leg] of section.entries()) {
      const capability = capabilities.get(leg)!, { up, down: descent } = capability.total;
      const b = bounds[i + 1]!;
      if (leg.hold) leg.targetFt = altitudeAt(altitude);
      const target = height(Math.max(leg.targetFt, leg.minimumAltitudeFt ?? -1500));
      const endTarget = arrivalsAboveField.has(leg.to) ? height(arrivalElevation(leg.to)!) : target;
      const end = clamp(endTarget, Math.max(b.low, altitude - descent), Math.min(b.high, altitude + up));
      const path = profileRatePath(altitude, end, target, capability);
      path[0]!.height = altitude; path.at(-1)!.height = end;
      leg.path = [];
      for (const [j, point] of path.entries()) {
        const before = path[j - 1], endFt = altitudeAt(point.height);
        if (before) {
          const startFt = altitudeAt(before.height), step = endFt >= startFt ? 100 : -100;
          // A <=100 ft height interval bounds the graph's straight-line error
          // while actual performance/ETA uses the curved ISA height relation.
          for (let ft = (step > 0 ? Math.floor(startFt / 100) + 1 : Math.ceil(startFt / 100) - 1) * 100;
            step > 0 ? ft < endFt : ft > endFt; ft += step) {
            leg.path.push({ distanceNm: before.distanceNm + (point.distanceNm - before.distanceNm) *
              (performanceHeight(ft) - before.height) / (point.height - before.height), altitudeFt: ft });
          }
        }
        leg.path.push({ distanceNm: point.distanceNm, altitudeFt: endFt });
      }
      const explicitTarget = overrides.get(JSON.stringify([profilePointKey(leg.from), profilePointKey(leg.to)]))?.altitudeFt;
      if (explicitTarget !== undefined && Math.max(...leg.path.map(p => p.altitudeFt)) < explicitTarget - 1) leg.issue = 'Cruise target not reached';
      const elevation = arrivalElevation(leg.to);
      const endFt = altitudeAt(end);
      if (!leg.hold && arrivalsAboveField.has(leg.to) && elevation !== undefined && endFt > elevation + 1) {
        const feet = (value: number) => (Math.round(value / 10) * 10).toLocaleString('en-US');
        leg.issue = `${leg.to.ident}: arrive at ${feet(endFt)} ft MSL, ${feet(endFt - elevation)} ft above field elevation · selected descent ${aircraft.descent.rateFpm} ft/min`;
      }
      altitude = end;
    }
    // Automatic fixes divide one continuous climb/cruise/descent solution. They
    // do not each impose another requirement to reach the default cruise target.
    if (section.every(leg => leg.path.every(p => p.altitudeFt < intent.cruiseAltitudeFt - 1))) {
      const unachieved = section.find(leg => !leg.issue && !leg.hold &&
        !(leg.from.approachPhase === 'approach' && leg.to.approachPhase === 'approach') &&
        overrides.get(JSON.stringify([profilePointKey(leg.from), profilePointKey(leg.to)]))?.altitudeFt === undefined);
      if (unachieved) unachieved.issue = 'Cruise target not reached';
    }
    return [];
  };
  const solve = () => {
    const pending = [run]; run = [];
    while (pending.length) pending.push(...solveSection(pending.pop()!));
  };
  for (const leg of result.legs) {
    if (!leg.issue && leg.minimumAltitudeFt !== undefined) {
      for (const point of [leg.from, leg.to]) {
        const elevation = arrivalElevation(point);
        if (elevation !== undefined && leg.minimumAltitudeFt > elevation) arrivalsAboveField.add(point);
      }
      const conflict = [leg.from, leg.to].find(point => pointBounds(point).high < leg.minimumAltitudeFt!);
      if (conflict) leg.issue = `${leg.from.ident} → ${leg.to.ident}: leg minimum ${leg.minimumAltitudeFt.toLocaleString('en-US')} ft conflicts with the crossing altitude at ${conflict.ident}`;
    }
    if (!leg.issue && gradient(leg) === undefined) leg.issue = `${leg.from.ident} → ${leg.to.ident}: selected climb performance is unavailable`;
    if (leg.issue || run.length && run.at(-1)!.to !== leg.from) solve();
    if (!leg.issue) run.push(leg);
  }
  solve();
  const heights = new Map<RouteWaypoint, Map<number, number>>();
  const setHeight = (point: RouteWaypoint, position: ProfilePosition) => {
    if (!heights.has(point)) heights.set(point, new Map());
    heights.get(point)!.set(position.distanceNm, position.altitudeFt);
  };
  for (const leg of result.legs) if (leg.path.length) {
    setHeight(leg.from, leg.path[0]!); setHeight(leg.to, leg.path.at(-1)!);
  }
  result.points = result.points.map(p => {
    const bound = pointBounds(p.point);
    const altitudeFt = heights.get(p.point)?.get(p.distanceNm) ?? (bound.low === bound.high ? bound.low : undefined);
    return { ...p, ...(altitudeFt === undefined ? {} : { altitudeFt }) };
  });
  result.issues = [...new Set(result.legs.flatMap(leg => leg.issue ? [leg.issue] : []))];
  return result;
}
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
