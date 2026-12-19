import type { PointGeometry } from '@zlayer/contracts';
import { distanceNm, geographicMidpoint } from './geographic.js';
import { createProfileSolver, DEFAULT_ROUTE_PROFILE, planningTas, profileAltitudeAt, profilePathIndex,
  type FlightProfile, type ProfileLeg, type RouteProfileIntent } from './route-profile.js';
import type { ProfileRate } from './route-profile-rates.js';
import type { RoutePlan } from './route-model.js';
import { trueTrack, windTriangle, type FlightWindPoint, type WindVector } from './route-wind.js';
import { profileLegConsumption, profilePhasePerformance, type ProfileConsumption } from './route-profile-performance.js';

type Coordinate = PointGeometry['coordinates'];
type Station = { leg: number; start: number; end: number; track: number; coordinate: Coordinate; spanCenter: Coordinate };
type HeadingSample = { coordinate: Coordinate; eastMinutes: number; northMinutes: number };
export type FlightLegPerformance = ProfileConsumption & {
  groundspeedKt: number | null; headingTrue: number | null; tailwindKt: number | null;
  /** Time-weighted true heading vectors grouped by geometry span for local magnetic conversion. */
  headingSamples?: readonly HeadingSample[];
  /** Fraction of integrated time with forecast coverage; unknown wind uses stated still-air fallback. */
  windCoverage: number; blocked: boolean;
};
export type RouteFlight = { profile: FlightProfile; legs: FlightLegPerformance[] };
const calm: WindVector = { eastKt: 0, northKt: 0 };

/** Fixed stations permit compact forecast-column reuse across altitude/ETA iterations. */
function flightStations(profile: FlightProfile): Station[] | undefined {
  const stations: Station[] = [];
  for (const [index, leg] of profile.legs.entries()) {
    let distance = leg.startNm;
    const append = (from: Coordinate, to: Coordinate, spanCenter?: Coordinate): boolean => {
      const length = distanceNm(from, to);
      if (length <= 1e-9) return true;
      if (stations.length >= 8192) return false;
      const mid = geographicMidpoint(from, to);
      spanCenter ??= mid;
      if (length > 1) return append(from, mid, spanCenter) && append(mid, to, spanCenter);
      stations.push({ leg: index, start: distance, end: distance + length,
        track: trueTrack(from, to), coordinate: mid, spanCenter });
      distance += length;
      return true;
    };
    for (let i = 1; i < leg.coordinates.length; i++) {
      if (!append(leg.coordinates[i - 1]!, leg.coordinates[i]!)) return undefined;
    }
    const last = stations.at(-1);
    if (last?.leg === index) last.end = leg.endNm;
  }
  return stations;
}

function altitudeAt(leg: ProfileLeg, distance: number): number {
  return profileAltitudeAt(leg.path, distance) ?? NaN;
}
/** Retry only performance gaps. The solver supplies the limiting pair, so a
 * descent into a window uses its upper edge and a climb uses its lower edge. */
function samplingProfile(profile: FlightProfile): FlightProfile {
  return { ...profile, legs: profile.legs.map(leg => {
    if (!leg.performanceGap) return leg;
    const { start, end } = leg.performanceGap;
    if (end.distanceNm <= start.distanceNm) return leg;
    const path = [leg.startNm, leg.endNm].map(distanceNm =>
      ({ distanceNm, altitudeFt: profileAltitudeAt([start, end], distanceNm)! }));
    return { ...leg, path };
  }) };
}

