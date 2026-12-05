import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isNotamRecord, isNotamSourceIssue, type NotamRecord, type NotamSourceIssue } from '@zlayer/contracts';
import capture from './fixtures/notams-change-type-2026-12-02.json';
import native from './fixtures/notams-state-2026-10-16.json';
import international from './fixtures/notams-rkti-2026-10-11.json';
import utf8 from './fixtures/notams-utf8-2026-11-30.json';
import intervals from './fixtures/notams-local-interval-2026-11-24.json';
import { aixm } from './fixtures/notams';
import { permutations, batchPartitions } from './helpers/permutations';
import { recordWithRevision, createNotamXmlParser } from '../tools/info-server/notams/normalize';
import { compareNotamContent, resolveNotamRevision } from '../tools/info-server/notams/revision';
import { collectNotamRecords, rebaseNotamRecords } from '../tools/info-server/notams/collection';
import { NotamStore } from '../tools/info-server/notams/store';
import { createInfoServer } from '../tools/info-server/server';

const record = (value: unknown): NotamRecord => { assert.ok(isNotamRecord(value)); return value; };
const issues = capture.issues.map((value): NotamSourceIssue => { assert.ok(isNotamSourceIssue(value)); return value; });
const changed = (source: NotamRecord, patch: Partial<NotamRecord>) => {
  const { revision: _revision, ...facts } = source; return recordWithRevision({ ...facts, ...patch });
};
function* deliveries(variants: NotamRecord[]) {
  for (const order of permutations(variants)) for (const batches of batchPartitions(order)) {
    let collection: ReturnType<typeof collectNotamRecords> = { records: [] };
    for (const batch of batches) collection = collectNotamRecords(collection, batch);
    yield collection;
  }
}

test('captured FDC omissions compose with year and body evidence through XML, every order, batches and rebase', () => {
  for (const issue of issues) {
    const original = JSON.stringify(issue);
    const parsed: NotamRecord[] = [];
    for (const source of issue.variants) {
      const parser = createNotamXmlParser(value => parsed.push(value), { count: 1, snapshotAt: capture.checkedAt });
      const xml = aixm(source);
      for (let i = 0; i < xml.length; i += 37) parser.write(xml.slice(i, i + 37));
      parser.finish();
    }
    for (const variants of [issue.variants, parsed]) {
      const comparison = compareNotamContent(variants[0]!, variants[1]!);
      assert.deepEqual(comparison.fields, []);
      assert.ok(comparison.evidence.includes('source-year-omission'));
      assert.ok(comparison.evidence.includes('source-change-type-omission'));
      assert.equal(comparison.text.proof, 'local-notice');
      for (const result of deliveries(variants)) {
        assert.equal(result.issues?.length ?? 0, 0); assert.equal(result.records.length, 1);
        const resolved = record(result.records[0]);
        assert.equal(resolved.changeType, 'N'); assert.deepEqual(resolved.sourceChangeTypes, ['', 'N']);
        assert.equal(resolved.year, '2026'); assert.deepEqual(resolved.sourceYears, ['', '2026']);
        assert.equal(resolved.endKind, 'estimated'); assert.equal(resolved.updatedAt, variants[0]!.updatedAt);
        assert.ok(variants.some(value => value.text === resolved.text));
        for (const t of variants.flatMap(value => value.translations))
          assert.ok(resolved.translations.some(retained => retained.type === t.type && retained.text === t.text));
        assert.equal(collectNotamRecords(result, [...variants, ...variants]), result);
        assert.equal(rebaseNotamRecords(result, [variants[0]!], capture.checkedAt).issues?.length ?? 0, 0);
      }
    }
    assert.equal(JSON.stringify(issue), original, 'raw observations are immutable');
  }
});

// Invented omissions of independently captured native and ICAO source profiles.
const intl = record(international.issues[0]!.variants[0]);
const profiles = [record(native.issues[1]!.variants[0]), changed(issues[0]!.variants[1]!, { changeType: 'N' }),
  intl, changed(intl, { classification: 'MIL' })];
test('type and year omissions bind together across native and ICAO profiles, including sparse repeats', () => {
  for (const full of profiles) for (const year of ['', full.year]) {
    const missing = changed(full, { changeType: '', year });
    const sparse = changed(missing, { translations: [] });
    for (const result of deliveries([full, missing, sparse])) {
      assert.equal(result.issues?.length ?? 0, 0); assert.equal(result.records.length, 1);
      const resolved = record(result.records[0]);
      assert.equal(resolved.changeType, 'N'); assert.deepEqual(resolved.sourceChangeTypes, ['', 'N']);
      assert.equal(resolved.year, full.year);
      assert.equal(collectNotamRecords(result, [sparse, missing, full]), result);
    }
    for (const sourceChangeTypes of [[], ['N'], ['', ''], ['N', 'N'], ['', 'R'], ['', 'N', 'R']])
      assert.equal(isNotamRecord({ ...full, sourceChangeTypes }), false);
    assert.equal(isNotamRecord({ ...missing, sourceChangeTypes: ['', 'N'] }), false);
    const withoutEvidence = [full, missing].map(value => changed(value, { translations: [] }));
    assert.equal(resolveNotamRevision(withoutEvidence).kind, 'unresolved');
    const bothMissing = resolveNotamRevision([missing, sparse]);
    if (bothMissing.kind === 'resolved') assert.equal(bothMissing.record.changeType, '', 'no type is inferred from text alone');
  }
});

