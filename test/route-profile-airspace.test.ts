import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { isAirspaceManifest, isAirspaceDocument, isCatalogResponse, type Bounds, type CatalogResponse } from '@zlayer/contracts';
import { regionAirspaceFiles, savedProfileAirspace } from '../src/layers/routes/offline';
import { airspaceFilesIncluded } from '../src/offline/airspace';
import { isDownloadPlan } from '../src/offline/plan-records';
import { activatedPlan, stagedPlan } from '../src/offline/region-selection';
import { cacheFixture } from './helpers/cache';
import { loadProfileAirspace, prepareAirspaceProfile, type AirspacePoint } from '../src/layers/routes/airspace-source';
import { profileAirspaceAt, profileAirspaceBounds, profileAirspaceCrossings, profileAirspacePrecedence, profileAirspaceRuns, profileAirspaceSlices, type AirspaceSlice, type ProfileAirspace } from '../src/layers/routes/profile-airspace';
import type { TerrainProfile, TerrainProfilePath } from '../src/layers/terrain/public';

const ring = (left: number, bottom: number, right: number, top: number): AirspacePoint[] =>
  [[left, bottom], [right, bottom], [right, top], [left, top], [left, bottom]];
const path = (coordinates: AirspacePoint[], startNm = 0, distanceNm = 100): TerrainProfilePath => ({ id: 'test', coordinates, startNm, distanceNm });
const volume = (rings = [ring(2, -1, 8, 1)]): ProfileAirspace => ({ id: 'B:1', kind: 'B', type: 'Class B', name: 'TEST',
  sector: '', schedule: '', remarks: '', exclusion: false, rings, bounds: [-180, -90, 180, 90], attributes: {},
  floor: { reference: 'MSL', value: 2000, label: '2,000 ft MSL' }, ceiling: { reference: 'MSL', value: 10000, label: '10,000 ft MSL' } });
const close = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} != ${expected}`);
const captured = (name: string): unknown => JSON.parse(readFileSync(new URL(`./fixtures/airspace/${name}.json`, import.meta.url), 'utf8'));

test('publisher fixtures validate source identity, geometry, bounds and complete family coverage', () => {
  const manifest = captured('published/manifest'); assert.ok(isAirspaceManifest(manifest));
  for (const dataset of manifest.datasets) {
    const document = JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/airspace/published/${dataset.file}`, import.meta.url))).toString());
    assert.ok(isAirspaceDocument(document, dataset));
    assert.equal(isAirspaceDocument({ ...document, source: { ...document.source, updatedAt: document.source.updatedAt + 1 } }, dataset), false);
    assert.equal(isAirspaceDocument({ ...document, volumes: document.volumes.slice(1) }, dataset), false);
    const malformed = structuredClone(document); malformed.volumes[0]!.bounds = [0, 0, 1, 1];
    assert.equal(isAirspaceDocument(malformed, dataset), false);
  }
  assert.equal(isAirspaceManifest({ ...manifest, datasets: manifest.datasets.slice(1) }), false);
  const duplicate = structuredClone(manifest); duplicate.datasets.push(duplicate.datasets[0]!);
  assert.equal(isAirspaceManifest(duplicate), false);
  const stale = structuredClone(manifest); stale.datasets[0]!.source.sha256 = '0'.repeat(64);
  assert.equal(isAirspaceManifest(stale), false);
  const traversal = structuredClone(manifest); traversal.datasets[0]!.file = '../airspace.json.gz';
  assert.equal(isAirspaceManifest(traversal), false);
});