function integrate(profile: FlightProfile, intent: RouteProfileIntent, stations: readonly Station[], winds: readonly (WindVector | null)[], departure: number) {
  // Estimated connections and one displayed hold circuit advance the planning ETA too.
  let elapsed = 0;
  // A zero-length procedure boundary can have no stations and still break ETA.
  const gap = profile.legs.findIndex(leg => !leg.path.length);
  const windPoints: FlightWindPoint[] = [];
  const totals = profile.legs.map(leg => ({ minutes: 0, gallons: 0 as number | null, covered: 0, tail: 0,
    headings: [] as HeadingSample[], blocked: !!leg.windBlocked }));
  for (const [i, station] of stations.entries()) {
    const leg = profile.legs[station.leg]!, total = totals[station.leg]!, midpoint = (station.start + station.end) / 2;
    const point: FlightWindPoint = { coordinate: station.coordinate, altitudeFt: altitudeAt(leg, midpoint), time: NaN };
    windPoints.push(point);
    if (gap >= 0 && station.leg >= gap) elapsed = NaN;
    if (!leg.path.length) continue;
    const breaks = [station.start];
    for (let j = profilePathIndex(leg.path, station.start); j < leg.path.length; j++) {
      const nm = leg.path[j]!.distanceNm;
      if (nm >= station.end) break;
      if (nm > station.start) breaks.push(nm);
    }
    breaks.push(station.end);
    const wind = Number.isFinite(elapsed) ? winds[i] : null;
    for (let j = 1; j < breaks.length; j++) {
      const start = breaks[j - 1]!, end = breaks[j]!;
      const startFt = altitudeAt(leg, start), endFt = altitudeAt(leg, end), change = endFt - startFt;
      const phase = profilePhasePerformance(leg, intent.aircraft!, change, (startFt + endFt) / 2);
      if (!phase) { elapsed = NaN; total.minutes = NaN; continue; }
      const triangle = windTriangle(station.track, phase.tas, wind ?? calm);
      if (!triangle) { total.blocked = true; elapsed = NaN; continue; }
      const minutes = phase.rate ? Math.abs(change) / phase.rate : (end - start) * 60 / triangle.groundspeedKt;
      if (midpoint >= start && midpoint <= end) {
        const partial = phase.rate ? Math.abs(altitudeAt(leg, midpoint) - startFt) / phase.rate : (midpoint - start) * 60 / triangle.groundspeedKt;
        point.time = departure + (elapsed + partial) * 60_000;
      }
      elapsed += minutes; total.minutes += minutes;
      total.gallons = total.gallons === null || phase.fuel === undefined ? null : total.gallons + minutes * phase.fuel / 60;
      let heading = total.headings.at(-1);
      if (heading?.coordinate !== station.spanCenter) {
        heading = { coordinate: station.spanCenter, eastMinutes: 0, northMinutes: 0 };
        total.headings.push(heading);
      }
      heading.eastMinutes += Math.sin(triangle.heading * Math.PI / 180) * minutes;
      heading.northMinutes += Math.cos(triangle.heading * Math.PI / 180) * minutes;
      if (wind) { total.covered += minutes; total.tail += triangle.tailwindKt * minutes; }
    }
  }
  const legs: FlightLegPerformance[] = totals.map((total, i) => {
    const leg = profile.legs[i]!, valid = !total.blocked && !!leg.path.length && Number.isFinite(total.minutes);
    let east = 0, north = 0;
    for (const heading of total.headings) { east += heading.eastMinutes; north += heading.northMinutes; }
    return { minutes: valid ? total.minutes : null, gallons: valid ? total.gallons : null,
      groundspeedKt: valid && total.minutes > 0 ? (leg.endNm - leg.startNm) * 60 / total.minutes : null,
      headingTrue: valid && total.minutes > 0 ? (Math.atan2(east, north) * 180 / Math.PI + 360) % 360 : null,
      ...(valid && total.minutes > 0 ? { headingSamples: total.headings } : {}),
      tailwindKt: valid && total.covered > 0 ? total.tail / total.covered : null,
      windCoverage: valid && total.minutes > 0 ? total.covered / total.minutes : 0, blocked: total.blocked };
  });
  return { profile, legs, windPoints };
}

/** Great-circle tracks change along the leg even in calm air. Use the same
 * time-weighted heading with or without a provider. Very long routes retain
 * the analytical time/fuel fallback outside the station budget. */
export function stillAirLegs(profile: FlightProfile, intent: RouteProfileIntent): FlightLegPerformance[] {
  if (!intent.aircraft) return [];
  const stations = flightStations(profile);
  if (stations) return integrate(profile, intent, stations, [], 0).legs;
  return profile.legs.map(leg => {
    const consumption = profileLegConsumption(leg, intent);
    return { ...consumption, headingTrue: null, tailwindKt: null, windCoverage: 0, blocked: false,
      groundspeedKt: consumption.minutes ? (leg.endNm - leg.startNm) * 60 / consumption.minutes : null };
  });
}

function windRates(profile: FlightProfile, intent: RouteProfileIntent, stations: readonly Station[],
  points: readonly FlightWindPoint[], winds: readonly (WindVector | null)[]) {
  const rates: ProfileRate[][] = profile.legs.map(() => []);
  stations.forEach((station, i) => {
    const leg = profile.legs[station.leg]!, altitude = points[i]!.altitudeFt;
    const localAltitude = Number.isFinite(altitude) ? altitude : intent.cruiseAltitudeFt;
    const climb = profilePhasePerformance(leg, intent.aircraft!, 1, localAltitude), descent = profilePhasePerformance(leg, intent.aircraft!, -1, localAltitude)!;
    const up = climb && windTriangle(station.track, climb.tas, winds[i] ?? calm), down = windTriangle(station.track, descent.tas, winds[i] ?? calm);
    const ratio = planningTas(1, localAltitude);
    rates[station.leg]!.push({ distanceNm: station.start, climbPerNm: up ? climb!.rate * 60 * ratio / up.groundspeedKt : 0,
      descentPerNm: down ? descent.rate * 60 * ratio / down.groundspeedKt : 0 });
  });
  return rates;
}