test('supplied type, reference, identity and operational contradictions survive third observations and sparse repeats', () => {
  for (const full of profiles) {
    const missing = changed(full, { changeType: '', year: '' });
    const contrary: Partial<NotamRecord>[] = [
      { changeType: 'R' }, { changeType: 'C', lifecycle: 'cancellation' }, { changeType: 'UNKNOWN', lifecycle: 'unknown' },
      { referred: { series: 'A', number: '1234', year: '2026' } }, { year: '2025' }, { number: '99999' },
      { text: `${full.text} EXC EMERGENCY` }, { schedule: 'DLY 0000-0100' }, { locations: ['ZZZ'] },
      { startsAt: full.startsAt! + 60_000, effectiveStart: new Date(full.startsAt! + 60_000).toISOString() },
      { translations: [...full.translations, { type: 'OTHER:ICAO', text: 'A1234/26 NOTAMR A1233/26' }] },
      { translations: [...full.translations, { type: 'OTHER:ICAO', text: 'A1234/26 NOTAMC A1233/26' }] },
    ];
    for (const patch of contrary) for (const result of deliveries([full, missing, changed(full, patch)])) {
      assert.equal(result.records.length, 0, JSON.stringify(patch)); assert.equal(result.issues?.length, 1);
      assert.equal(collectNotamRecords(result, [full, missing]).issues?.length, 1);
      assert.equal(rebaseNotamRecords(result, [full], full.updatedAt).issues?.length, 1);
    }
    for (const changeType of ['R', 'C']) {
      const supplied = changed(full, { changeType, lifecycle: changeType === 'C' ? 'cancellation' : 'active' });
      assert.equal(resolveNotamRevision([supplied, changed(supplied, { changeType: '' })]).kind, 'unresolved',
        'this rule grants no replacement or NOTAMC omission authority');
    }
    const newer = changed(missing, { updatedAt: full.updatedAt + 1, sourceUpdatedAt: new Date(full.updatedAt + 1).toISOString() });
    const replacement = resolveNotamRevision([full, newer]); assert.equal(replacement.kind, 'resolved');
    if (replacement.kind === 'resolved') {
      assert.equal(replacement.record.changeType, ''); assert.equal(replacement.record.year, '');
      assert.equal(replacement.record.sourceChangeTypes, undefined, 'identity evidence cannot cross source revisions');
    }
  }
});

test('retained type evidence survives original-ID cancellation without granting authority to a terse or invalid event', () => {
  for (const full of profiles) {
    const missing = changed(full, { changeType: '', year: '' });
    const cancelled = changed(missing, { lifecycle: 'cancelled', canceledAt: full.sourceUpdatedAt });
    for (const result of deliveries([full, missing, cancelled])) {
      assert.equal(result.issues?.length ?? 0, 0);
      const resolved = record(result.records[0]); assert.equal(resolved.lifecycle, 'cancelled');
      assert.equal(resolved.changeType, 'N'); assert.deepEqual(resolved.sourceChangeTypes, ['', 'N']);
      const terse = changed(cancelled, { text: 'CANCELLED', translations: [] });
      const repeated = collectNotamRecords(result, [terse, missing, full]);
      assert.equal(repeated.issues?.length ?? 0, 0); assert.equal(repeated.records[0]!.lifecycle, 'cancelled');
      assert.deepEqual(repeated.records[0]!.sourceChangeTypes, ['', 'N']);
    }
    const noWitness = [changed(full, { translations: [] }), changed(cancelled, { text: 'CANCELLED', translations: [] })];
    assert.equal(resolveNotamRevision(noWitness).kind, 'unresolved', 'a cancellation timestamp alone cannot establish N');
    for (const canceledAt of ['', 'INVALID', new Date(full.updatedAt - 1).toISOString()])
      assert.equal(resolveNotamRevision([full, changed(cancelled, { canceledAt })]).kind, 'unresolved');
    const knownCancelled = changed(full, { lifecycle: 'cancelled', canceledAt: full.sourceUpdatedAt });
    for (const patch of [
      { referred: { series: 'A', number: '1234', year: '2026' } },
      { translations: [...full.translations, { type: 'OTHER:ICAO', text: 'A1234/26 NOTAMR A1233/26' }] },
    ]) for (const result of deliveries([knownCancelled, cancelled, changed(full, patch)]))
      assert.equal(result.issues?.length, 1, 'inactive merging cannot discard a contrary type before the omission arrives');
    const renderedCancellation = changed(cancelled, { text: 'A1234/26 NOTAMC A1233/26 A) KTST', translations: [],
      referred: { series: 'A', number: '1233', year: '2026' } });
    for (const result of deliveries([full, missing, renderedCancellation])) {
      assert.equal(result.issues?.length ?? 0, 0, 'a positive original-ID cancellation owns its tombstone presentation');
      assert.equal(result.records[0]!.lifecycle, 'cancelled'); assert.equal(result.records[0]!.changeType, 'N');
      assert.deepEqual(result.records[0]!.sourceChangeTypes, ['', 'N']);
    }
    for (const result of deliveries([knownCancelled, cancelled, changed(knownCancelled, { changeType: 'R' })]))
      assert.equal(result.issues?.length, 1, 'cancellation presentation cannot waive a supplied structured type conflict');
  }
});

