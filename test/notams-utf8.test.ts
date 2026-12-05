import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isNotamRecord, isNotamSourceIssue, type NotamRecord } from '@zlayer/contracts';
import capture from './fixtures/notams-utf8-2026-11-30.json';
import { aixm } from './fixtures/notams';
import { changeGeneratedNotam as changed } from './fixtures/notams-generated';
import { permutations, batchPartitions } from './helpers/permutations';
import { createNotamXmlParser } from '../tools/info-server/notams/normalize';
import { compareNotamContent, resolveNotamRevision } from '../tools/info-server/notams/revision';
import { collectNotamRecords, rebaseNotamRecords } from '../tools/info-server/notams/collection';
import { NotamStore } from '../tools/info-server/notams/store';
import { createInfoServer } from '../tools/info-server/server';
import { icaoEvidence, sharedIcaoSchedule } from '../src/layers/notams/notice-evidence';

const issue = capture.issues[0]!;
assert.ok(isNotamSourceIssue(issue));
const [clean, encoded] = issue.variants as [NotamRecord, NotamRecord];
const misread = (text: string) => Buffer.from(text, 'utf8').toString('latin1');
const transform = (record: NotamRecord, replace: (text: string) => string) => changed(record, {
  text: replace(record.text), translations: record.translations.map(t => ({ ...t, text: replace(t.text) })),
});
function ingest(record: NotamRecord) {
  const records: NotamRecord[] = [], xml = aixm(record);
  const parser = createNotamXmlParser(record => records.push(record), { count: 1, snapshotAt: record.updatedAt });
  for (let at = 0; at < xml.length; at += 19) parser.write(xml.slice(at, at + 19));
  parser.finish(); assert.equal(records.length, 1); return records[0]!;
}
function* deliveries(records: NotamRecord[]) {
  for (const order of permutations(records)) for (const batches of batchPartitions(order)) {
    let state: ReturnType<typeof collectNotamRecords> = { records: [] };
    for (const batch of batches) state = collectNotamRecords(state, batch);
    yield state;
  }
}
function resolved(records: NotamRecord[]) {
  const original = JSON.stringify(records);
  for (const state of deliveries(records)) {
    assert.deepEqual(state.issues ?? [], []); assert.equal(state.records.length, 1);
    const record = state.records[0]!; assert.ok(isNotamRecord(record));
    assert.equal(record.text, records[0]!.text);
    assert.equal(record.sourceUpdatedAt, clean.sourceUpdatedAt);
    assert.equal(record.updatedAt, clean.updatedAt); assert.equal(record.endKind, 'estimated');
    for (const translation of records.flatMap(r => r.translations))
      assert.ok(record.translations.some(t => t.type === translation.type && t.text === translation.text));
    assert.equal(collectNotamRecords(state, [...records, ...records]), state);
    assert.equal(collectNotamRecords(state, [changed(record, { translations: [] })]).issues?.length ?? 0, 0);
    assert.equal(rebaseNotamRecords(state, records, record.updatedAt).issues?.length ?? 0, 0);
  }
  assert.equal(JSON.stringify(records), original);
}

test('captured RDM UTF-8/Latin-1 discrepancy resolves through chunked ingestion, batches and retained evidence', () => {
  for (const pair of [issue.variants, issue.variants.map(ingest)]) {
    resolved(pair);
    assert.equal(compareNotamContent(pair[0]!, pair[1]!).text.proof, 'icao-utf8-latin1');
    const recovery = collectNotamRecords({ records: [], issues: [issue] }, pair);
    assert.deepEqual(recovery.issues, []); assert.equal(recovery.records[0]!.year, '2026');
    assert.deepEqual(recovery.records[0]!.sourceYears, ['', '2026']);
    assert.equal(collectNotamRecords({ records: [], issues: [{ ...issue, variantsTruncated: true }] }, pair).issues?.length, 1);
  }
});