test('regional airspace pins whole packages and verifies the exact set without changing older downloads', async () => {
  const manifest = captured('published/manifest'); assert.ok(isAirspaceManifest(manifest));
  const airspace = { ...manifest, root: 'https://feed.test/charts/airspace' };
  const catalog: CatalogResponse = { schemaVersion: 1, revision: '2026-09-03', generatedAt: manifest.generatedAt,
    charts: [], navigation: [], weather: [], airspace };
  const bounds: Bounds[] = [[-123, 36, -120, 39]];
  const files = regionAirspaceFiles(airspace, bounds);
  assert.equal(files.length, 2);
  assert.deepEqual(regionAirspaceFiles(airspace, [...bounds, ...bounds]), files);
  assert.deepEqual(regionAirspaceFiles(airspace, [[-179, 51, -130, 71], [172, 51, 180, 54]]), []);
  const plan = { id: 'ca', title: 'California', regionId: 'us-CA', revision: catalog.revision, catalog, bounds,
    airspace: true, files, references: [] };
  assert.ok(isCatalogResponse(catalog));
  assert.ok(!isCatalogResponse({ ...catalog, airspace: { ...airspace, datasets: [] } }));
  assert.ok(isDownloadPlan(plan));
  assert.ok(!isDownloadPlan({ ...plan, airspace: false }));
  assert.ok(files.every(file => file.kind === 'chart'), 'v0.2.1 only understands the existing archive kinds');
  assert.ok(await airspaceFilesIncluded(activatedPlan(stagedPlan(plan))));
  assert.ok(!await airspaceFilesIncluded({ ...plan, files: files.slice(1) }));
  assert.ok(!await airspaceFilesIncluded({ ...plan, files: files.map(file => ({ ...file, byteLength: file.byteLength + 1 })) }));
  const { airspace: _scope, catalog: _catalog, ...legacy } = plan;
  // The v0.2.1 metadata writer retains file descriptors and strips the plan flag.
  assert.ok(activatedPlan(legacy).airspace);
  assert.ok(await airspaceFilesIncluded({ ...legacy, catalog }));
  const old = activatedPlan({ ...legacy, files: [] });
  assert.ok(await airspaceFilesIncluded(old));
  assert.equal(stagedPlan(plan, old).previous?.airspace, undefined);

  const bundle = (key: string, bounds: Bounds[]) => ({ key, catalog, bounds,
    plan: activatedPlan({ ...plan, bounds, files: regionAirspaceFiles(airspace, bounds) }) });
  const west = bundle('west', [[-122.5, 37.6, -122.4, 37.7]]);
  const east = bundle('east', [[-121, 37, -120.9, 37.1]]);
  assert.equal(savedProfileAirspace([west], bounds), undefined, 'a missing SUA package cannot mean empty airspace');
  assert.equal(savedProfileAirspace([west, east], bounds), airspace);
  assert.equal(savedProfileAirspace([west, { ...east, plan: { ...east.plan,
    files: east.plan.files.map(file => ({ ...file, url: file.url + '&different' })) } }], bounds), undefined);
});

