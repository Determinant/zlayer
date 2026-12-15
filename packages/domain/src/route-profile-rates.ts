/** Piecewise constant capability in integrated ISA speed coordinates. */
export type ProfileRate = { distanceNm: number; climbPerNm: number; descentPerNm: number };
type ProfileRates = ReturnType<typeof profileRates>;

export function profileRates(start: number, end: number, climb: number, descent: number, samples?: readonly ProfileRate[]) {
  const rates = samples?.length ? samples : [{ distanceNm: start, climbPerNm: climb, descentPerNm: descent }];
  const knots = rates.map((rate, i) => ({ ...rate, up: 0, down: 0, end: rates[i + 1]?.distanceNm ?? end }));
  for (let i = 1; i < knots.length; i++) {
    const before = knots[i - 1]!, next = knots[i]!, distance = next.distanceNm - before.distanceNm;
    next.up = before.up + distance * before.climbPerNm;
    next.down = before.down + distance * before.descentPerNm;
  }
  const at = (distance: number) => {
    let low = 0, high = knots.length - 1;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (knots[mid]!.distanceNm <= distance) low = mid; else high = mid - 1;
    }
    const knot = knots[low]!, d = Math.max(0, Math.min(end, distance) - knot.distanceNm);
    return { up: knot.up + d * knot.climbPerNm, down: knot.down + d * knot.descentPerNm };
  };
  return { knots, at, total: at(end) };
}

/** Intersect the reachability envelopes within each constant-rate interval. */
export function profileRatePath(startAltitude: number, endAltitude: number, target: number, rates: ProfileRates) {
  const points: { distanceNm: number; height: number }[] = [];
  const { up: totalUp, down: totalDown } = rates.total;
  for (const knot of rates.knots) {
    const lines = [[0, target], [-knot.descentPerNm, startAltitude - knot.down],
      [knot.climbPerNm, endAltitude - totalUp + knot.up],
      [knot.climbPerNm, startAltitude + knot.up], [-knot.descentPerNm, endAltitude + totalDown - knot.down]];
    const distance = knot.end - knot.distanceNm, breaks = new Set([0, distance]);
    for (let i = 0; i < lines.length; i++) for (let j = i + 1; j < lines.length; j++) {
      const [a, b] = lines[i]!, [c, d] = lines[j]!;
      if (a === c) continue;
      const x = (d! - b!) / (a! - c!);
      if (x > 0 && x < distance) breaks.add(x);
    }
    for (const offset of [...breaks].sort((a, b) => a - b)) {
      const x = knot.distanceNm + offset;
      if (points.at(-1)?.distanceNm === x) continue;
      const { up, down } = rates.at(x);
      const height = Math.max(Math.max(startAltitude - down, endAltitude - totalUp + up),
        Math.min(Math.min(startAltitude + up, endAltitude + totalDown - down), target));
      const before = points.at(-2), last = points.at(-1);
      if (before && last && Math.abs((last.height - before.height) * (x - last.distanceNm) -
        (height - last.height) * (last.distanceNm - before.distanceNm)) < 1e-6) points.pop();
      points.push({ distanceNm: x, height });
    }
  }
  return points;
}
