/** Piecewise constant capability in integrated ISA speed coordinates. */
export type ProfileRate = { distanceNm: number; climbPerNm: number; descentPerNm: number };
type ProfileRates = ReturnType<typeof profileRates>;

export function profileRates(start: number, end: number, climb: number, descent: number, samples?: readonly ProfileRate[]) {
  const rates = samples?.length ? samples : [{ distanceNm: start, climbPerNm: climb, descentPerNm: descent }];
  let up = 0, down = 0;
  const knots = rates.map((rate, i) => {
    const knot = { ...rate, up, down, end: rates[i + 1]?.distanceNm ?? end };
    const distance = knot.end - knot.distanceNm;
    up += distance * rate.climbPerNm;
    down += distance * rate.descentPerNm;
    return knot;
  });
  return { knots, total: { up, down } };
}

/** Intersect the reachability envelopes within each constant-rate interval. */
export function profileRatePath(startAltitude: number, endAltitude: number, target: number, rates: ProfileRates) {
  const points: { distanceNm: number; height: number }[] = [];
  const { up: totalUp, down: totalDown } = rates.total;
  for (const knot of rates.knots) {
    const { climbPerNm: climb, descentPerNm: descent } = knot;
    const fromLow = startAltitude - knot.down, fromHigh = startAltitude + knot.up;
    const toLow = endAltitude - totalUp + knot.up, toHigh = endAltitude + totalDown - knot.down;
    const distance = knot.end - knot.distanceNm, breaks = [0, distance];
    // A slope can reach or leave the target. If there is no level segment,
    // the upper bounds can form a peak or the lower bounds a valley.
    const meeting = (gap: number, rate: number) => {
      if (gap > 0 && gap < distance * rate) breaks.push(gap / rate);
    };
    meeting(fromLow - target, descent);
    meeting(target - toLow, climb);
    meeting(target - fromHigh, climb);
    meeting(toHigh - target, descent);
    meeting(fromLow - toLow, climb + descent);
    meeting(toHigh - fromHigh, climb + descent);
    for (const offset of breaks.sort((a, b) => a - b)) {
      const x = offset === distance ? knot.end : knot.distanceNm + offset;
      if (points.at(-1)?.distanceNm === x) continue;
      const low = Math.max(fromLow - descent * offset, toLow + climb * offset);
      const high = Math.min(fromHigh + climb * offset, toHigh - descent * offset);
      const height = Math.max(low, Math.min(high, target));
      const before = points.at(-2), last = points.at(-1);
      if (before && last && Math.abs((last.height - before.height) * (x - last.distanceNm) -
        (height - last.height) * (last.distanceNm - before.distanceNm)) < 1e-7 * (x - before.distanceNm)) points.pop();
      points.push({ distanceNm: x, height });
    }
  }
  return points;
}
