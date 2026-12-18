import type { RouteWaypoint } from './route-model.js';
import type { CrossingAltitude, ProfileLeg } from './route-profile.js';

export const PROFILE_MIN_FT = -1500, PROFILE_MAX_FT = 18000;
export type Bounds = { low: number; high: number };
export type PointConstraint = Bounds & {
  ground: boolean; fieldFt: number | undefined; crossing: CrossingAltitude | undefined; exact: boolean;
};

export const clamp = (value: number, { low, high }: Bounds) => Math.max(low, Math.min(high, value));
export const legBounds = (leg?: ProfileLeg): Bounds => ({
  low: leg?.minimumAltitudeFt ?? PROFILE_MIN_FT, high: leg?.maximumAltitudeFt ?? PROFILE_MAX_FT,
});

/** A fix belongs to both legs. Only include legs in the section being solved. */
export function boundsAt(point: Bounds, incoming?: ProfileLeg, outgoing?: ProfileLeg): Bounds {
  const before = legBounds(incoming), after = legBounds(outgoing);
  return { low: Math.max(point.low, before.low, after.low), high: Math.min(point.high, before.high, after.high) };
}

const feet = (ft: number) => Math.round(ft).toLocaleString('en-US');

function endpointIssue(leg: ProfileLeg, constraints: ReadonlyMap<RouteWaypoint, PointConstraint>) {
  const name = `${leg.from.ident} → ${leg.to.ident}`, limits = legBounds(leg);
  for (const point of [leg.from, leg.to]) {
    const { low, high, fieldFt } = constraints.get(point)!;
    if (low > high) return `${point.ident}: crossing below field elevation (${feet(low)} ft MSL)`;
    // An outbound minimum alone cannot turn a ground stop into an overflight.
    const departure = point === leg.from && low === fieldFt;
    if (limits.low > (departure ? low : high))
      return `${name}: leg minimum ${feet(limits.low)} ft conflicts with the crossing altitude at ${point.ident}`;
    if (limits.high < low)
      return `${name}: leg maximum ${feet(limits.high)} ft conflicts with the crossing altitude at ${point.ident}`;
  }
  return undefined;
}

/** Static conflicts are visible without aircraft data. A shared-fix conflict
 * doesn't invalidate the check at the other end of either leg. */
export function constrainLegs(legs: ProfileLeg[], constraints: ReadonlyMap<RouteWaypoint, PointConstraint>) {
  let previous = -1;
  for (const [i, leg] of legs.entries()) {
    const issue = endpointIssue(leg, constraints);
    if (issue) {
      leg.issue = issue;
      previous = -1;
      continue;
    }
    // One level circuit leaves and returns to the same crossing altitude.
    if (leg.hold) continue;
    const incoming = legs[previous];
    if (incoming?.to === leg.from) {
      const { low, high } = boundsAt(constraints.get(leg.from)!, incoming, leg);
      if (low > high) {
        const conflict = `${leg.from.ident}: incoming and outgoing leg limits do not overlap`;
        for (const affected of legs.slice(previous, i + 1)) affected.issue ??= conflict;
      }
    }
    previous = i;
  }
}
