import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isNotamRecord, isNotamSourceIssue, type NotamRecord } from '@zlayer/contracts';
import capture from './fixtures/notams-encoding-association-2026-11-19.json';
import { aixm, notice } from './fixtures/notams';
import { changeGeneratedNotam as changed } from './fixtures/notams-generated';
import { permutations, batchPartitions } from './helpers/permutations';
import { noticeRepresentation } from '../src/layers/notams/representation';
import { icaoEvidence } from '../src/layers/notams/notice-evidence';
import { createNotamXmlParser } from '../tools/info-server/notams/normalize';
import { compareNotamContent, resolveNotamRevision } from '../tools/info-server/notams/revision';
import { collectNotamRecords, rebaseNotamRecords } from '../tools/info-server/notams/collection';
import { NotamStore } from '../tools/info-server/notams/store';
import { createInfoServer } from '../tools/info-server/server';

const issues = capture.issues.map(value => { assert.ok(isNotamSourceIssue(value)); return value; });
const ord = issues[0]!, ckh = issues[1]!;
type Collection = ReturnType<typeof collectNotamRecords>;
function ingest(record: NotamRecord): NotamRecord {
  const records: NotamRecord[] = [], xml = aixm(record);
  const parser = createNotamXmlParser(r => records.push(r), { count: 1, snapshotAt: record.updatedAt });
  for (let offset = 0; offset < xml.length; offset += 31) parser.write(xml.slice(offset, offset + 31));
  parser.finish(); assert.equal(records.length, 1); return records[0]!;
}
function* deliveries(variants: NotamRecord[]) {
  for (const order of permutations(variants)) for (const batches of batchPartitions(order)) {
    let state: Collection = { records: [] };
    for (const batch of batches) state = collectNotamRecords(state, batch);
    yield state;
  }
}
function resolved(variants: NotamRecord[]) {
  let record: NotamRecord | undefined;
  const originals = JSON.stringify(variants);
  for (const state of deliveries(variants)) {
    assert.deepEqual(state.issues ?? [], []); assert.equal(state.records.length, 1);
    record = state.records[0]!; assert.ok(isNotamRecord(record));
    assert.equal(record.sourceUpdatedAt, variants[0]!.sourceUpdatedAt);
    assert.equal(record.updatedAt, variants[0]!.updatedAt);
    for (const t of variants.flatMap(r => r.translations))
      assert.ok(record.translations.some(saved => saved.type === t.type && saved.text === t.text));
    assert.equal(collectNotamRecords(state, [...variants, ...variants]), state);
    const sparse = changed(record, { translations: [], icaoLocations: [] });
    assert.equal(collectNotamRecords(state, [sparse]).issues?.length ?? 0, 0);
    const rebased = rebaseNotamRecords(state, [variants[0]!], record.updatedAt);
    assert.equal(rebased.issues?.length ?? 0, 0);
    assert.deepEqual(rebased.records[0]!.icaoLocations, record.icaoLocations);
  }
  assert.equal(JSON.stringify(variants), originals);
  return record!;
}
const rendering = (record: NotamRecord, replace: (text: string) => string) => changed(record, {
  translations: record.translations.map(t => t.type === 'OTHER:ICAO' ? { ...t, text: replace(t.text) } : t),
});

test('captured encoding and station/airport associations resolve through ingestion, batches and retained evidence', () => {
  for (const issue of issues) for (const variants of [issue.variants, issue.variants.map(ingest)]) {
    const record = resolved(variants);
    assert.deepEqual(record.icaoLocations, issue.icaoLocations);
    assert.equal(record.endKind, issue === ord ? 'estimated' : 'fixed');
    assert.equal(collectNotamRecords({ records: [], issues: [issue] }, variants).issues?.length, 0);
    assert.equal(collectNotamRecords({ records: [], issues: [{ ...issue, variantsTruncated: true }] }, variants).issues?.length, 1);
    const cancelled = changed(variants[0]!, { lifecycle: 'cancelled', canceledAt: variants[0]!.sourceUpdatedAt });
    for (const state of deliveries([...variants, cancelled])) {
      assert.deepEqual(state.issues ?? [], []); assert.equal(state.records[0]!.lifecycle, 'cancelled');
      assert.equal(state.records[0]!.sourceUpdatedAt, cancelled.sourceUpdatedAt);
    }
  }
  assert.equal(compareNotamContent(...ord.variants as [NotamRecord, NotamRecord]).text.proof, 'icao-body-encoding');
  assert.deepEqual(resolved(ckh.variants).sourceIcaoLocations, [['KCKH'], ['PHNL']]);
});

