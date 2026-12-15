import type { PointGeometry } from '@zlayer/contracts';
import { distanceNm, geographicMidpoint } from './geographic.js';
import { calculateFlightProfile, DEFAULT_ROUTE_PROFILE, planningTas, profileAltitudeAt, type FlightProfile, type ProfileLeg, type RouteProfileIntent } from './route-profile.js';
import type { ProfileRate } from './route-profile-rates.js';
import type { RoutePlan } from './route-model.js';
import { trueTrack, windTriangle, type FlightWindPoint, type WindVector } from './route-wind.js';
import { profilePhasePerformance, type ProfileConsumption } from './route-profile-performance.js';

type Station = { leg: number; start: number; end: number; track: number; coordinate: PointGeometry['coordinates'] };
export type FlightLegPerformance = ProfileConsumption & {
  groundspeedKt: number | null; headingTrue: number | null; tailwindKt: number | null;
  /** Fraction of integrated time with forecast coverage; unknown wind uses stated still-air fallback. */
  windCoverage: number; blocked: boolean;
};
export type RouteFlight = { profile: FlightProfile; legs: FlightLegPerformance[] };
const calm: WindVector = { eastKt: 0, northKt: 0 };

/** Fixed stations permit compact forecast-column reuse across altitude/ETA iterations. */
function flightStations(profile: FlightProfile): Station[] {
  const stations: Station[] = [];
  profile.legs.forEach((leg, index) => {
    let distance = leg.startNm;
    const append = (from: PointGeometry['coordinates'], to: PointGeometry['coordinates']) => {
      const length = distanceNm(from, to);
      if (length <= 1e-9) return;
      if (length > 1) { const mid = geographicMidpoint(from, to); append(from, mid); append(mid, to); return; }
      if (stations.length >= 8192) throw new Error('Route exceeds wind planning sample limit');
      stations.push({ leg: index, start: distance, end: distance + length,
        track: trueTrack(from, to), coordinate: geographicMidpoint(from, to) });
      distance += length;
    };
    leg.coordinates.slice(1).forEach((to, i) => append(leg.coordinates[i]!, to));
    const last = stations.at(-1);
    if (last?.leg === index) last.end = leg.endNm;
  });
  return stations;
}

function pathIndex(leg: ProfileLeg, distance: number): number {
  let low = 0, high = leg.path.length;
  while (low < high) { const mid = Math.floor((low + high) / 2); if (leg.path[mid]!.distanceNm < distance) low = mid + 1; else high = mid; }
  return low;
}
function altitudeAt(leg: ProfileLeg, distance: number): number {
  return profileAltitudeAt(leg.path, distance) ?? NaN;
}
/** Sampling seed only: a still-air conflict may be reachable with forecast wind.
 * Bridge known heights without inventing unknown endpoints or publishing this path. */
function samplingProfile(profile: FlightProfile): FlightProfile {
  const anchors = profile.points.filter(p => p.altitudeFt !== undefined).map(p => ({ distanceNm: p.distanceNm, altitudeFt: p.altitudeFt! }));
  let index = 0;
  return { ...profile, legs: profile.legs.map(leg => {
    if (leg.path.length) return leg;
    while (index + 1 < anchors.length && anchors[index + 1]!.distanceNm <= leg.startNm) index++;
    const low = anchors[index], high = anchors[index + 1];
    if (!low || !high || low.distanceNm > leg.startNm || high.distanceNm < leg.endNm) return leg;
    const bridge = { ...leg, path: [low, high] };
    return { ...leg, path: [leg.startNm, leg.endNm].map(distanceNm => ({ distanceNm, altitudeFt: altitudeAt(bridge, distanceNm) })) };
  }) };
}

