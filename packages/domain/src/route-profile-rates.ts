import { altitudeFromPerformance, performanceHeight } from './route-profile-atmosphere.js';
import { PROFILE_MIN_FT } from './route-profile-bounds.js';

/** Each direction uses its own height coordinate. KIAS integrates the ISA
 * TAS/IAS ratio over height. KTAS has a constant gradient in ordinary feet. */
export type ProfileRate = { distanceNm: number; climbPerNm: number; descentPerNm: number };
type ProfileRates = ReturnType<typeof profileRates>;
type Phase = { rate: number; tas: number; constantTas: boolean };
const identity = (ft: number) => ft;
const floor = performanceHeight(PROFILE_MIN_FT);
const indicated = {
  linear: false,
  height: performanceHeight,
  // A long leg's unconstrained lower envelope can extend far below the ISA model.
  feet: (height: number) => height < floor ? PROFILE_MIN_FT : altitudeFromPerformance(height),
};
const fixedTas = { linear: true, height: identity, feet: identity };

function capability(phase: Phase, total: number) {
  const scale = phase.constantTas ? fixedTas : indicated;
  const move = (ft: number, delta: number) => delta === 0 ? ft : scale.feet(scale.height(ft) + delta);
  return { scale, total, above: (ft: number) => move(ft, total), below: (ft: number) => move(ft, -total) };
}

/** The still-air speeds here are evaluated at sea level, where IAS and TAS coincide. */
export function profileRates(start: number, end: number, climb: Phase, descent: Phase, samples?: readonly ProfileRate[]) {
  const rates = samples?.length ? samples : [{ distanceNm: start,
    climbPerNm: climb.rate * 60 / climb.tas, descentPerNm: descent.rate * 60 / descent.tas }];
  let up = 0, down = 0;
  const knots = rates.map((rate, i) => {
    const knot = { ...rate, up, down, end: rates[i + 1]?.distanceNm ?? end };
    const distance = knot.end - knot.distanceNm;
    up += distance * rate.climbPerNm;
    down += distance * rate.descentPerNm;
    return knot;
  });
  return { knots, up: capability(climb, up), down: capability(descent, down) };
}

/** Intersect the reachability envelopes within each constant-rate interval. */
export function profileRatePath(startFt: number, endFt: number, targetFt: number, rates: ProfileRates) {
  const points: { distanceNm: number; altitudeFt: number }[] = [];
  const up = rates.up.scale, down = rates.down.scale;
  const upTarget = up.height(targetFt), downTarget = down.height(targetFt);
  const startLow = down.height(startFt), startHigh = up.height(startFt);
  const endLow = up.height(endFt) - rates.up.total, endHigh = down.height(endFt) + rates.down.total;
  for (const knot of rates.knots) {
    const { climbPerNm: climb, descentPerNm: descent } = knot;
    const fromLow = startLow - knot.down, fromHigh = startHigh + knot.up;
    const toLow = endLow + knot.up, toHigh = endHigh - knot.down;
    const distance = knot.end - knot.distanceNm, breaks = [0, distance];
    const meeting = (gap: number, rate: number) => {
      if (gap > 0 && gap < distance * rate) breaks.push(gap / rate);
    };
    meeting(fromLow - downTarget, descent);
    meeting(upTarget - toLow, climb);
    meeting(upTarget - fromHigh, climb);
    meeting(toHigh - downTarget, descent);
    // A short leg may turn directly from climb to descent (or vice versa).
    // Mixed references meet in feet, never by subtracting unlike coordinates.
    function turn(falling: number, rising: number) {
      if (up === down) return meeting(falling - rising, climb + descent);
      const gap = (x: number) => down.feet(falling - descent * x) - up.feet(rising + climb * x);
      if (gap(0) <= 0 || gap(distance) >= 0) return;
      let left = 0, right = distance;
      for (let i = 0; i < 48; i++) {
        const mid = (left + right) / 2;
        if (gap(mid) > 0) left = mid;
        else right = mid;
      }
      breaks.push((left + right) / 2);
    }
    turn(fromLow, toLow);
    turn(toHigh, fromHigh);
    for (const offset of breaks.sort((a, b) => a - b)) {
      const x = offset === distance ? knot.end : knot.distanceNm + offset;
      if (points.at(-1)?.distanceNm === x) continue;
      // Keep the exact authored altitude at a level-off, including roundoff
      // where a slope meets the target. Only invert active bounds.
      const lowA = fromLow - descent * offset, lowB = toLow + climb * offset;
      const highA = fromHigh + climb * offset, highB = toHigh - descent * offset;
      const epsilon = 1e-7;
      let altitudeFt = targetFt;
      if (lowA > downTarget + epsilon) altitudeFt = down.feet(lowA);
      if (lowB > upTarget + epsilon) altitudeFt = Math.max(altitudeFt, up.feet(lowB));
      if (highA < upTarget - epsilon) altitudeFt = Math.min(altitudeFt, up.feet(highA));
      if (highB < downTarget - epsilon) altitudeFt = Math.min(altitudeFt, down.feet(highB));
      const before = points.at(-2), last = points.at(-1);
      if (before && last) {
        const { height } = altitudeFt >= before.altitudeFt ? up : down;
        const middle = height(last.altitudeFt);
        if (Math.abs((middle - height(before.altitudeFt)) * (x - last.distanceNm) -
          (height(altitudeFt) - middle) * (last.distanceNm - before.distanceNm)) < 1e-7 * (x - before.distanceNm)) points.pop();
      }
      points.push({ distanceNm: x, altitudeFt });
    }
  }
  return points;
}
