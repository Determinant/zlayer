import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isNotamSourceIssue, type NotamRecord, type NotamSourceIssue } from '@zlayer/contracts';
import fixture from './fixtures/notams-local-interval-2026-11-24.json';
import { aixm } from './fixtures/notams';
import { fdcHeaderCases, localGrammarNotice } from './fixtures/notams-local-grammar';
import { permutations, batchPartitions } from './helpers/permutations';
import { localEvidence, sharedLocalEvidence } from '../src/layers/notams/notice-evidence';
import { collectNotamRecords, rebaseNotamRecords } from '../tools/info-server/notams/collection';
import { createNotamXmlParser, recordWithRevision } from '../tools/info-server/notams/normalize';
import { resolveNotamRevision } from '../tools/info-server/notams/revision';
import { NotamStore } from '../tools/info-server/notams/store';
import { createNotamService } from '../tools/info-server/notams/service';

const issues = fixture.issues.map((value: unknown): NotamSourceIssue => { assert.ok(isNotamSourceIssue(value)); return value; });
const changed = (record: NotamRecord, fields: Partial<NotamRecord>) => {
  const { revision: _revision, ...facts } = record; return recordWithRevision({ ...facts, ...fields });
};
const local = (record: NotamRecord, text: string) => changed(record, { translations: [{ type: 'LOCAL_FORMAT', text }] });
function assertSequences(variants: NotamRecord[]) {
  for (const order of permutations(variants)) for (const batches of batchPartitions(order)) {
    let collection: ReturnType<typeof collectNotamRecords> = { records: [] };
    for (const batch of batches) collection = collectNotamRecords(collection, batch);
    assert.deepEqual(collection.issues ?? [], []);
    assert.equal(collection.records.length, 1);
    const resolved = collection.records[0]!;
    assert.ok(localEvidence(resolved)?.intervalOmission);
    assert.equal(resolved.sourceUpdatedAt, variants[0]!.sourceUpdatedAt);
    for (const translation of variants.flatMap(r => r.translations))
      assert.ok(resolved.translations.some(t => t.type === translation.type && t.text === translation.text));
    assert.equal(collectNotamRecords(collection, [...order, ...order]), collection);
    for (const variant of variants) {
      const rebased = rebaseNotamRecords(collection, [variant], resolved.updatedAt);
      assert.deepEqual(rebased.issues ?? [], []);
      assert.deepEqual(rebased.records[0]!.translations, resolved.translations);
    }
  }
}

test('captured IWD, MKG and IMT omissions retain complete native evidence across order, XML, rebasing and repeats', () => {
  const original = JSON.stringify(issues);
  for (const issue of issues) {
    const xml: NotamRecord[] = [];
    for (const r of issue.variants) {
      const parser = createNotamXmlParser(r => xml.push(r), { count: 1, snapshotAt: fixture.checkedAt });
      parser.write(aixm(r)); parser.finish();
    }
    for (const variants of [issue.variants, xml]) {
      assertSequences(variants);
      const decision = resolveNotamRevision(variants);
      assert.equal(decision.kind, 'resolved');
      if (decision.kind === 'resolved') {
        assert.ok(decision.proofs.includes('local-interval-omission'));
        assert.ok(decision.proofs.includes('source-year-omission'));
      }
    }
  }
  assert.equal(JSON.stringify(issues), original);
});

test('native interval omission composes with local headers, EST/PERM, number padding, encoding and lifecycle', () => {
  for (const header of fdcHeaderCases) for (const end of ['2610051200', '2610051200EST', 'PERM']) {
    const { record, interval } = localGrammarNotice(header, end);
    for (const classification of ['FDC', 'DOMESTIC'] as const) {
      const full = classification === 'FDC' ? record : changed(record, { classification, accountability: 'ZAB',
        translations: [{ type: 'LOCAL_FORMAT', text: `!ZAB 10/01001 ZAB ${record.text} ${interval}` }] });
      const omitted = full.translations[0]!.text.slice(0, -interval.length).trimEnd()
        .replace('10/01001', '10/1001').replaceAll('.', '&#46;').replaceAll(' ', '\n  ');
      const brief = changed(local(full, `<pre>\n${omitted}\n</pre>`), { year: '', sequence: 3, correction: 2 });
      assertSequences([full, brief]);
      const cancelled = [full, brief].map(r => changed(r, { lifecycle: 'cancelled', canceledAt: r.sourceUpdatedAt }));
      for (const order of permutations(cancelled)) {
        const result = collectNotamRecords({ records: [] }, order);
        assert.deepEqual(result.issues ?? [], []);
        assert.equal(result.records[0]!.lifecycle, 'cancelled');
        assert.equal(collectNotamRecords(result, [brief]).records[0]!.lifecycle, 'cancelled');
      }
    }
  }
});

