import assert from 'node:assert/strict';
import test from 'node:test';
import { isNotamSourceIssue, type NotamRecord } from '@zlayer/contracts';
import fixture from './fixtures/notams-ewr-designator-2026-10-22.json';
import lists from './fixtures/notams-ind-list-spacing-2026-12-15.json';
import { aixm } from './fixtures/notams';
import { permutations, batchPartitions } from './helpers/permutations';
import { createNotamXmlParser, recordWithRevision } from '../tools/info-server/notams/normalize';
import { resolveNotamRevision, compareNotamContent } from '../tools/info-server/notams/revision';
import { collectNotamRecords, rebaseNotamRecords } from '../tools/info-server/notams/collection';
import { surfaceDesignatorEvidence } from '../src/layers/notams/notice-designators';

const issue = fixture.issues[0]!; assert.ok(isNotamSourceIssue(issue));
const [spaced, compact] = issue.variants as [NotamRecord, NotamRecord];
const changed = (r: NotamRecord, patch: Partial<NotamRecord>) => {
  const { revision: _revision, ...facts } = r; return recordWithRevision({ ...facts, ...patch });
};
const textChanged = (r: NotamRecord, before: string, after: string) => changed(r, {
  text: r.text.replaceAll(before, after), translations: r.translations.map(t => ({ ...t, text: t.text.replaceAll(before, after) })),
});

for (const captured of [fixture, lists]) test(`captured ${captured.issues[0]!.locations[0]} designator spacing resolves in XML and stored forms, retaining all originals`, () => {
  const issue = captured.issues[0]!; assert.ok(isNotamSourceIssue(issue));
  const [spaced, compact] = issue.variants as [NotamRecord, NotamRecord];
  const parsed: NotamRecord[] = [];
  for (const r of issue.variants) {
    const parser = createNotamXmlParser(r => parsed.push(r), { count: 1, snapshotAt: captured.checkedAt });
    parser.write(aixm(r)); parser.finish();
  }
  for (const variants of [issue.variants, parsed]) for (const order of permutations(variants)) {
    const saved = structuredClone(order), decision = resolveNotamRevision(order);
    assert.equal(decision.kind, 'resolved');
    if (decision.kind === 'resolved') {
      assert.ok(decision.proofs.includes('surface-designator-spacing'));
      if (captured === fixture) assert.ok(decision.proofs.includes('source-year-omission'));
      assert.equal(decision.record.text, captured === fixture ? compact.text : spaced.text); assert.equal(decision.record.year, '2026');
      assert.equal(decision.record.updatedAt, spaced.updatedAt); assert.equal(decision.record.endsAt, spaced.endsAt);
      for (const t of variants.flatMap(r => r.translations)) assert.ok(decision.record.translations.some(v => v.type === t.type && v.text === t.text));
      assert.equal(collectNotamRecords({ records: [decision.record] }, order).issues?.length ?? 0, 0);
    }
    assert.deepEqual(order, saved);
  }
});

test('taxiway closure lists preserve identifiers, order, separators and every surrounding qualifier', () => {
  const issue = lists.issues[0]!; assert.ok(isNotamSourceIssue(issue));
  const [spaced, compact] = issue.variants as [NotamRecord, NotamRecord];
  for (const body of ['TWY A,BB7 CLSD', 'APRON EAST RAMP TXL C2,DD42,Z99 CLSD']) {
    const a = textChanged(spaced, spaced.text, body.replaceAll(',', ', '));
    const b = textChanged(compact, compact.text, body);
    for (const order of permutations([a, b])) assert.equal(resolveNotamRevision(order).kind, 'resolved', body);
  }
  const contrary = [
    'TWY C2,C7,C8,C10 CLSD', 'TWY C2,C8,C7,C9 CLSD', 'TWY C2,C7,C9 CLSD',
    'TWY C2-C9 CLSD', 'TWY C2 C7,C8,C9 CLSD', 'TWY C2,C7,C8,C9 CLSD EXC EMERG',
  ].map(body => textChanged(compact, compact.text, body));
  contrary.push(changed(spaced, { translations: spaced.translations.map(t => t.type === 'OTHER:ICAO'
    ? { ...t, text: t.text.replace('QMXLC', 'QMXLT') } : t) }));
  for (const negative of contrary) for (const order of permutations([spaced, compact, negative])) for (const batches of batchPartitions(order)) {
    let state: ReturnType<typeof collectNotamRecords> = { records: [] };
    for (const batch of batches) state = collectNotamRecords(state, batch);
    assert.equal(state.records.length, 0); assert.equal(state.issues?.length, 1);
    assert.equal(collectNotamRecords(state, [spaced, compact]).issues?.length, 1);
    assert.equal(rebaseNotamRecords(state, [compact], lists.checkedAt).issues?.length, 1);
  }
  for (const body of ['TWY A 1,B CLSD', 'TWY 1,2 CLSD', 'RWY 01,02 CLSD', 'TWY A,B UNKNOWN',
    'TWY A CLSD 100,200FT', `TWY ${Array.from({ length: 33 }, (_, i) => `A${i + 1}`).join(',')} CLSD`]) {
    const a = textChanged(spaced, spaced.text, body.replaceAll(',', ', '));
    const b = textChanged(compact, compact.text, body);
    assert.equal(resolveNotamRevision([a, b]).kind, 'unresolved', body);
  }
});