test('published airspace authenticates complete files, filters routes, works from cache offline, and recovers after corruption', async t => {
  const manifest = captured('published/manifest'); assert.ok(isAirspaceManifest(manifest));
  const original = globalThis.fetch; cacheFixture(t);
  t.after(() => { globalThis.fetch = original; });
  let offline = false, corrupt = false;
  const requests: string[] = [];
  globalThis.fetch = async (input, init) => {
    init?.signal?.throwIfAborted(); const url = String(input); requests.push(url);
    if (offline) throw new Error('Offline');
    if (url.endsWith('/manifest.json')) return Response.json(manifest);
    const name = new URL(url).pathname.split('/').at(-1)!;
    const bytes = readFileSync(new URL(`./fixtures/airspace/published/${name}`, import.meta.url));
    if (corrupt) bytes[0] = bytes[0]! ^ 1;
    return new Response(new Uint8Array(bytes));
  };
  const signal = new AbortController().signal, root = 'https://feed.test/charts';
  const first = await loadProfileAirspace([[-123, 36, -120, 39]], signal, root);
  assert.ok(first.volumes.length > 0);
  const firstRequests = requests.length; assert.ok(firstRequests > 1);
  assert.ok(requests.every(url => url.startsWith(root)), 'all data comes from the published feed');
  assert.equal(first.checkedAt, Date.parse(manifest.checkedAt));
  assert.ok(first.volumes.some(v => v.kind === 'B')); assert.ok(first.volumes.some(v => v.kind === 'SUA'));
  const prepared = await prepareAirspaceProfile([path([[-122.375, 37.619], [-121.929, 37.362]])], signal, root);
  assert.ok(prepared.crossings.length > 0);
  assert.ok(prepared.crossings.every(c => !('rings' in c.volume)), 'full-resolution polygons never cross into the view');
  assert.equal(prepared.checkedAt, first.checkedAt);
  const beforeOffline = requests.length;
  offline = true;
  const saved = await loadProfileAirspace([[-123, 36, -120, 39]], signal, root);
  assert.deepEqual(saved.volumes, first.volumes); assert.equal(saved.checkedAt, first.checkedAt);
  assert.equal(requests.length, beforeOffline + 1, 'offline reopening attempts only the manifest; verified payloads stay cached');
  offline = false;
  const beforeElsewhere = requests.length;
  const elsewhere = await loadProfileAirspace([[0, 0, 1, 1]], signal, root);
  assert.equal(elsewhere.volumes.length, 0);
  assert.equal(requests.length, beforeElsewhere + 1, 'outside routes fetch only the manifest');
  corrupt = true;
  await assert.rejects(loadProfileAirspace([[-123, 36, -120, 39]], signal, 'https://bad.test/charts'), /SHA-256/);
  corrupt = false;
  const recovered = await loadProfileAirspace([[-123, 36, -120, 39]], signal, 'https://bad.test/charts');
  assert.deepEqual(recovered.volumes, first.volumes);
  const cancelled = new AbortController(); cancelled.abort();
  await assert.rejects(loadProfileAirspace([[-123, 36, -120, 39]], cancelled.signal, root), /abort/i);
});

test('shelves intersect between vertices, preserve holes, islands, overlaps, and route re-entry', () => {
  const route = [path([[0, 0], [10, 0]])];
  const v = volume([ring(2, -1, 8, 1), ring(4, -.5, 6, .5), ring(9, -1, 9.5, 1)]);
  const spans = profileAirspaceCrossings(route, [v, { ...volume(), id: 'C:2', kind: 'C' }]);
  const own = spans.filter(s => s.volume.id === v.id);
  assert.equal(own.length, 3);
  [[20, 40], [60, 80], [90, 95]].forEach(([a, b], i) => { close(own[i]!.startNm, a!); close(own[i]!.endNm, b!); });
  const returnRoute = [path([[0, 0], [10, 0], [0, 0]], 0, 200)];
  assert.equal(profileAirspaceCrossings(returnRoute, [volume()]).length, 2);
  assert.equal(profileAirspaceCrossings([path([[0, 2], [2, 1], [0, 2]])], [volume()]).length, 0);
});

test('positive-length boundary overlaps count on either side and in either direction, including hole edges', () => {
  const spans = (points: AirspacePoint[], v = volume()) => profileAirspaceCrossings([path(points)], [v])
    .map(s => [s.startNm, s.endNm]);
  for (const y of [-1, 1]) {
    for (const route of [[[0, y], [10, y]], [[10, y], [0, y]]] as AirspacePoint[][])
      assert.deepEqual(spans(route), [[20, 80]]);
  }
  for (const x of [2, 8]) assert.deepEqual(spans([[x, -.5], [x, .5]]), [[0, 100]]);
  const holed = volume([ring(0, -2, 10, 2), ring(2, -1, 8, 1)]);
  assert.deepEqual(spans([[1, -1], [9, -1]], holed), [[0, 100]]);
  assert.deepEqual(spans([[1, 1], [9, 1]], holed), [[0, 100]]);
  assert.deepEqual(spans([[0, 1.000001], [10, 1.000001]]), []);
  assert.deepEqual(spans([[0, 1], [2, 1]]), [], 'touching only an endpoint has no length');
});