function integrate(profile: FlightProfile, intent: RouteProfileIntent, stations: readonly Station[], winds: readonly (WindVector | null)[], departure: number) {
  // Estimated connections and one displayed hold circuit advance the planning ETA too.
  let elapsed = 0;
  const windPoints: FlightWindPoint[] = [];
  const totals = profile.legs.map(() => ({ minutes: 0, gallons: 0 as number | null, covered: 0, tail: 0, x: 0, y: 0, blocked: false }));
  for (const [i, station] of stations.entries()) {
    const leg = profile.legs[station.leg]!, total = totals[station.leg]!, midpoint = (station.start + station.end) / 2;
    const point: FlightWindPoint = { coordinate: station.coordinate, altitudeFt: altitudeAt(leg, midpoint), time: NaN };
    windPoints.push(point);
    if (!leg.path.length) { elapsed = NaN; continue; }
    const breaks = [station.start, ...leg.path.slice(pathIndex(leg, station.start), pathIndex(leg, station.end))
      .filter(p => p.distanceNm > station.start).map(p => p.distanceNm), station.end];
    const wind = winds[i];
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
      total.x += Math.sin(triangle.heading * Math.PI / 180) * minutes;
      total.y += Math.cos(triangle.heading * Math.PI / 180) * minutes;
      if (wind) { total.covered += minutes; total.tail += triangle.tailwindKt * minutes; }
    }
  }
  const legs: FlightLegPerformance[] = totals.map((total, i) => {
    const leg = profile.legs[i]!, valid = !total.blocked && !!leg.path.length && Number.isFinite(total.minutes);
    return { minutes: valid ? total.minutes : null, gallons: valid ? total.gallons : null,
      groundspeedKt: valid && total.minutes > 0 ? (leg.endNm - leg.startNm) * 60 / total.minutes : null,
      headingTrue: valid && total.minutes > 0 ? (Math.atan2(total.x, total.y) * 180 / Math.PI + 360) % 360 : null,
      tailwindKt: total.covered > 0 ? total.tail / total.covered : null,
      windCoverage: total.minutes > 0 ? total.covered / total.minutes : 0, blocked: total.blocked };
  });
  return { profile, legs, windPoints };
}

/** Iterate the same altitude constraints with wind-dependent climb/descent reach.
 * Midpoint quadrature uses <=1 NM cells; phase boundaries are integrated exactly.
 * Forecast interpolation follows both altitude and ETA, with a bounded convergence check. */
export async function calculateWindFlight(plan: RoutePlan, departureTime: number,
  sample: (points: readonly FlightWindPoint[], signal: AbortSignal) => Promise<readonly (WindVector | null)[]>, signal: AbortSignal,
  initial: FlightProfile = calculateFlightProfile(plan)): Promise<RouteFlight> {
  const intent = plan.profile ?? DEFAULT_ROUTE_PROFILE;
  if (!intent.aircraft) return { profile: initial, legs: [] };
  const stations = flightStations(initial);
  let previous = integrate(samplingProfile(initial), intent, stations, [], departureTime);
  for (let iteration = 0; iteration < 12; iteration++) {
    signal.throwIfAborted();
    const usable = previous.windPoints.flatMap((point, index) => Number.isFinite(point.altitudeFt) && Number.isFinite(point.time) ? [{ point, index }] : []);
    const samples = usable.length ? await sample(usable.map(item => item.point), signal) : [];
    signal.throwIfAborted();
    if (samples.length !== usable.length) throw new Error('Incomplete route wind response');
    const winds: (WindVector | null)[] = stations.map(() => null);
    usable.forEach(({ index }, i) => { winds[index] = samples[i] ?? null; });
    const rates: ProfileRate[][] = initial.legs.map(() => []);
    stations.forEach((station, i) => {
      const leg = initial.legs[station.leg]!, altitude = previous.windPoints[i]!.altitudeFt;
      const localAltitude = Number.isFinite(altitude) ? altitude : intent.cruiseAltitudeFt;
      const climb = profilePhasePerformance(leg, intent.aircraft!, 1, localAltitude), descent = profilePhasePerformance(leg, intent.aircraft!, -1, localAltitude)!;
      const up = climb && windTriangle(station.track, climb.tas, winds[i] ?? calm), down = windTriangle(station.track, descent.tas, winds[i] ?? calm);
      const ratio = planningTas(1, localAltitude);
      rates[station.leg]!.push({ distanceNm: station.start, climbPerNm: up ? climb!.rate * 60 * ratio / up.groundspeedKt : 0,
        descentPerNm: down ? descent.rate * 60 * ratio / down.groundspeedKt : 0 });
    });
    const next = integrate(calculateFlightProfile(plan, intent, rates), intent, stations, winds, departureTime);
    // Wind can make a previously reachable hard crossing impossible. Preserve
    // that diagnosis; an absent path is not a reason to substitute calm wind
    // on the next iteration and resurrect the infeasible still-air solution.
    if (next.profile.legs.some((leg, i) => !leg.path.length && previous.profile.legs[i]!.path.length)) {
      return { profile: next.profile, legs: next.legs };
    }
    if (next.legs.some(leg => leg.blocked)) return { profile: next.profile, legs: next.legs };
    const converged = next.windPoints.every((point, i) => {
      const before = previous.windPoints[i]!;
      const close = (a: number, b: number, tolerance: number) => Number.isFinite(a) && Number.isFinite(b) ? Math.abs(a - b) < tolerance : Number.isNaN(a) && Number.isNaN(b);
      return close(point.altitudeFt, before.altitudeFt, 3) && close(point.time, before.time, 600);
    });
    if (converged) return { profile: next.profile, legs: next.legs };
    previous = next;
  }
  throw new Error('Wind/altitude solution did not converge');
}
