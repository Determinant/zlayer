/** Independent midpoint integration of dx/dh = GS(h)/(60*ft/min).
 * Deliberately does not use the solver's height transform or path integration. */
export function verticalDistance(from: number, to: number, ias: number, rate: number,
  wind: (height: number) => { tail: number; cross: number } = () => ({ tail: 0, cross: 0 })) {
  const steps = Math.max(1, Math.ceil(Math.abs(to - from) / 5)), dh = (to - from) / steps;
  let distance = 0;
  for (let i = 0; i < steps; i++) {
    const height = from + (i + .5) * dh, tas = ias / (1 - 6.87535e-6 * height) ** (4.2561 / 2);
    const { tail, cross } = wind(height);
    distance += (Math.sqrt(tas ** 2 - cross ** 2) + tail) * Math.abs(dh) / (60 * rate);
  }
  return distance;
}

export function reachedAltitude(distance: number, from: number, bound: number, ias: number, rate: number,
  wind?: Parameters<typeof verticalDistance>[4]) {
  let low = 0, high = 1;
  for (let i = 0; i < 45; i++) {
    const mid = (low + high) / 2;
    if (verticalDistance(from, from + (bound - from) * mid, ias, rate, wind) < distance) low = mid;
    else high = mid;
  }
  return from + (bound - from) * (low + high) / 2;
}
