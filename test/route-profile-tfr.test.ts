import assert from 'node:assert/strict';
import test from 'node:test';
import type { TfrNotice, TfrSnapshot } from '@zlayer/contracts';
import { TFR_DETAIL_REFRESH_MS } from '@zlayer/contracts';
import { createLayerStore } from '../src/core/layers/store';
import { createTfrDisplayStore, tfrAltitude } from '../src/layers/notams/tfr-selection';
import type { TfrState } from '../src/layers/notams/tfr-client';
import { profileAirspaceAt, profileAirspaceCrossings, profileAirspacePrecedence, profileAirspaceSlices, profileTfrVolumes } from '../src/layers/routes/profile-airspace';
import type { TerrainProfile } from '../src/layers/terrain/public';

const now = Date.parse('2026-12-15T12:00Z');
function notice(): TfrNotice {
  return { id: '6/1234', modifiedAt: now, title: 'Test restriction', type: 'SECURITY', facility: 'ZOA', state: 'CA',
    detailCheckedAt: now, startsAt: now - 1000, endsAt: now + 3_600_000, text: 'Retained original NOTAM',
    areas: [{ id: '1', name: 'Area A', lower: 'Excluding 500 ft AGL', upper: 'FL180',
      geometry: { type: 'Polygon', coordinates: [[[2, -1], [8, -1], [8, 1], [2, 1], [2, -1]]] },
      windows: [{ startsAt: now - 1000, endsAt: now + 3_600_000 }] }] };
}
const snapshot = (n = notice()): TfrSnapshot => ({ schemaVersion: 1, source: 'FAA-TFR', checkedAt: now, notices: [n] });

test('TFR display preserves source labels and geometry while resolving only normalized altitude datums', () => {
  for (const [label, expected] of [
    ['SFC', ['AGL', 0]], ['Excluding 500 ft AGL', ['AGL', 500]], ['12500 ft MSL', ['MSL', 12500]],
    ['FL180', ['FL', 180]], ['Excluding 9000 ft pressure altitude', ['FL', 90]],
    ['Check altitude', null], ['5000', null], ['-500 ft MSL', null],
  ] as const) {
    assert.deepEqual(tfrAltitude(label), expected ? { reference: expected[0], value: expected[1], label } : null);
  }
  const source = snapshot(), store = createLayerStore<TfrState>({ snapshot: source, now, loading: false });
  const state = createTfrDisplayStore(store).getSnapshot(), area = state.areas[0]!;
  assert.equal(area.id, '6/1234:1'); assert.equal(area.noticeId, '6/1234');
  assert.equal(area.text, source.notices[0]!.text);
  assert.equal(area.geometry, source.notices[0]!.areas[0]!.geometry);
  assert.equal(area.floor?.value, 500); assert.equal(area.ceiling?.value, 180);
  assert.equal(area.lower, 'Excluding 500 ft AGL'); assert.equal(area.warning, undefined);
});

test('TFR clock and failure notifications reuse areas until schedule, source or detail freshness changes', () => {
  const n = notice();
  n.areas.push({ ...n.areas[0]!, id: 'next', windows: [{ startsAt: now + 60_000, endsAt: now + 120_000 }] },
    { ...n.areas[0]!, id: 'unknown', windows: null }, { ...n.areas[0]!, id: 'missing', geometry: null, upper: 'Check altitude' });
  const source = snapshot(n), store = createLayerStore<TfrState>({ snapshot: source, now, loading: false });
  const display = createTfrDisplayStore(store), original = display.getSnapshot();
  assert.deepEqual(original.areas.map(a => a.timing.status), ['active', 'upcoming', 'unknown', 'active']);
  assert.equal(original.reviewCount, 1);
  store.publish({ snapshot: source, now: now + 30_000, loading: true });
  assert.equal(display.getSnapshot().areas, original.areas);
  store.publish({ snapshot: source, now: now + 30_001, loading: false, error: 'Offline' });
  assert.equal(display.getSnapshot().areas, original.areas); assert.equal(display.getSnapshot().stale, true);
  store.publish({ snapshot: source, now: now + 60_000, loading: false });
  assert.equal(display.getSnapshot().areas[1]!.timing.status, 'active');
  store.publish({ snapshot: source, now: now + 120_000, loading: false });
  assert.equal(display.getSnapshot().areas.some(a => a.id.endsWith(':next')), false);
  store.publish({ snapshot: source, now: now + TFR_DETAIL_REFRESH_MS, loading: false });
  assert.match(display.getSnapshot().areas[0]!.warning!, /Check FAA source/);
  store.publish({ snapshot: source, now, loading: false });
  assert.equal(display.getSnapshot().areas[0]!.warning, undefined, 'clock rollback recomputes detail age and windows');
  assert.equal(display.getSnapshot().areas[1]!.timing.status, 'upcoming');
  store.publish({ snapshot: { ...source, issues: [{ ...n, reason: 'detail-unavailable', retainedCheckedAt: now }], error: 'incomplete-details' }, now, loading: false });
  assert.match(display.getSnapshot().areas[0]!.warning!, /Showing retained detail/);
  assert.equal(display.getSnapshot().areas[0]!.timing.status, 'active', 'source uncertainty does not recolor retained schedules');
  store.publish({ snapshot: source, now: n.endsAt!, loading: false });
  assert.deepEqual(display.getSnapshot().areas, []);
});