test('one additional body encoding layer requires an independently bound complete ICAO rendering', () => {
  const symbols = ["'", '"', '&', '<', '>'];
  const spellings = ['&apos;', '&quot;', '&amp;', '&lt;', '&gt;'];
  for (const classification of ['INTL', 'MIL'] as const) for (const end of ['fixed', 'estimated', 'permanent'] as const)
    for (let i = 0; i < symbols.length; i++) for (const entity of [spellings[i]!, `&#${symbols[i]!.charCodeAt(0)};`, `&#x${symbols[i]!.charCodeAt(0).toString(16)};`]) {
      const body = `NAV TEST ${entity} CONTENT. ALL RESTRICTIONS APPLY.`, until = end === 'permanent' ? 'PERM' : `2610051200${end === 'estimated' ? 'EST' : ''}`;
      const envelope = `A1001/26 NOTAMN Q) KZLA/QXXXX/IV/BO/A/000/999/3500N12000W005 A) KTST B) 2610041159 C) ${until} D) DAILY 1200-1400 E) ${body} F) SFC G) FL180`;
      const full = changed(notice(), { classification, series: 'A', text: body, endKind: end,
        endsAt: end === 'permanent' ? null : notice().endsAt, effectiveEnd: end === 'permanent' ? 'PERM' : notice().effectiveEnd,
        schedule: 'DLY 1200-1400', translations: [{ type: 'OTHER:ICAO', text: envelope }] });
      const escaped = changed(full, { text: body.replaceAll('&', '&amp;'), year: '', sequence: 2, correction: 1,
        schedule: '', translations: [{ type: 'OTHER:ICAO', text: `<pre>\n${envelope.replaceAll(' ', '\n ')}\n</pre>` }] });
      const result = resolved([ingest(full), ingest(escaped)]);
      assert.equal(result.text, full.text); assert.equal(result.schedule, full.schedule); assert.equal(result.year, full.year);
      // Rendered-text/PWA evidence and the lexical decoder keep their old contract.
      assert.equal(icaoEvidence({ ...escaped, year: full.year, schedule: full.schedule }), undefined);
      assert.ok(noticeRepresentation(escaped.text)!.text.includes(entity));
    }
});

test('native station/airport scope witnesses vary independently of geography, numbering, expiry and keyword', () => {
  for (const station of ['ABC', 'XYZ']) for (const airport of ['PHNL', 'EGLL'])
    for (const keyword of ['NAV', 'COM', 'RWY']) for (const end of ['fixed', 'estimated', 'permanent'] as const) {
      const body = `${keyword} TEST U/S`, until = end === 'permanent' ? 'PERM' : `2610051200${end === 'estimated' ? 'EST' : ''}`;
      const local = { type: 'LOCAL_FORMAT', text: `!ZZZ 10/001 ${station} ${body} 2610041159-${until}` };
      const full = changed(notice(), { number: '1', locations: [station], icaoLocations: [`K${station}`], text: body, endKind: end,
        endsAt: end === 'permanent' ? null : notice().endsAt, effectiveEnd: end === 'permanent' ? 'PERM' : notice().effectiveEnd,
        translations: [local, { type: 'OTHER:ICAO', text: `10/001 NOTAMN Q) EGGX//IV/BO/AE/000/999/3500N12000W025 A) ${station} B) 2610041159 C) ${until} E) TEST U/S` }] });
      const association = changed(full, { icaoLocations: [airport], year: '', sequence: 3,
        translations: [local, { type: 'OTHER:ICAO', text: `A9999/26 NOTAMN Q) EGGX/QXXXX////000/999/3500N12000W005 A) ${airport} B) 2610041159 C) ${until} E) ${station} ${body}` }] });
      assert.deepEqual(resolved([ingest(full), ingest(association)]).icaoLocations, [`K${station}`, airport].sort());
    }
});