test('scanline parity distinguishes a tangent vertex from a crossing and clips both ends', () => {
  const diamond: AirspacePoint[] = [[2, 0], [5, -1], [8, 0], [5, 1], [2, 0]];
  for (const outline of [diamond, [...diamond].reverse()]) {
    const spans = (y: number, from = 0, to = 10) => profileAirspaceCrossings([path([[from, y], [to, y]])], [volume([outline])])
      .map(s => [s.startNm, s.endNm]);
    assert.deepEqual(spans(1), []);
    assert.deepEqual(spans(-1), []);
    assert.deepEqual(spans(0), [[20, 80]]);
    assert.deepEqual(spans(0, 3, 7), [[0, 100]]);
    assert.deepEqual(spans(0, 3, 13), [[0, 50]]);
  }
});

test('many narrow holes on one segment retain every intervening shelf', () => {
  const holes = Array.from({ length: 512 }, (_, i) => ring((2 * i + 1) / 1024, -1, (2 * i + 2) / 1024, 1));
  const span = 2 * holes.length + 1;
  const spans = profileAirspaceCrossings([path([[0, 0], [span / 1024, 0]], 0, span)], [volume([ring(0, -2, 2, 2), ...holes])]);
  assert.equal(spans.length, holes.length + 1);
  spans.forEach((s, i) => { close(s.startNm, 2 * i); close(s.endNm, 2 * i + 1); });
});

test('separate legs preserve gap distances and wrapped routes retain holes across the dateline', () => {
  const split = profileAirspaceCrossings([path([[0, 0], [5, 0]], 0, 50), path([[5, 0], [10, 0]], 60, 50)], [volume()]);
  assert.equal(split.length, 2); close(split[0]!.endNm, 50); close(split[1]!.startNm, 60);
  const route = [path([[178, 0], [-178, 0]])];
  const wrapped = volume([ring(179, -1, -179, 1), ring(-179.5, -.5, 179.5, .5)]);
  const spans = profileAirspaceCrossings(route, [wrapped]);
  assert.equal(spans.length, 2); close(spans[0]!.startNm, 25); close(spans[0]!.endNm, 37.5);
  close(spans[1]!.startNm, 62.5); close(spans[1]!.endNm, 75);
  const bounds = profileAirspaceBounds(route); assert.equal(bounds.length, 2);
  assert.ok(bounds.every(b => b[0] >= -180 && b[2] <= 180 && b[2] - b[0] < 3));
});

test('acquisition bounds follow individual route segments, excluding a distant empty interior and gaps', () => {
  const boxes = profileAirspaceBounds([path([[0, 0], [0, 10], [10, 10]]), path([[20, 20], [21, 20]], 110)]);
  const covers = (x: number, y: number) => boxes.some(b => x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3]);
  assert.ok(covers(0, 5)); assert.ok(covers(5, 10)); assert.ok(covers(20.5, 20));
  assert.equal(covers(5, 5), false, 'the interior of a route-wide rectangle is not demand');
  assert.equal(covers(15, 15), false, 'a route gap is not demand');
});

test('AGL uses complete centerline terrain and preserves missing sections; SFC never becomes a claimed MSL altitude', () => {
  const v = { ...volume(), floor: { reference: 'AGL' as const, value: 1500, label: '1,500 ft AGL' } };
  const crossings = [{ volume: v, startNm: 0, endNm: 10 }];
  const terrain: TerrainProfile = { sourceKey: 'test', halfWidthNm: 4, bins: [0, 5].map(startNm => ({ pathId: 'test', startNm, endNm: startNm + 5,
    elevationFt: 8000, complete: true, centerline: { elevationFt: 1000, complete: startNm === 0 },
    inner25: { elevationFt: 2000, complete: true }, inner50: { elevationFt: 5000, complete: true } })) };
  const result = profileAirspaceSlices(crossings, terrain, 0);
  assert.equal(result.unresolved, 1); assert.equal(result.slices.length, 1); assert.equal(result.slices[0]!.floorFt, 2500);
  assert.equal(profileAirspaceSlices(crossings, undefined, 0).slices.length, 0);
  v.floor.value = 0;
  const surface = profileAirspaceSlices(crossings, undefined, -1000);
  assert.equal(surface.slices[0]!.floorFt, -1000); assert.equal(surface.slices[0]!.approximate, true);
});

