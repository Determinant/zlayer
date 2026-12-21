import { performance } from 'node:perf_hooks';
import { GRID_MISSING } from '@zlayer/contracts';
import { sampleRouteWindColumns } from '../src/layers/weather-awc/grids/route-wind-sampling';
import { calculateWindFlight, createRouteResolver, DEFAULT_ROUTE_PROFILE, profilePointKey, routeDraftFromText, routeTrip } from '@zlayer/domain';
import { routeFlightInput } from '../src/layers/routes/flight-input';
import { GridClient } from '../src/layers/weather-awc/grids/client';
import { createRouteWindClient } from '../src/layers/weather-awc/grids/route-wind-client';
import { gridFixture } from '../test/fixtures/awc-grids';

// Exercise the real column cache, interpolation and wind solver with in-memory
// pressure levels. Use two cell sizes to vary how often adjacent stations overlap.
const now = Date.UTC(2026, 8, 22, 21), resolve = createRouteResolver([]);
const aircraft = { id: 'test', name: 'Test', cruiseTasKt: 120, cruiseFuelGph: 8,
  climb: { cruise: { iasKt: 80, rateFpm: 500, fuelGph: 12 } }, descent: { iasKt: 100, rateFpm: 500, fuelGph: 6 } };

async function warmMedian<T>(work: () => Promise<T>, check: (result: T) => void) {
  const times = [];
  for (let i = 0; i < 25; i++) {
    const start = performance.now();
    const result = await work();
    if (i >= 6) times.push(performance.now() - start);
    check(result);
  }
  return +times.sort((a, b) => a - b)[Math.floor(times.length / 2)]!.toFixed(2);
}

async function benchmark(legs: number, fine: boolean) {
  const draft = routeDraftFromText(Array.from({ length: legs + 1 }, (_, i) =>
    `370000N${String(122 - i).padStart(3, '0')}0000W`).join(' '));
  const plan = resolve(draft);
  const crossings = [plan.waypoints[0]!, plan.waypoints.at(-1)!].map(point =>
    ({ point: profilePointKey(point), relation: 'at' as const, altitudeFt: 500 }));
  const { manifest } = gridFixture('winds', 1, now);
  if (fine) manifest.grid = { ...manifest.grid, bounds: [-123, 36, -101, 38], width: 660, height: 76 };
  const levels = manifest.frames.slice(0, 2);
  manifest.frames = Array.from({ length: 13 }, (_, hour) => levels.map(frame => ({
    ...frame, validTime: now + hour * 3600_000, path: `runs/synthetic/${frame.pressureHpa}-${hour}.zwg.gz`,
  }))).flat();
  let loads = 0;
  const client = new GridClient('https://app.test/');
  client.catalog = async () => ({ manifest, checkedAt: now, loading: false });
  client.saved = () => true;
  client.remember = async () => true;
  client.load = async (manifest, frame) => {
    loads++;
    const n = manifest.grid.width * manifest.grid.height;
    const high = frame.pressureHpa === 700, hour = (frame.validTime - now) / 3600_000;
    const values = new Float32Array(n * 4);
    values.fill(high ? 10000 : 0, 0, n);
    for (let i = 0; i < n; i++) values[n + i] = (high ? 25 : 5) + hour * .3 + (i % 48) * .05;
    values.fill(-10, 2 * n, 3 * n);
    return { manifest, frame, values, byteLength: values.byteLength };
  };
  const sample = createRouteWindClient(client);
  async function solve(cruiseAltitudeFt: number) {
    const preview = { ...plan, profile: { ...DEFAULT_ROUTE_PROFILE, aircraft, cruiseAltitudeFt, crossings } };
    const { baseline } = routeFlightInput(preview);
    const flight = await calculateWindFlight(preview, now, sample, new AbortController().signal, baseline.profile);
    const totals = routeTrip(preview, flight.profile, flight.legs).destination?.totalConsumption;
    if (!totals?.minutes || flight.legs.some(leg => leg.windCoverage < .9999)) throw new Error('Incomplete benchmark flight');
    return totals;
  }
  await solve(6500);
  const initialLoads = loads, compare = () => Promise.all([solve(4500), solve(8500)]);
  const totals = await compare();
  const medianWarmMs = await warmMedian(compare, result => {
    if (JSON.stringify(result) !== JSON.stringify(totals)) throw new Error('Unstable comparison');
  });
  console.log(JSON.stringify({ gridWidth: manifest.grid.width, nm: +plan.distanceNm.toFixed(1), initialLoads,
    extraLoads: loads - initialLoads, medianWarmMs, totals }));
}

// Isolate repeated pressure searches during an outage from I/O and routing.
async function benchmarkColumns(missing: boolean) {
  const { manifest } = gridFixture('winds', 1, now);
  const source = manifest.frames[0]!;
  manifest.frames = Array.from({ length: 19 }, (_, hour) => Array.from({ length: 15 }, (_, i) => ({
    ...source, validTime: now + hour * 3600_000, pressureHpa: 1000 - 25 * i,
  }))).flat();
  const queries = Array.from({ length: 3840 }, (_, i) => ({
    column: i % 512, altitudeFt: 6500, time: now + 9 * 3600_000,
  }));
  const values = new Float32Array(512 * 4).fill(GRID_MISSING);
  if (!missing) for (let i = 0; i < 512; i++) values.set([6500, 10, -5, 0], i * 4);
  const signal = new AbortController().signal;
  let reads = 0;
  const medianMs = await warmMedian(() => {
    reads = 0;
    return sampleRouteWindColumns(manifest, queries, async () => { reads++; return values; }, signal);
  }, result => {
    if (result.some(wind => (wind === null) !== missing)) throw new Error('Unexpected wind coverage');
  });
  console.log(JSON.stringify({ columns: queries.length, missing, reads, medianMs }));
}

for (const fine of [false, true]) for (const legs of [2, 6, 20]) await benchmark(legs, fine);
await benchmarkColumns(false);
await benchmarkColumns(true);