test('complete notice evidence admits one uniform encoding layer across printable Latin-1 bodies', () => {
  for (const symbol of ['¼', '½', '¾', '°', '±', 'é', 'à']) for (const classification of ['INTL', 'MIL'] as const)
    for (const wrapped of [false, true]) {
      const first = changed(transform(clean, text => text.replaceAll('½', symbol)), { classification });
      const second = changed(first, { year: '2026', number: '985', endKind: 'fixed',
        text: misread(first.text), translations: first.translations.filter(t => t.type === 'OTHER:ICAO')
          .map(t => ({ ...t, text: wrapped ? `<pre>\n${misread(t.text).replaceAll(' ', '\n ')}\n</pre>` : misread(t.text) })) });
      resolved([first, second]);
    }
  // XML lexical decoding remains single-layer even inside an encoding proof.
  const literal = transform(clean, text => text.replaceAll('½', '½ &amp;apos;'));
  const altered = changed(transform(literal, misread), { year: '2026',
    translations: literal.translations.filter(t => t.type === 'OTHER:ICAO').map(t => ({ ...t, text: misread(t.text) })) });
  resolved([literal, altered]);
  assert.equal(resolveNotamRevision([literal, transform(altered, text => text.replaceAll('&amp;apos;', '&apos;'))]).kind, 'unresolved');
});

test('retained encoding evidence qualifies sparse bodies and composes with missing hours, years and purpose', () => {
  const first = changed(clean, { year: '2026', schedule: 'DAILY 1200-1400',
    translations: clean.translations.filter(t => t.type === 'OTHER:ICAO')
      .map(t => ({ ...t, text: t.text.replace('C) 2707122355', 'C) 2707122355EST').replace('E)', 'D) DAILY 1200-1400 E)') })) });
  const second = changed(transform(first, misread), { schedule: '',
    translations: first.translations.map(t => ({ ...t, text: misread(t.text).replace('/NBO/', '/BO/').replace('DAILY', 'DLY') })) });
  const sparse = changed(second, { year: '', translations: [] });
  resolved([first, second, sparse]);
  const state = collectNotamRecords({ records: [] }, [first, second]);
  assert.equal(state.records.length, 1);
  const record = state.records[0]!;
  assert.equal(record.schedule, first.schedule);
  assert.equal(record.sourceYears, undefined, 'The later omission must use the retained complete notice');
  const evidence = icaoEvidence(record, 'aixm');
  assert.equal(evidence?.notices.length, 2);
  assert.ok(evidence?.notices.every(notice => notice.body === first.text));
  assert.equal(sharedIcaoSchedule(record, changed(sparse, { year: '2026' }))?.kind, 'weekly');
  const restored = JSON.parse(JSON.stringify(state)) as typeof state;
  const replay = collectNotamRecords(restored, [sparse]);
  assert.deepEqual(replay.issues ?? [], []);
  assert.deepEqual(replay.records[0]!.sourceYears, ['', '2026']);
  assert.equal(replay.records[0]!.schedule, first.schedule);
  resolved([first, changed(second, { schedule: 'DLY' }), sparse]);
  resolved([changed(first, { schedule: '' }), changed(second, { schedule: first.schedule }), sparse]);
  const wrongHours = changed(second, { translations: second.translations.map(t => ({ ...t, text: t.text.replace('1200-1400', '1300-1400') })) });
  assert.equal(resolveNotamRevision([changed(first, { schedule: '' }), wrongHours]).kind, 'unresolved',
    'Two omitted structured schedules cannot hide conflicting complete D fields');
  for (const variant of [changed(sparse, { schedule: 'DAILY 1300-1400' }), changed(sparse, { year: '2025' }),
    changed(sparse, { text: sparse.text.replace('3437', '3438') }),
    changed(second, { translations: second.translations.map(t => ({ ...t, text: t.text.replace('/BO/', '/K/') })) })]) {
    for (const rejected of deliveries([first, second, variant])) assert.equal(rejected.issues?.length, 1);
  }
});

