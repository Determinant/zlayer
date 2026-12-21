import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { decodeTfrSnapshot, encodeTfrSnapshot, isTfrSnapshot, TFR_DETAIL_REFRESH_MS, TFR_STALE_MS,
  type TfrSnapshot, type TfrValidityConflict } from '@zlayer/contracts';
import { parseTfrDetail, TfrValidityError } from '../tools/info-server/notams/tfr-normalize';
import { parseTfrState, serializeTfrState } from '../tools/info-server/notams/tfr-state';
import { tfrNextChange, tfrSourceConflictsOnly } from '../src/layers/notams/tfr-time';
import { tfrReviewNotices } from '../src/layers/notams/tfr-selection';
import { tfrFeatures } from '../src/layers/notams/tfr-map';
import fixture from './fixtures/tfr-validity-conflict.json' with { type: 'json' };

const NOW = Date.parse('2026-12-15T12:00Z');
const evidence: TfrValidityConflict = { ...fixture.conflict, checkedAt: NOW };
const snapshot = (): TfrSnapshot => ({ schemaVersion: 1, source: 'FAA-TFR', checkedAt: NOW, notices: [], error: 'incomplete-details',
  issues: [{ ...fixture.index, reason: 'detail-invalid', retainedCheckedAt: null, validityConflict: { ...evidence } }] });

test('captured FAA XML/text contradiction preserves both windows without inventing activation or geometry', () => {
  assert.equal(createHash('sha256').update(fixture.xml).digest('hex'), fixture.sha256);
  assert.throws(() => parseTfrDetail(fixture.xml, fixture.index), error => {
    assert.ok(error instanceof TfrValidityError);
    const { checkedAt: _checkedAt, ...expected } = evidence;
    assert.deepEqual(error.evidence, expected);
    assert.match(error.evidence.text, /2612172400-2812172400$/);
    return true;
  });
  const saved = snapshot(); assert.ok(isTfrSnapshot(saved));
  const state = { snapshot: saved, now: NOW, loading: false };
  assert.deepEqual(tfrFeatures(state).features, []);
  assert.deepEqual(tfrReviewNotices(state)[0]!.reasons, ['FAA validity dates disagree', 'No retained detail']);
  for (const suffix of ['', '.']) {
    const corrected = parseTfrDetail(fixture.xml.replace('2612172400-2812172400', `2612170001-2812180001${suffix}`), fixture.index);
    assert.equal(corrected.startsAt, evidence.startsAt); assert.equal(corrected.endsAt, evidence.endsAt);
    const punctuated = snapshot(); punctuated.issues![0]!.validityConflict!.text += suffix;
    assert.ok(isTfrSnapshot(punctuated), 'FAA terminal punctuation does not change the validity footer');
  }
  for (const xml of [fixture.xml.replace('<noSeqNo>3083</noSeqNo>', '<noSeqNo>9999</noSeqNo>'),
    fixture.xml.replace('2026-12-17T00:01:00', '2026-13-17T00:01:00'),
    fixture.xml.replace('<TfrNot>', '<TfrNot/><TfrNot>'), fixture.xml.replace('2612172400-2812172400', 'MISSING')]) {
    assert.throws(() => parseTfrDetail(xml, fixture.index), error => error instanceof Error && !(error instanceof TfrValidityError));
  }
});

test('immediate wording cannot suppress an explicit TFR footer or mask a missing one', () => {
  const phrase = 'EFFECTIVE IMMEDIATELY UNTIL FURTHER NOTICE.';
  const replace = (footer: string) => fixture.xml.replace(evidence.rawValidity, phrase + ' ' + footer);
  assert.throws(() => parseTfrDetail(replace(evidence.rawValidity), fixture.index), TfrValidityError);
  assert.throws(() => parseTfrDetail(replace('MISSING'), fixture.index));
  assert.throws(() => parseTfrDetail(replace(''), fixture.index), 'a finite XML expiry contradicts indefinite validity');
});

test('only calendar-valid, ordered text windows qualify as TFR conflicts, including 2400 day boundaries', () => {
  for (const rawValidity of ['2613170000-2812170000', '2602290000-2812170000', '2612172401-2812170000',
    '2612172360-2812170000', '2612170000-2813320000', '2612172400-2612180000', '2612170000-2612162359']) {
    const xml = fixture.xml.replace(evidence.rawValidity, rawValidity);
    assert.throws(() => parseTfrDetail(xml, fixture.index), e => e instanceof Error && !(e instanceof TfrValidityError), rawValidity);
    const value = snapshot(), conflict = value.issues![0]!.validityConflict!;
    conflict.text = conflict.text.replace(conflict.rawValidity, rawValidity);
    conflict.rawValidity = rawValidity;
    assert.equal(isTfrSnapshot(value), false, rawValidity);
  }
  for (const footer of ['2802290000-2802292400', '2612172400-PERM'])
    assert.throws(() => parseTfrDetail(fixture.xml.replace(evidence.rawValidity, footer), fixture.index), TfrValidityError);
});