test('an internal bare interval remains body content and cannot witness notice validity', () => {
  const { record, interval } = localGrammarNotice();
  const body = 'SVC TEST HOURS 2610041200-2610041300';
  const full = changed(record, { classification: 'DOMESTIC', accountability: 'ZAB', text: body,
    translations: [{ type: 'LOCAL_FORMAT', text: `!ZAB 10/1001 ZAB ${body} ${interval}` }] });
  const brief = local(full, `!ZAB 10/1001 ZAB ${body}`);
  assert.equal(localEvidence(brief), undefined);
  assert.equal(sharedLocalEvidence(brief, changed(brief, { year: '' })), undefined);
  assertSequences([full, brief]);
});

test('changed bodies, headers, validity, unsupported translations and truncated evidence remain unresolved', () => {
  for (const issue of issues) {
    const brief = issue.variants.find(r => !r.year)!, full = issue.variants.find(r => r.year)!;
    const text = brief.translations[0]!.text;
    const bad = [
      local(brief, text.replace('COND NOT MNT', 'COND MNT')),
      local(brief, text.slice(0, -1)), // Removing punctuation is not whitespace normalization.
      local(brief, text.replace(/261124\d{4}-/, '2611250000-')),
      local(brief, text.replace(/11\/\d+/, '10/' + full.number)),
      local(brief, text.replace(/^![A-Z]+/, '!XYZ')),
      local(brief, text.replace(` ${full.locations[0]} `, ' XYZ ')),
      local(brief, text + ' UNKNOWN FOOTER'),
      local(brief, text + ' 2611240000-2611250000'),
      changed(brief, { text: brief.text + ' EXC EMERG' }),
      changed(brief, { startsAt: brief.startsAt! + 60_000 }),
      changed(brief, { endsAt: brief.endsAt! + 60_000 }),
      changed(brief, { effectiveEnd: 'PERM', endKind: 'permanent', endsAt: null }),
      changed(brief, { schedule: 'DLY 1200-1300' }),
      changed(brief, { year: '2025' }),
      changed(brief, { lifecycle: 'unknown' }),
    ];
    for (const contrary of bad) for (const order of permutations([full, brief, contrary])) {
      let collection = collectNotamRecords({ records: [] }, order.slice(0, 2));
      collection = collectNotamRecords(collection, order.slice(2));
      assert.equal(collection.issues?.length, 1, JSON.stringify(contrary));
      assert.equal(collectNotamRecords(collection, [brief, full]).issues?.length, 1);
    }
    const unsupported = (r: NotamRecord, text: string) => changed(r, {
      translations: [...r.translations, { type: 'UNSUPPORTED', text }] });
    // An optional translation's appearance alone is not an operational conflict.
    assert.equal(resolveNotamRevision([unsupported(full, 'A'), unsupported(brief, 'B')]).kind, 'unresolved');
    const truncated = collectNotamRecords({ records: [], issues: [{ ...issue, variantsTruncated: true }] }, []);
    assert.equal(truncated.issues?.length, 1);
    assert.equal(truncated.records.length, 0);
  }
});

test('authenticated restore repairs captured omissions without fetching or changing source clocks and quota', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'notam-local-interval-')), state = join(directory, 'production');
  t.after(() => rm(directory, { recursive: true, force: true }));
  const now = fixture.checkedAt;
  const clocks = { checkedAt: now, watermark: now, fullSyncAt: now - 600_000, baselineAt: now - 660_000 };
  const store = new NotamStore(state, 'production', () => now);
  try {
    await store.restore(); await store.admission.reserve('bulk');
    await store.publish({ schemaVersion: 2, environment: 'production', ...clocks, complete: true, records: [], issues });
  } finally { await store.close(); }
  const budget = await readFile(join(state, 'budget.json'), 'utf8');
  for (let restart = 0; restart < 2; restart++) {
    const service = createNotamService({ enabled: true, environment: 'production', directory,
      credentials: { clientId: 'fixture', clientSecret: 'fixture' } }, {
      now: () => now, signal: new AbortController().signal, fetch: async () => assert.fail('Restore must not fetch'),
    });
    try {
      await service.restore(); assert.equal(service.status.state, 'ready'); assert.equal(service.status.blockingRecords, 0);
      for (const issue of issues) {
        const snapshot = service.readAirport({ faaId: issue.locations[0]!, icaoId: issue.icaoLocations[0]! })!;
        assert.equal(snapshot.records.length, 1); assert.deepEqual(snapshot.issues, []);
        assert.equal(snapshot.records[0]!.text, issue.variants[0]!.text);
        assert.ok(localEvidence(snapshot.records[0]!)?.intervalOmission);
        assert.deepEqual(snapshot.records[0]!.sourceYears, ['', '2026']);
      }
      const manifest = JSON.parse(await readFile(join(state, 'current.json'), 'utf8'));
      for (const key of ['checkedAt', 'watermark', 'fullSyncAt', 'baselineAt'] as const) assert.equal(manifest[key], clocks[key]);
      assert.equal(await readFile(join(state, 'budget.json'), 'utf8'), budget);
    } finally { await service.close(); }
  }
});
