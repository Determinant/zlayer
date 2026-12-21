import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { decodeTfrSnapshot, encodeTfrSnapshot, isTfrSnapshot, TFR_DETAIL_REFRESH_MS, type TfrSnapshot } from '@zlayer/contracts';
import { createLayerStore } from '../src/core/layers/store';
import { tfrFeatures } from '../src/layers/notams/tfr-map';
import { createTfrDisplayStore, selectedTfrAreas, tfrReviewNotices } from '../src/layers/notams/tfr-selection';
import { parseTfrDetail, parseTfrIndex } from '../tools/info-server/notams/tfr-normalize';
import { createTfrService } from '../tools/info-server/notams/tfr-service';
import fixture from './fixtures/tfr-no-graphic.json' with { type: 'json' };
import corpus from './fixtures/tfrs.json' with { type: 'json' };

const now = Date.parse('2026-12-20T22:30Z');
const original = corpus.cases.find(c => c.index.notam_id === fixture.index.notam_id)!;
const entry = parseTfrIndex([fixture.index])[0]!;
const stateFor = (xml = fixture.xml) => {
  const notice = { ...parseTfrDetail(xml, entry), detailCheckedAt: now };
  const snapshot: TfrSnapshot = { schemaVersion: 1, source: 'FAA-TFR', checkedAt: now, notices: [notice] };
  return { snapshot, now, loading: false };
};

test('McGregor text recovers the original ten FAA vertices and altitude after the graphic disappeared', () => {
  const prior = parseTfrDetail(original.xml, parseTfrIndex([original.index])[0]!);
  const state = stateFor(), notice = state.snapshot.notices[0]!, area = notice.areas[0]!;
  assert.equal(notice.text, prior.text.replace(/\s+/g, ' '));
  assert.equal(notice.modifiedAt, prior.modifiedAt);
  assert.equal(notice.noGraphic, true);
  assert.equal(area.geometry, null, 'old clients still see an unmapped notice');
  assert.equal(area.upper, '2000 ft AGL');
  const vertices = area.textGeometry!.coordinates[0]!;
  assert.equal(vertices.length, 11);
  assert.deepEqual(vertices[0], vertices.at(-1));
  const rounded = (points: number[][]) => points.map(p => p.map(v => v.toFixed(8))).sort();
  assert.deepEqual(rounded(vertices), rounded(prior.areas[0]!.geometry!.coordinates[0]!));
  assert.deepEqual(tfrReviewNotices(state), []);
  assert.equal(tfrFeatures(state).features[0]!.geometry, area.textGeometry);
  assert.equal(selectedTfrAreas(state, [{ noticeId: notice.id, areaId: area.id }])[0]!.area, area);
  const profile = createTfrDisplayStore(createLayerStore(state)).getSnapshot().areas[0]!;
  assert.equal(profile.fromText, true);
  assert.equal(profile.geometry, area.textGeometry);
  assert.equal(profile.ceiling?.value, 2000);
  assert.equal(profile.ceiling?.reference, 'AGL');
  assert.deepEqual(tfrFeatures({ ...state, now: notice.endsAt! }).features, []);
  const wire = JSON.parse(JSON.stringify(encodeTfrSnapshot(state.snapshot)));
  assert.ok(isTfrSnapshot(wire));
  assert.deepEqual(decodeTfrSnapshot(wire), state.snapshot);
  for (const change of [{ geometry: area.textGeometry }, { textGeometry: null }, { boundaryUnsupported: true },
    { textGeometry: { type: 'Polygon', coordinates: [vertices.slice(1)] } }, { windows: null }, { upper: 'SFC' }]) {
    const bad = structuredClone(state.snapshot);
    Object.assign(bad.notices[0]!.areas[0]!, change);
    assert.equal(isTfrSnapshot(bad), false);
  }
  delete notice.noGraphic;
  assert.equal(isTfrSnapshot(state.snapshot), false);
});

test('an unsplit security prohibition also accepts explicit vertices without radial annotations', () => {
  const usns = '!FDC 6/0543 ZFW TX..AIRSPACE SAMPLE, TX..TEMPORARY FLIGHT RESTRICTIONS. ' +
    'PURSUANT TO 14 CFR 99.7, SPECIAL SECURITY INSTRUCTIONS, ALL ACFT FLT OPS ARE PROHIBITED: WI AN AREA DEFINED AS ' +
    '310000N0970000W TO 310030N0970100W TO\n310030N0970000W TO THE POINT OF ORIGIN SFC-3200FT MSL ' +
    'EFFECTIVE IMMEDIATELY UNTIL 2701010559 UTC. 2601051617-2701010559';
  const state = stateFor(fixture.xml.replace(/<txtDescrUSNS>.*?<\/txtDescrUSNS>/, '<txtDescrUSNS>' + usns + '</txtDescrUSNS>'));
  const area = state.snapshot.notices[0]!.areas[0]!;
  assert.equal(area.upper, '3200 ft MSL');
  assert.equal(area.textGeometry!.coordinates[0]!.length, 4);
});