test('contradictory AGL limits warn once per volume while a shelf below terrain simply ends', () => {
  const agl = (value: number) => ({ reference: 'AGL' as const, value, label: String(value) });
  const ground = { elevationFt: 1000, complete: true };
  const terrain: TerrainProfile = { sourceKey: 'test', halfWidthNm: 4, bins: [
    { pathId: 'test', startNm: 0, endNm: 10, ...ground, centerline: ground, inner25: ground, inner50: ground },
  ] };
  const profile = (v: ProfileAirspace) => profileAirspaceSlices([0, 6].map(startNm =>
    ({ volume: v, startNm, endNm: startNm + 4 })), terrain, 0);
  for (const top of [500, 1000]) {
    assert.deepEqual(profile({ ...volume(), floor: agl(1000), ceiling: agl(top) }), { slices: [], unresolved: 1 });
  }
  assert.deepEqual(profile({ ...volume(), floor: agl(9500) }), { slices: [], unresolved: 0 });
});

test('AGL slices clip to bins, merge equal neighbors and handle leading, interior and trailing gaps', () => {
  const v = { ...volume(), floor: { reference: 'AGL' as const, value: 500, label: '500 ft AGL' } };
  const ground = { elevationFt: 1000, complete: true };
  const terrain: TerrainProfile = { sourceKey: 'test', halfWidthNm: 4, bins: [1, 2, 5, 8].map(startNm => ({
    pathId: 'test', startNm, endNm: startNm + 1, ...ground, centerline: ground, inner25: ground, inner50: ground,
  })) };
  const cut = (startNm: number, endNm: number) => {
    const { slices, unresolved } = profileAirspaceSlices([{ volume: v, startNm, endNm }], terrain, -1000);
    return { spans: slices.map(s => [s.startNm, s.endNm, s.floorFt]), unresolved };
  };
  assert.deepEqual(cut(1.5, 2.5), { spans: [[1.5, 2.5, 1500]], unresolved: 0 });
  assert.deepEqual(cut(3, 5), { spans: [], unresolved: 1 });
  assert.deepEqual(cut(0, 7), { spans: [[1, 3, 1500], [5, 6, 1500]], unresolved: 1 });
  v.floor.value = 0;
  assert.deepEqual(cut(0, 7), { spans: [[0, 1, -1000], [1, 3, 1000], [3, 5, -1000], [5, 6, 1000], [6, 7, -1000]], unresolved: 0 });
});

test('continuous outlines retain terrain steps, source identity, missing sections and vertically disjoint bands', () => {
  const v = volume(), other = { ...volume(), id: 'D:2', kind: 'D' as const };
  const slice = (startNm: number, floorFt: number, ceilingFt = 2500, source = v): AirspaceSlice =>
    ({ volume: source, startNm, endNm: startNm + 1, floorFt, ceilingFt, approximate: true });
  const slices = [slice(0, 100), slice(0, 100, 2500, other), slice(1, 200), slice(2, 50),
    slice(4, 300), slice(5, 3000, 4000), slice(6, 3100, 4100)];
  const runs = profileAirspaceRuns(slices);
  assert.deepEqual(runs.map(run => run.map(s => [s.startNm, s.floorFt, s.ceilingFt])), [
    [[0, 100, 2500], [1, 200, 2500], [2, 50, 2500]], [[0, 100, 2500]],
    [[4, 300, 2500]], [[5, 3000, 4000], [6, 3100, 4100]],
  ]);
  assert.equal(runs[1]![0]!.volume, other);
  assert.equal(slices[0]!.endNm, 1);
});