test('retained encoding evidence remains usable by independent association witnesses', () => {
  const first = changed(clean, { text: `RDM ${clean.text}`, year: '2026', icaoLocations: ['KZSE'],
    translations: clean.translations.filter(t => t.type === 'OTHER:ICAO').map(t => ({ ...t,
      text: t.text.replace(clean.text, `RDM ${clean.text}`).replace('A) KRDM', 'A) KZSE') })) });
  const second = transform(first, misread);
  const merged = resolveNotamRevision([first, second]);
  assert.equal(merged.kind, 'resolved');
  if (merged.kind !== 'resolved') return;
  const station = changed(first, { icaoLocations: ['KRDM'] });
  const result = resolveNotamRevision([JSON.parse(JSON.stringify(merged.record)) as NotamRecord, station]);
  assert.equal(result.kind, 'resolved');
  if (result.kind !== 'resolved') return;
  assert.deepEqual(result.record.icaoLocations, ['KRDM', 'KZSE']);
  assert.ok(result.record.translations.some(t => t.text.includes('Â½')));
  const conflicting = changed(station, { translations: station.translations.map(t => ({ ...t, text: t.text.replace('Q) KZSE', 'Q) KZNY') })) });
  assert.equal(resolveNotamRevision([merged.record, conflicting]).kind, 'unresolved');
});

test('encoding proof reads original bytes before whitespace, including a trailing Latin-1 space byte', () => {
  for (let code = 0xa1; code <= 0xff; code++) for (const suffix of ['', ' END']) {
    const first = transform(changed(clean, { year: '2026' }), text => text.replace(clean.text, `IAP TEST ${String.fromCharCode(code)}${suffix}`));
    const second = transform(first, misread);
    assert.equal(compareNotamContent(first, second).fields.length, 0, `U+${code.toString(16)}${suffix}`);
  }
  const first = transform(clean, text => text.replace(clean.text, 'IAP TEST à'));
  const second = changed(transform(first, misread), { year: '2026' });
  resolved([first, second, changed(second, { translations: [] })]);
  for (const altered of ['Ã ', 'Ã\t', 'Ã', 'Ã\u00a0X', 'Ã\u00a0\u00a0', 'Ã&#160;']) {
    const bad = transform(second, text => text.replaceAll('Ã\u00a0', altered));
    assert.equal(resolveNotamRevision([first, second, bad]).kind, 'unresolved', JSON.stringify(altered));
  }
});

test('encoding evidence cannot erase operational, envelope, native conversion or unsupported representation differences', () => {
  const icao = (replace: (text: string) => string) => changed(encoded, {
    translations: encoded.translations.map(t => ({ ...t, text: replace(t.text) })),
  });
  const bad = [
    transform(encoded, text => text.replaceAll('3437', '3438')),
    transform(encoded, text => text.replaceAll('Â½', 'Â¾')),
    transform(encoded, text => text.replaceAll('ALL CATS.', 'ALL CATS EXC CAT D.')),
    icao(text => text.replace('A0985/26', 'A0986/26')),
    icao(text => text.replace('KZSE', 'KZNY')),
    icao(text => text.replace('2707122355', '2707132355')),
    icao(text => text.replace('E)', 'D) DAILY 1200-1400 E)')),
    icao(text => text.replace('E)', 'UNKNOWN)')),
    icao(text => text.replace('</pre>', ' F) SFC G) FL180</pre>')),
    transform(encoded, misread),
    transform(encoded, text => text.replace(encoded.text, `ï»¿${encoded.text}`)),
    changed(encoded, { text: encoded.text.replace('Â½', '�') }),
    changed(encoded, { translations: [...encoded.translations, { type: 'OTHER:UNKNOWN', text: encoded.text }] }),
    changed(encoded, { translations: [...encoded.translations, { type: 'OTHER:ICAO', text: 'INCOMPLETE' }] }),
    changed(encoded, { translations: [...encoded.translations, ...clean.translations.filter(t => t.type === 'LOCAL_FORMAT')
      .map(t => ({ ...t, text: t.text.replace('6/0006', '6/0007') }))] }),
    changed(encoded, { translations: [...encoded.translations, ...clean.translations.filter(t => t.type === 'LOCAL_FORMAT')
      .map(t => ({ ...t, text: t.text.replace('3437', '3438') }))] }),
  ];
  for (const variant of bad) for (const state of deliveries([clean, encoded, variant])) {
    assert.equal(state.issues?.length, 1, JSON.stringify(variant));
    assert.equal(collectNotamRecords(state, [clean, encoded]).issues?.length, 1);
    assert.equal(rebaseNotamRecords(state, [clean, encoded], clean.updatedAt).issues?.length, 1);
  }
  for (const pair of [
    [changed(clean, { translations: [] }), changed(encoded, { translations: [] })],
    [changed(clean, { translations: clean.translations.filter(t => t.type === 'LOCAL_FORMAT') }), encoded],
    [changed(clean, { text: encoded.text }), encoded],
    [changed(clean, { translations: encoded.translations }), encoded],
    [encoded, transform(encoded, misread)],
  ]) assert.equal(resolveNotamRevision(pair).kind, 'unresolved', 'A complete clean primary and ICAO witness are required');
  const multiple = transform(clean, text => text.replaceAll('½', '½ AND ¼'));
  const partial = changed(transform(multiple, text => text.replaceAll('½', 'Â½')), { year: '2026' });
  assert.equal(resolveNotamRevision([multiple, partial]).kind, 'unresolved', 'No piecemeal encoding repair');
  const cancelled = changed(clean, { lifecycle: 'cancelled', canceledAt: clean.sourceUpdatedAt });
  for (const state of deliveries([clean, encoded, cancelled])) {
    assert.deepEqual(state.issues ?? [], []); assert.equal(state.records[0]!.lifecycle, 'cancelled');
  }
});