test('no invented TFR from partial envelopes, ambiguous spatial or timing instructions, or unsupported XML shapes', () => {
  for (const [from, to] of [
    ['!FDC 6/0543 ZFW PART 2', '!FDC 6/0544 ZFW PART 2'], ['ZFW PART 3', 'ZDC PART 3'],
    ['END PART 1 OF 4', 'END PART 2 OF 4'], ['2601051617-2701010559 END PART 2', '2601051617-2701010558 END PART 2'],
    ['312451N0972859W', '312460N0972859W'], ['312451N0972859W', '312458N0972850W'],
    ['312451N0972859W', '312517N0972653W'], ['THE POINT OF ORIGIN', 'THE BORDER'],
    ['TO 312458N', 'THENCE CLOCKWISE TO 312458N'], ['SFC-2000FT', 'SFC-0FT'],
    ['AGL EFFECTIVE', 'AGL EXCLUDING AIRPORT AIRSPACE EFFECTIVE'], ['2701010559 UTC', '2701010500 UTC'],
    ['EXC AS SPECIFIED', 'ONLY THAT PORTION EAST OF HIGHWAY 1. EXC AS SPECIFIED'],
    ['ACFT OPS NECESSITATED', 'WI AN AREA DEFINED AS 300000N0970000W. ACFT OPS NECESSITATED'],
    ['ACFT OPS NECESSITATED', 'DLY 0800-1300. ACFT OPS NECESSITATED'],
    ['<valDistVerUpper>0', '<valDistVerUpper>3000'], ['<codeDailyOper>false', '<codeDailyOper>true'],
    ['<isScheduledTfrArea>FALSE', '<isScheduledTfrArea>TRUE'], ['<InstructionsGroup />', '<abdMergedArea/>'],
    ['<InstructionsGroup />', '<aseShapes/>'], ['<InstructionsGroup />', '<Aac/>'],
  ] as const) {
    const xml = fixture.xml.replace(from, to);
    assert.notEqual(xml, fixture.xml, from);
    const state = stateFor(xml);
    assert.deepEqual(tfrFeatures(state).features, [], from);
    assert.equal(tfrReviewNotices(state).length, 1);
  }
  const advertised = parseTfrIndex([original.index])[0]!;
  assert.equal(parseTfrDetail(fixture.xml, advertised).areas[0]!.textGeometry, undefined);
  const unsupported = stateFor(fixture.xml.replace('<InstructionsGroup />', '<aseShapes/>'));
  assert.deepEqual(tfrReviewNotices(unsupported)[0]!.reasons, ['FAA boundary could not be drawn']);
  assert.equal(tfrReviewNotices(unsupported)[0]!.unmappedOnly, false);
});

test('only fresh explicit no-graphic notices with no further uncertainty leave the review count', () => {
  const state = stateFor(fixture.xml.replace('THE POINT OF ORIGIN', 'THE BORDER'));
  const notice = state.snapshot.notices[0]!;
  const store = createLayerStore(state), display = createTfrDisplayStore(store);
  assert.equal(tfrReviewNotices(state)[0]!.unmappedOnly, true);
  assert.equal(display.getSnapshot().unmappedCount, 1);
  assert.equal(display.getSnapshot().reviewCount, 0);
  store.publish({ ...state, now: now + TFR_DETAIL_REFRESH_MS });
  assert.equal(display.getSnapshot().unmappedCount, 0);
  assert.equal(display.getSnapshot().reviewCount, 1);
  state.snapshot.error = 'incomplete-details';
  state.snapshot.issues = [{ ...entry, reason: 'detail-unavailable', retainedCheckedAt: now }];
  assert.equal(tfrReviewNotices(state)[0]!.unmappedOnly, false);
  delete state.snapshot.issues;
  delete notice.noGraphic;
  assert.deepEqual(tfrReviewNotices(state)[0]!.reasons, ['Boundary unavailable']);
});

test('graphic loss and return at the same FAA modification time force rechecks and preserve provenance across restart', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'tfr-graphic-'));
  let time = now, graphic = true, reads = 0;
  const options = { directory, signal: new AbortController().signal, now: () => time,
    wait: async (ms: number) => { time += ms; }, fetch: async (input: string | URL | Request) => {
      const data = graphic ? original : fixture;
      if (String(input).endsWith('getTfrList')) return Response.json([data.index]);
      reads++;
      return new Response(data.xml);
    } };
  let service = createTfrService(options);
  t.after(async () => { await service.close(); await rm(directory, { recursive: true, force: true }); });
  await service.restore(); await service.refresh();
  assert.ok(service.read()!.notices[0]!.areas[0]!.geometry);
  graphic = false; time = service.status.nextAttemptAt; await service.refresh();
  const saved = service.read()!;
  assert.equal(reads, 2);
  assert.ok(saved.notices[0]!.areas[0]!.textGeometry);
  await service.close(); service = createTfrService(options); await service.restore();
  assert.deepEqual(service.read(), saved);
  graphic = true; time = service.status.nextAttemptAt; await service.refresh();
  assert.equal(reads, 3);
  const restored = service.read()!.notices[0]!;
  assert.ok(restored.areas[0]!.geometry);
  assert.equal(restored.noGraphic, undefined);
  assert.equal(restored.areas[0]!.textGeometry, undefined);
});