test('B/C/D precedence preserves disjoint bands, source identity and independent SUA through split and rejoin', () => {
  const make = (id: string, kind: ProfileAirspace['kind'], startNm: number, endNm: number, floorFt: number, ceilingFt: number): AirspaceSlice =>
    ({ volume: { ...volume(), id, kind }, startNm, endNm, floorFt, ceilingFt, approximate: false });
  const input = [make('C', 'C', 0, 10, 1000, 6000), make('D', 'D', 0, 10, 0, 2500),
    make('B', 'B', 2, 8, 2000, 4000), make('SUA', 'SUA', 0, 10, 0, Infinity)];
  const original = structuredClone(input), slices = profileAirspacePrecedence(input);
  assert.deepEqual(input, original, 'composition does not rewrite published volumes');
  assert.deepEqual(profileAirspaceAt(slices, 5, 3000).sort(), ['B', 'SUA']);
  assert.deepEqual(profileAirspaceAt(slices, 5, 5000).sort(), ['C', 'SUA']);
  assert.deepEqual(profileAirspaceAt(slices, 5, 1500).sort(), ['C', 'SUA']);
  assert.deepEqual(profileAirspaceAt(slices, 5, 500).sort(), ['D', 'SUA']);
  assert.deepEqual(profileAirspaceAt(slices, 1, 3000).sort(), ['C', 'SUA']);
  assert.deepEqual(profileAirspaceAt(slices, 5, 2000).sort(), ['B', 'SUA'], 'higher class owns the shared boundary');
  assert.deepEqual(slices.filter(s => s.volume.kind === 'SUA'), [input[3]]);
  assert.ok(slices.every(s => input.some(original => original.volume === s.volume)));
  const reversed = profileAirspacePrecedence([...input].reverse());
  for (const nm of [0, 1, 2, 5, 8, 9, 10]) for (const ft of [500, 1000, 1500, 2000, 3000, 4000, 5000, 6500]) {
    assert.deepEqual(profileAirspaceAt(reversed, nm, ft).sort(), profileAirspaceAt(slices, nm, ft).sort(),
      'source order cannot change class precedence');
  }
  const partial = profileAirspaceSlices([{ volume: { ...volume(), kind: 'B', floor: null }, startNm: 0, endNm: 10 }], undefined, 0);
  assert.equal(partial.unresolved, 1);
  assert.deepEqual(profileAirspacePrecedence([...partial.slices, input[0]!]), [input[0]], 'unresolved higher classes cannot erase known volumes');
});

test('captured KOAK–KSJC–KSFO volumes remove Oakland B/C and Moffett C/D display overlaps', () => {
  const fixture = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/airspace/bay-area-overlap.json.gz', import.meta.url))).toString()) as
    { paths: TerrainProfilePath[]; volumes: ProfileAirspace[] };
  const raw = profileAirspaceSlices(profileAirspaceCrossings(fixture.paths, fixture.volumes), undefined, 0).slices;
  const overlaps = (slices: AirspaceSlice[]) => slices.flatMap((a, i) => slices.slice(i + 1).filter(b =>
    a.volume.kind !== b.volume.kind && Math.min(a.endNm, b.endNm) > Math.max(a.startNm, b.startNm) + 1e-6 &&
    Math.min(a.ceilingFt, b.ceilingFt) > Math.max(a.floorFt, b.floorFt)));
  assert.equal(overlaps(raw).length, 4, 'reproduce the published-volume overlaps before class composition');
  const resolved = profileAirspacePrecedence(raw);
  assert.equal(overlaps(resolved).length, 0);
  const kindsAt = (nm: number, ft: number) => profileAirspaceAt(resolved, nm, ft).map(id => fixture.volumes.find(v => v.id === id)!.kind);
  assert.deepEqual(kindsAt(1, 3000), ['B']); assert.deepEqual(kindsAt(1, 1500), ['C']);
  assert.deepEqual(kindsAt(7, 3500), ['B']); assert.deepEqual(kindsAt(7, 2000), ['C']);
  assert.deepEqual(kindsAt(18, 2000), ['C']); assert.deepEqual(kindsAt(18, 1000), ['D']);
});