test('conflict evidence is bounded, internally consistent and optional for legacy schema-1 issues', () => {
  for (const change of [{ checkedAt: -1 }, { startsAt: evidence.endsAt }, { text: 'unrelated notice' },
    { text: 'x'.repeat(256 * 1024 + 1) }, { rawValidity: '2612170001-2812180001' }, { rawValidity: 'not a footer' }]) {
    const value = snapshot(); Object.assign(value.issues![0]!.validityConflict!, change);
    assert.equal(isTfrSnapshot(value), false, JSON.stringify(change).slice(0, 100));
  }
  const value = snapshot(); value.issues![0]!.reason = 'detail-unavailable';
  assert.equal(isTfrSnapshot(value), false);
  delete value.issues![0]!.validityConflict; assert.ok(isTfrSnapshot(value));
  delete value.error; assert.equal(isTfrSnapshot(value), false, 'old clients must qualify incomplete details');
});

test('schema-1 rechecks preserve every issue without qualifying a misleading subset on older readers', () => {
  const value = snapshot();
  assert.equal(encodeTfrSnapshot(value), value);
  const entry = { ...fixture.index, id: '6/9999' }, detailCheckedAt = NOW + 1000;
  value.notices.push({ ...entry, startsAt: NOW, endsAt: null, detailCheckedAt, text: 'retained', areas: [] });
  value.issues!.push({ ...entry, reason: 'detail-unavailable', retainedCheckedAt: detailCheckedAt });
  const document = encodeTfrSnapshot(value);
  assert.equal(document.issues, undefined);
  assert.equal(document.error, 'incomplete-details');
  assert.ok(isTfrSnapshot(document));
  assert.deepEqual(decodeTfrSnapshot(document), value);
  assert.equal(tfrSourceConflictsOnly(decodeTfrSnapshot(document), detailCheckedAt), false);
  assert.equal(isTfrSnapshot({ ...document, issues: [] }), false);
  assert.equal(isTfrSnapshot({ ...document, error: undefined }), false);
  assert.equal(isTfrSnapshot({ ...document, recheckIssues: [] }), false);
  assert.equal(isTfrSnapshot({ ...document, recheckIssues: [value.issues![0]] }), false);
  assert.equal(isTfrSnapshot({ ...document, recheckIssues: [{ ...value.issues![1], retainedCheckedAt: NOW + 2000 }] }), false);
  assert.equal(isTfrSnapshot({ ...document, recheckIssues: [...value.issues!, value.issues![1]] }), false);
  const disk = serializeTfrState(value), legacy = JSON.parse(disk);
  assert.ok(isTfrSnapshot(legacy));
  assert.equal(legacy.notices[0]!.detailCheckedAt, undefined);
  assert.deepEqual(legacy.issues, [value.issues![0], { ...value.issues![1], retainedCheckedAt: null }]);
  assert.deepEqual(parseTfrState(disk, detailCheckedAt), value);
  for (const retainedClocks of [null, [], { unknown: detailCheckedAt }, { [fixture.index.id]: detailCheckedAt },
    { [entry.id]: NOW }, { [entry.id]: NOW + 0.5 }, { [entry.id]: NOW + 31_000 }]) {
    assert.throws(() => parseTfrState(JSON.stringify({ ...legacy, retainedClocks }), NOW));
  }
  const next = { ...value, checkedAt: detailCheckedAt };
  assert.equal(encodeTfrSnapshot(next), next);
  assert.deepEqual(JSON.parse(serializeTfrState(next)), next);
});

test('only fresh conflicts qualify; stale, mixed, unknown and failed acquisitions still block', () => {
  assert.equal(tfrSourceConflictsOnly(snapshot(), NOW), true);
  assert.equal(tfrNextChange(snapshot(), NOW), NOW + TFR_DETAIL_REFRESH_MS);
  for (const change of [
    (v: TfrSnapshot) => { v.checkedAt -= TFR_STALE_MS; },
    (v: TfrSnapshot) => { v.checkedAt++; },
    (v: TfrSnapshot) => { v.error = 'refresh-failed'; },
    (v: TfrSnapshot) => { v.issues = []; },
    (v: TfrSnapshot) => { delete v.issues![0]!.validityConflict; },
    (v: TfrSnapshot) => { v.issues![0]!.validityConflict!.checkedAt -= TFR_DETAIL_REFRESH_MS; },
    (v: TfrSnapshot) => { v.issues![0]!.validityConflict!.checkedAt++; },
    (v: TfrSnapshot) => { v.issues!.push({ ...fixture.index, id: '6/9999', reason: 'detail-unavailable', retainedCheckedAt: null }); },
    (v: TfrSnapshot) => { v.notices.push({ ...fixture.index, id: '6/9999', startsAt: NOW, endsAt: null, text: '', areas: [] }); },
  ]) {
    const value = snapshot(); change(value);
    assert.equal(tfrSourceConflictsOnly(value, NOW), false);
  }
  const value = snapshot();
  value.notices.push({ ...fixture.index, detailCheckedAt: NOW - TFR_DETAIL_REFRESH_MS, startsAt: NOW, endsAt: null, text: 'Retained detail', areas: [] });
  value.issues![0]!.retainedCheckedAt = NOW - TFR_DETAIL_REFRESH_MS;
  assert.ok(isTfrSnapshot(value));
  assert.equal(tfrSourceConflictsOnly(value, NOW), true, 'explicitly retained detail is not treated as newly confirmed');
});