test('identifier slots are independent of airport, designator and other exact wording', () => {
  for (const word of ['TXL', 'TWY']) for (const id of ['B7', 'DD42', 'Z99']) for (const boundary of ['CLSD', 'WEST OF TXL F3 CLSD', 'BTN TWY D AND RWY 01 CLSD']) {
    const body = `${word === 'TXL' ? 'APRON TEST RAMP ' : ''}${word} ${id} ${boundary}`;
    const before = textChanged(spaced, spaced.text, body.replace(id, id.replace(/(\D+)(\d+)/, '$1 $2')));
    const after = textChanged(compact, compact.text, body);
    for (const order of permutations([before, after])) assert.equal(resolveNotamRevision(order).kind, 'resolved');
  }
});

test('designator equivalence preserves third contradictions through all orders, batches and rebasing', () => {
  const negative = [
    textChanged(compact, 'TXL A12', 'TXL A13'), textChanged(compact, 'WEST OF', 'EAST OF'),
    textChanged(compact, 'TXL F3', 'TXL F4'), textChanged(compact, 'CLSD', 'CLSD EXC EMERG'),
    textChanged(compact, 'CLSD', 'OPN'), textChanged(compact, 'TERMINAL A', 'TERMINAL B'),
    changed(compact, { endsAt: compact.endsAt! + 60_000, effectiveEnd: '202610221301' }),
    changed(compact, { lifecycle: 'unknown' }),
    changed(compact, { translations: [...compact.translations, { type: 'OTHER:UNKNOWN', text: compact.text }] }),
    changed(compact, { translations: compact.translations.map(t => t.type === 'OTHER:ICAO' ? { ...t, text: t.text.replace('QMNLC', 'QMNXX') } : t) }),
  ];
  const independent = changed(spaced, { id: '6692331137640167', sourceId: 'NMS_ID_6692331137640167' });
  for (const contrary of negative) for (const order of permutations([spaced, compact, contrary])) for (const batches of batchPartitions(order)) {
    let state: ReturnType<typeof collectNotamRecords> = { records: [independent] };
    for (const batch of batches) state = collectNotamRecords(state, batch);
    assert.equal(state.issues?.length, 1); assert.deepEqual(state.records, [independent]);
    assert.equal(collectNotamRecords(state, [spaced, compact]).issues?.length, 1);
    assert.equal(rebaseNotamRecords(state, [compact, independent], fixture.checkedAt).issues?.length, 1);
  }
});

test('unknown boundaries, distances, lists, other identifiers and incomplete witnesses cannot authorize joining', () => {
  for (const [a, b] of [
    ['TXL A 12FT WEST', 'TXL A12FT WEST'], ['TXL A 12 FT WEST', 'TXL A12 FT WEST'],
    ['TXL A, 12 WEST', 'TXL A12 WEST'], ['TXL A 12, WEST', 'TXL A12, WEST'],
    ['TXL A 12 AND', 'TXL A12 AND'], ['TXL A 012 WEST', 'TXL A012 WEST'],
    ['TXL ABC 12 WEST', 'TXL ABC12 WEST'], ['TXL A 123 WEST', 'TXL A123 WEST'],
    ['RWY A 12 WEST', 'RWY A12 WEST'], ['GATE A 12 WEST', 'GATE A12 WEST'],
    ['TXL A 12 UNKNOWN', 'TXL A12 UNKNOWN'],
  ] as const) {
    const before = textChanged(spaced, 'TXL A 12 WEST', a), after = textChanged(compact, 'TXL A12 WEST', b);
    assert.equal(resolveNotamRevision([before, after]).kind, 'unresolved', a);
  }
  for (const patch of [
    { classification: 'INTL' }, { changeType: 'R' }, { translations: [] },
    { translations: spaced.translations.map(t => ({ ...t, text: t.text.replace('!EWR', '!XXX') })) },
    { translations: spaced.translations.map(t => ({ ...t, text: t.text.replace('2610220100', '2610220101') })) },
  ] as Partial<NotamRecord>[]) {
    assert.equal(surfaceDesignatorEvidence([changed(spaced, patch), compact]), undefined);
  }
  assert.equal(resolveNotamRevision([changed(spaced, { translations: [] }), compact]).kind, 'unresolved');
  assert.equal(collectNotamRecords({ records: [], issues: [{ ...issue, variantsTruncated: true }] }, [spaced, compact]).issues?.length, 1);
  const overflow = changed(compact, { translations: [...compact.translations, ...Array.from({ length: 6 }, (_, i) => ({
    ...compact.translations[0]!, text: compact.translations[0]!.text + ' '.repeat(i + 1),
  }))] });
  const result = resolveNotamRevision([spaced, overflow]);
  assert.equal(result.kind, 'unresolved'); if (result.kind === 'unresolved') assert.equal(result.reason, 'representation-limit');
  assert.deepEqual(compareNotamContent(spaced, compact).fields, []);
});