function windPass(initial: FlightProfile, intent: RouteProfileIntent, stations: readonly Station[], winds: readonly (WindVector | null)[],
  departureTime: number, solve: ReturnType<typeof createProfileSolver>, previous: ReturnType<typeof integrate>) {
  const rates = windRates(initial, intent, stations, previous.windPoints, winds);
  let next = integrate(solve(rates), intent, stations, winds, departureTime);
  const failed = next.legs.findIndex(leg => leg.minutes === null);
  if (failed < 0) return { next, after: initial.legs.length };

  // Keep the wind that caused the conflict, including every leg in a
  // failed climb/descent. Later legs have no ETA and use still air.
  const gap = next.profile.legs[failed]!.performanceGap;
  let after = failed + 1;
  while (gap && next.profile.legs[after]?.performanceGap === gap) after++;
  const until = stations.findIndex(station => station.leg >= after);
  if (until >= 0 && winds.slice(until).some(Boolean))
    next = integrate(solve(rates.slice(0, after)), intent, stations, winds.slice(0, until), departureTime);

  // Keep integrated ETAs even inside a blocked leg. Shift only the unsolved
  // tail by the last known correction, without giving later legs an ETA.
  let shift = 0;
  for (let i = 0; i < failed; i++)
    shift += ((next.legs[i]!.minutes ?? 0) - (previous.legs[i]!.minutes ?? 0)) * 60_000;
  for (const [i, station] of stations.entries()) {
    if (station.leg >= after) break;
    if (station.leg < failed) continue;
    const point = next.windPoints[i]!, seed = previous.windPoints[i]!;
    if (Number.isFinite(point.time)) shift = point.time - seed.time;
    else next.windPoints[i] = { ...seed, time: seed.time + shift };
  }
  return { next, after };
}

/** Iterate the same altitude constraints with wind-dependent climb/descent reach.
 * Midpoint quadrature uses <=1 NM cells; phase boundaries are integrated exactly.
 * Forecast interpolation follows both altitude and ETA, with a bounded convergence check. */
export async function calculateWindFlight(plan: RoutePlan, departureTime: number,
  sample: (points: readonly FlightWindPoint[], signal: AbortSignal) => Promise<readonly (WindVector | null)[]>, signal: AbortSignal,
  baseline?: FlightProfile): Promise<RouteFlight> {
  const intent = plan.profile ?? DEFAULT_ROUTE_PROFILE;
  const solve = createProfileSolver(plan, intent, baseline);
  const initial = baseline ?? solve();
  if (!intent.aircraft) return { profile: initial, legs: [] };
  const stations = flightStations(initial);
  if (!stations) throw new Error('Route exceeds wind planning sample limit');
  let previous = integrate(samplingProfile(initial), intent, stations, [], departureTime);
  for (let iteration = 0; iteration < 12; iteration++) {
    signal.throwIfAborted();
    const usable = previous.windPoints.flatMap((point, index) => Number.isFinite(point.altitudeFt) && Number.isFinite(point.time) ? [{ point, index }] : []);
    const samples = usable.length ? await sample(usable.map(item => item.point), signal) : [];
    signal.throwIfAborted();
    if (samples.length !== usable.length) throw new Error('Incomplete route wind response');
    const winds: (WindVector | null)[] = stations.map(() => null);
    usable.forEach(({ index }, i) => { winds[index] = samples[i] ?? null; });
    const { next, after } = windPass(initial, intent, stations, winds, departureTime, solve, previous);
    const converged = next.windPoints.every((point, i) => {
      if (stations[i]!.leg >= after) return true;
      const before = previous.windPoints[i]!;
      const close = (a: number, b: number, tolerance: number) => Number.isFinite(a) && Number.isFinite(b) ? Math.abs(a - b) < tolerance : Number.isNaN(a) && Number.isNaN(b);
      return close(point.altitudeFt, before.altitudeFt, 3) && close(point.time, before.time, 600);
    });
    if (converged) return { profile: next.profile, legs: next.legs };
    previous = next;
  }
  throw new Error('Wind/altitude solution did not converge');
}
