import type { PointGeometry } from '@zlayer/contracts';

export type WindVector = { eastKt: number; northKt: number };
export type FlightWindPoint = { coordinate: PointGeometry['coordinates']; altitudeFt: number; time: number };
export type WindTriangle = { heading: number; groundspeedKt: number; tailwindKt: number };

export type TrackWind = { tailwindKt: number; crosswind: number };

/** Project the earth-relative vector once for all speeds at the station. */
export function trackWind(track: number, wind: WindVector): TrackWind {
  const radians = track * Math.PI / 180, east = Math.sin(radians), north = Math.cos(radians);
  return { tailwindKt: wind.eastKt * east + wind.northKt * north, crosswind: wind.eastKt * north - wind.northKt * east };
}

/** The climb and descent solver needs forward progress only. */
export function windVelocity(tasKt: number, { tailwindKt, crosswind }: TrackWind) {
  if (!Number.isFinite(tasKt) || tasKt <= 0 || !Number.isFinite(tailwindKt) || !Number.isFinite(crosswind)) return null;
  const alongSquared = tasKt * tasKt - crosswind * crosswind;
  const roundoff = 16 * Number.EPSILON * tasKt * tasKt;
  if (alongSquared < -roundoff) return null;
  // At the tangent, a 90° crab can still make forward progress in a tailwind.
  // Clamp only floating-point roundoff, not an excessive crosswind.
  const along = Math.sqrt(alongSquared <= roundoff ? 0 : alongSquared);
  const groundspeedKt = along + tailwindKt;
  if (groundspeedKt <= 1e-8) return null;
  return { along, groundspeedKt };
}

export function windTriangle(track: number, tasKt: number, wind: WindVector): WindTriangle | null {
  const components = trackWind(track, wind);
  const velocity = windVelocity(tasKt, components);
  if (!velocity) return null;
  const { along, groundspeedKt } = velocity, { crosswind, tailwindKt } = components;
  const heading = track + Math.atan2(-crosswind, along) * 180 / Math.PI;
  return { heading: (heading % 360 + 360) % 360, groundspeedKt, tailwindKt };
}

export function trueTrack(from: PointGeometry['coordinates'], to: PointGeometry['coordinates']): number {
  const rad = Math.PI / 180, delta = (to[0] - from[0]) * rad, a = from[1] * rad, b = to[1] * rad;
  const east = Math.sin(delta) * Math.cos(b);
  const north = Math.cos(a) * Math.sin(b) - Math.sin(a) * Math.cos(b) * Math.cos(delta);
  // Coincident and antipodal points have no unique initial track.
  return Math.hypot(east, north) < 1e-13 ? NaN : (Math.atan2(east, north) / rad + 360) % 360;
}