test('contrary and incomplete observations remain unresolved in every delivery order and after rebase', () => {
  const [a, b] = ord.variants as [NotamRecord, NotamRecord], [c, d] = ckh.variants as [NotamRecord, NotamRecord];
  const cases: [NotamRecord[], NotamRecord[]][] = [
    [[a, b], [
      changed(b, { text: b.text.replace('CGT', 'DIFFERENT') }),
      changed(b, { text: b.text.replaceAll('&amp;', '&amp;amp;') }),
      rendering(b, t => t.replaceAll('&apos;', '&amp;apos;')),
      rendering(b, t => t.replace('A4148/26', 'A4149/26')),
      rendering(b, t => t.replace('2611302300', '2612012300')),
      rendering(b, t => t.replace('C)', 'UNKNOWN)')), rendering(b, t => t.replace('E)', 'E) PART 1 OF 2')),
      rendering(b, t => t.replace('Q) KZAU', 'Q) KZNY')),
      changed(b, { translations: [...b.translations, { type: 'OTHER:ICAO', text: b.translations[0]!.text.replace('CGT', 'DIFFERENT') }] }),
      changed(b, { translations: [...b.translations, { type: 'OTHER:UNKNOWN', text: b.text }] }),
    ]],
    [[c, d], [
      changed(d, { icaoLocations: ['PAAA'] }), rendering(d, t => t.replace('PHZH', 'KZNY')),
      rendering(d, t => t.replace('A) PHNL', 'A) PAAA')),
      rendering(d, t => t.replace('A5357/26', 'A5357/25')),
      rendering(d, t => t.replace('2611192300', '2611202300')), rendering(d, t => t.replace('NAV VOR U/S', 'NAV VOR U/S EXC EMERGENCY')),
      rendering(d, t => `${t} F) SFC`), rendering(d, t => t.replace('E)', 'D) DLY 1200-1400 E)')),
      changed(d, { translations: [...d.translations, { type: 'OTHER:ICAO', text: 'INCOMPLETE' }] }),
      changed(d, { icaoLocations: ['PAAA', 'PHNL'] }),
    ]],
  ];
  for (const pair of [[a, changed(b, { translations: [] })],
    [c, rendering(d, t => t.replace('E) CKH ', 'E) '))],
    [c, rendering(d, t => t.replace('A5357/26', '11/323'))],
    [c, changed(d, { translations: d.translations.filter(t => t.type !== 'LOCAL_FORMAT') })]])
    for (const state of deliveries(pair)) assert.equal(state.issues?.length, 1, 'missing independent witness');
  // A complete confirming observation may supply an absent witness, but cannot
  // repair any contrary body, scope or FIR below.
  resolved([c, d, rendering(d, t => t.replace('E) CKH ', 'E) '))]);
  resolved([c, d, rendering(d, t => t.replace('A5357/26', '11/323'))]);
  for (const [pair, mutations] of cases) for (const mutation of mutations) {
    for (const state of deliveries([...pair, mutation])) {
      assert.equal(state.issues?.length, 1, JSON.stringify(mutation));
      assert.equal(collectNotamRecords(state, pair).issues?.length, 1);
      assert.equal(rebaseNotamRecords(state, pair, pair[0]!.updatedAt).issues?.length, 1);
    }
  }
  for (const pair of [ord.variants, ckh.variants]) for (const lifecycle of ['unknown', 'cancellation'] as const)
    assert.equal(resolveNotamRevision([pair[0]!, changed(pair[1]!, { lifecycle })]).kind, 'unresolved');
});

test('authenticated restore resolves both captures, serves every scope and keeps source clocks and quota', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'notam-witness-recovery-')), state = join(directory, 'production');
  t.after(() => rm(directory, { recursive: true, force: true }));
  const at = Date.parse('2026-11-19T21:23:00Z');
  const clocks = { checkedAt: at, watermark: at, fullSyncAt: at - 60_000, baselineAt: at - 120_000 };
  const store = new NotamStore(state, 'production', () => at);
  try {
    await store.restore(); await store.admission.reserve('bulk');
    await store.publish({ schemaVersion: 2, environment: 'production', records: [], issues, complete: true, ...clocks });
  } finally { await store.close(); }
  const budget = await readFile(join(state, 'budget.json'));
  for (let restart = 0; restart < 2; restart++) {
    const app = await createInfoServer({ directory: join(directory, 'weather'), startUpdates: false, now: () => at,
      notams: { enabled: true, environment: 'production', directory, credentials: { clientId: 'fixture', clientSecret: 'fixture' } },
      fetch: async () => assert.fail('Recovery must not acquire source data') });
    try {
      await app.notams.restore();
      await new Promise<void>(resolve => app.server.listen(0, '127.0.0.1', resolve));
      const address = app.server.address(); assert.ok(address && typeof address !== 'string');
      const origin = `http://127.0.0.1:${address.port}`;
      for (const [path, id] of [
        ['/api/notams/airports?icaoId=KORD', ord.id], ['/api/notams/airports?icaoId=KCKH', ckh.id],
        ['/api/notams/airports?icaoId=PHNL', ckh.id], ['/api/notams/navaids?navaidId=CKH', ckh.id],
      ]) {
        const response = await fetch(origin + path); assert.equal(response.status, 200);
        const snapshot = await response.json();
        assert.deepEqual(snapshot.issues, []); assert.ok(snapshot.records.some((r: NotamRecord) => r.id === id));
        assert.equal(snapshot.feed.state, 'ready'); assert.equal(snapshot.feed.blockingRecords, 0);
      }
      const health = await (await fetch(origin + '/api/weather/healthz')).json();
      assert.equal(health.notams.state, 'ready'); assert.equal(health.notamSourceIssues.total, 0);
      assert.equal(health.readiness.sources.notams.coverage, 'complete');
      assert.equal(health.readiness.sources.notams.fresh, true);
      assert.equal(health.readiness.problems.some((p: { product: string }) => p.product === 'notams'), false);
      const manifest = JSON.parse(await readFile(join(state, 'current.json'), 'utf8'));
      for (const key of Object.keys(clocks) as (keyof typeof clocks)[]) assert.equal(manifest[key], clocks[key]);
      assert.deepEqual(await readFile(join(state, 'budget.json')), budget);
    } finally { await app.close(); }
  }
});
