import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { isTfrSnapshot, TFR_DETAIL_REFRESH_MS, TFR_STALE_MS, type TfrSnapshot, type TfrValidityConflict } from '@zlayer/contracts';
import { parseTfrDetail, TfrValidityError } from '../tools/info-server/notams/tfr-normalize';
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