test('TFR profiles retain independent overlaps, use centerline AGL, and report unknown altitude without fabricating a band', () => {
  const n = notice(); n.areas.push({ ...n.areas[0]!, id: 'unknown', upper: 'Check altitude' }, { ...n.areas[0]!, id: 'missing', geometry: null });
  const display = createTfrDisplayStore(createLayerStore<TfrState>({ snapshot: snapshot(n), now, loading: false })).getSnapshot();
  const paths = [{ id: 'route', coordinates: [[0, 0], [10, 0]] as [number, number][], startNm: 0, distanceNm: 100 }];
  const volumes = profileTfrVolumes(display.areas, paths);
  assert.equal(volumes.length, 2, 'missing boundaries cannot become profile shapes');
  assert.equal('tfr' in volumes[0]!, false, 'source text and schedule metadata stay outside geometry preparation');
  assert.deepEqual(profileTfrVolumes(display.areas, [{ ...paths[0]!, coordinates: [[20, 0], [30, 0]] }]), []);
  const wrapped = [{ ...display.areas[0]!, geometry: { type: 'Polygon' as const, coordinates: [
    [[179, -1], [181, -1], [181, 1], [179, 1], [179, -1]] as [number, number][],
  ] } }];
  const wrappedPath = [{ ...paths[0]!, coordinates: [[-180, 0], [-179, 0]] as [number, number][] }];
  assert.equal(profileAirspaceCrossings(wrappedPath, profileTfrVolumes(wrapped, wrappedPath)).length, 1);
  const crossings = profileAirspaceCrossings(paths, [
    { ...volumes[0]!, id: 'B', kind: 'B', floor: { reference: 'MSL', value: 1000, label: '1000 ft MSL' } },
    { ...volumes[0]!, id: 'C', kind: 'C' }, { ...volumes[0]!, id: 'MOA', kind: 'SUA' }, ...volumes,
  ]);
  const terrain: TerrainProfile = { sourceKey: 'test', halfWidthNm: 4, bins: [{ pathId: 'route', startNm: 0, endNm: 100,
    elevationFt: 8000, complete: true, inner50: { elevationFt: 5000, complete: true }, inner25: { elevationFt: 2000, complete: true },
    centerline: { elevationFt: 1000, complete: true } }] };
  const resolved = profileAirspaceSlices(crossings, terrain, 0);
  assert.equal(resolved.unresolved, 1);
  const tfr = resolved.slices.find(s => s.volume.id === 'TFR:6/1234:1')!;
  assert.equal(tfr.startNm, 20); assert.equal(tfr.endNm, 80);
  assert.equal(tfr.floorFt, 1500); assert.equal(tfr.ceilingFt, 18000); assert.equal(tfr.approximate, true);
  const composed = profileAirspacePrecedence(resolved.slices);
  assert.deepEqual(profileAirspaceAt(composed, 50, 2000).sort(), ['B', 'MOA', 'TFR:6/1234:1']);
  assert.equal(profileAirspaceSlices(crossings.filter(c => c.volume.kind === 'TFR'), undefined, 0).unresolved, 2);
});