test('type omissions compose with captured encoding and terminal-interval omissions', () => {
  for (const issue of [...utf8.issues, ...intervals.issues]) {
    const variants = issue.variants.map((value, index) => index ? record(value) : changed(record(value), { changeType: '' }));
    for (const result of deliveries(variants)) {
      assert.equal(result.issues?.length ?? 0, 0); assert.equal(result.records.length, 1);
      assert.deepEqual(result.records[0]!.sourceChangeTypes, ['', 'N']);
      assert.equal(collectNotamRecords(result, variants), result);
    }
  }
});

for (const incompleteEvidence of [false, true])
test(`authenticated restore resolves the cohort without source requests (incomplete evidence: ${incompleteEvidence})`, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'notam-change-type-')), state = join(directory, 'production');
  const at = capture.checkedAt, store = new NotamStore(state, 'production', () => at);
  const source = issues[0]!;
  const uncertain = (incompleteEvidence ? ['truncated', 'unscoped'] : []).map((kind, i) => {
    const id = `999999999999999${i}`;
    const scope = kind === 'unscoped' ? { locations: [], icaoLocations: [] } : {};
    return { ...source, ...scope, id, variants: source.variants.map(value => changed(value, { id, sourceId: `NMS_ID_${id}`, ...scope })),
      variantsTruncated: kind === 'truncated', unscoped: kind === 'unscoped' };
  });
  const clocks = { checkedAt: at, watermark: at, fullSyncAt: at - 3600_000, baselineAt: at - 7200_000 };
  await store.restore(); await store.admission.reserve('bulk');
  await store.publish({ schemaVersion: 2, environment: 'production', records: [], issues: [...issues, ...uncertain], complete: true, ...clocks });
  const budget = await readFile(join(state, 'budget.json')); await store.close();
  let requests = 0;
  try {
    for (let restart = 0; restart < 2; restart++) {
      const app = await createInfoServer({ directory: join(directory, 'weather'), startUpdates: false, now: () => at,
        notams: { enabled: true, environment: 'production', directory, credentials: { clientId: 'fixture', clientSecret: 'fixture' } },
        fetch: async () => { requests++; throw Error('Source forbidden'); } });
      try {
        await app.notams.restore();
        await new Promise<void>(resolve => app.server.listen(0, '127.0.0.1', resolve));
        const address = app.server.address(); assert.ok(address && typeof address !== 'string');
        const origin = `http://127.0.0.1:${address.port}`;
        for (const issue of issues) for (const selector of [`faaId=${issue.locations[0]}`, `icaoId=${issue.icaoLocations[0]}`]) {
          const response = await fetch(`${origin}/api/notams/airports?${selector}`); assert.equal(response.status, 200);
          const snapshot = await response.json();
          const resolved = record(snapshot.records.find((value: NotamRecord) => value.id === issue.id));
          assert.deepEqual(resolved.sourceChangeTypes, ['', 'N']);
          assert.equal(snapshot.issues.some((value: { id: string }) => value.id === issue.id), false);
          assert.equal(snapshot.contentCoverage, incompleteEvidence ? 'incomplete' : 'complete',
            'unscoped unresolved evidence still qualifies every query');
          for (const key of ['checkedAt', 'watermark', 'fullSyncAt'] as const) assert.equal(snapshot.feed[key], clocks[key]);
        }
        const health = await (await fetch(origin + '/api/weather/healthz')).json();
        assert.equal(health.notamSourceIssues.total, uncertain.length); assert.equal(health.notams.blockingRecords, uncertain.length);
        assert.equal(health.notams.state, incompleteEvidence ? 'degraded' : 'ready');
        assert.equal(health.readiness.problems.some((p: { product: string }) => p.product === 'notams'), incompleteEvidence);
        assert.ok(health.notamSourceIssues.samples.every((value: { id: string }) => uncertain.some(issue => issue.id === value.id)));
      } finally { await app.close(); }
      const manifest = JSON.parse(await readFile(join(state, 'current.json'), 'utf8'));
      for (const key of ['checkedAt', 'watermark', 'fullSyncAt', 'baselineAt'] as const) assert.equal(manifest[key], clocks[key]);
    }
    assert.equal(requests, 0); assert.deepEqual(await readFile(join(state, 'budget.json')), budget);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