test('authenticated recovery serves the corrected original with raw evidence and unchanged source clocks and quota', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'notam-utf8-recovery-')), state = join(directory, 'production');
  t.after(() => rm(directory, { recursive: true, force: true }));
  const now = clean.updatedAt + 60_000;
  const clocks = { checkedAt: now, watermark: now, fullSyncAt: now - 30_000, baselineAt: now - 30_000 };
  const store = new NotamStore(state, 'production', () => now);
  try {
    await store.restore(); await store.admission.reserve('bulk');
    await store.publish({ schemaVersion: 2, environment: 'production', records: [], issues: [issue], complete: true, ...clocks });
  } finally { await store.close(); }
  const budget = await readFile(join(state, 'budget.json'));
  for (let restart = 0; restart < 2; restart++) {
    const app = await createInfoServer({ directory: join(directory, 'weather'), startUpdates: false, now: () => now,
      notams: { enabled: true, environment: 'production', directory, credentials: { clientId: 'fixture', clientSecret: 'fixture' } },
      fetch: async () => assert.fail('Recovery must not acquire source data') });
    try {
      await app.notams.restore();
      await new Promise<void>(resolve => app.server.listen(0, '127.0.0.1', resolve));
      const address = app.server.address(); assert.ok(address && typeof address !== 'string');
      const origin = `http://127.0.0.1:${address.port}`;
      for (const query of ['faaId=RDM', 'icaoId=KRDM', 'faaId=RDM&icaoId=KRDM']) {
        const snapshot = await (await fetch(`${origin}/api/notams/airports?${query}`)).json();
        assert.deepEqual(snapshot.issues, []); assert.equal(snapshot.contentCoverage, 'complete');
        assert.equal(snapshot.records[0].text, clean.text);
        assert.ok(snapshot.records[0].translations.some((t: { text: string }) => t.text.includes('Â½')));
      }
      const health = await (await fetch(origin + '/api/weather/healthz')).json();
      assert.equal(health.notams.state, 'ready'); assert.equal(health.notams.blockingRecords, 0);
      assert.equal(health.notamSourceIssues.total, 0);
      const manifest = JSON.parse(await readFile(join(state, 'current.json'), 'utf8'));
      for (const key of Object.keys(clocks) as (keyof typeof clocks)[]) assert.equal(manifest[key], clocks[key]);
      assert.deepEqual(await readFile(join(state, 'budget.json')), budget);
    } finally { await app.close(); }
  }
});
