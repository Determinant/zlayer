import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isNotamRecord, isNotamSourceIssue, type NotamRecord, type NotamSourceIssue } from '@zlayer/contracts';
import fixture from './fixtures/notams-ficon-2026-12-06.json';
import bmi from './fixtures/notams-bmi-fir-2026-12-23.json';
import subjectFixture from './fixtures/notams-subject-omission-2026-12-06.json';
import { aixm } from './fixtures/notams';
import { permutations, batchPartitions } from './helpers/permutations';
import { collectNotamRecords, rebaseNotamRecords } from '../tools/info-server/notams/collection';
import { createNotamXmlParser, recordWithRevision } from '../tools/info-server/notams/normalize';
import { resolveNotamRevision } from '../tools/info-server/notams/revision';
import { NotamStore } from '../tools/info-server/notams/store';
import { createNotamService } from '../tools/info-server/notams/service';
import { parseIcaoConversion, parseIcaoNotice, parseLocalFields, parseLocalNotice } from '../src/layers/notams/representation';
import { evaluateNativeFields } from '../src/layers/notams/notice-native';
import { classifyNotamIssue, describeNotamIssue } from '../tools/info-server/notams/source-issues';

const issues = fixture.issues.map((value: unknown): NotamSourceIssue => { assert.ok(isNotamSourceIssue(value)); return value; });
const [full, brief] = issues[0]!.variants as [NotamRecord, NotamRecord];
const bmiIssue: unknown = bmi.issues[0]; assert.ok(isNotamSourceIssue(bmiIssue));
const bmiVariants = bmiIssue.variants as [NotamRecord, NotamRecord];
const subjectCases = subjectFixture.cases.map(value => {
  assert.ok(isNotamSourceIssue(value.issue)); return { ...value, issue: value.issue };
});
const changed = (record: NotamRecord, fields: Partial<NotamRecord>) => {
  const { revision: _revision, ...facts } = record; return recordWithRevision({ ...facts, ...fields });
};
const translated = (record: NotamRecord, type: string, replace: (text: string) => string) => changed(record, {
  translations: record.translations.map(t => t.type === type ? { ...t, text: replace(t.text) } : t),
});
function* deliveries(variants: NotamRecord[]) {
  for (const order of permutations(variants)) for (const batches of batchPartitions(order)) {
    let collection: ReturnType<typeof collectNotamRecords> = { records: [] };
    for (const batch of batches) collection = collectNotamRecords(collection, batch);
    yield collection;
  }
}
function assertRecovered(variants: NotamRecord[]) {
  for (const result of deliveries(variants)) {
    assert.deepEqual(result.issues ?? [], []); assert.equal(result.records.length, 1);
    const resolved = result.records[0]!;
    assert.ok(isNotamRecord(resolved)); assert.equal(resolved.text, variants[0]!.text);
    assert.equal(resolved.sourceUpdatedAt, variants[0]!.sourceUpdatedAt);
    for (const translation of variants.flatMap(r => r.translations))
      assert.ok(resolved.translations.some(t => t.type === translation.type && t.text === translation.text));
    assert.equal(collectNotamRecords(result, [...variants, ...variants]), result);
    for (const variant of variants) {
      const rebased = rebaseNotamRecords(result, [variant], resolved.updatedAt);
      assert.deepEqual(rebased.issues ?? [], []); assert.equal(rebased.records[0]!.text, resolved.text);
      assert.deepEqual(rebased.records[0]!.translations, resolved.translations);
    }
  }
}

test('CYS FICON recovery retains the full monitoring interval through XML, order, batches, repeats and rebasing', () => {
  const original = JSON.stringify(issues);
  const xml: NotamRecord[] = [];
  for (const record of [full, brief]) {
    const parser = createNotamXmlParser(value => xml.push(value), { count: 1, snapshotAt: fixture.checkedAt });
    parser.write(aixm(record)); parser.finish();
  }
  for (const variants of [[full, brief], xml]) {
    assertRecovered(variants);
    const decision = resolveNotamRevision(variants); assert.equal(decision.kind, 'resolved');
    if (decision.kind === 'resolved') assert.ok(decision.proofs.includes('native-field-evidence'));
  }
  assert.equal(JSON.stringify(issues), original);
});

test('monitoring recovery composes with taxiway names, conditions, numbering, lexical forms and conversion order', () => {
  for (const taxiway of ['A', 'C', 'A12']) for (const condition of ['WET', '1/8IN SLUSH']) {
    const variants = [full, brief].map((record, i) => {
      const transform = (text: string) => text.replace('TWY C', `TWY ${taxiway}`).replace('FICON WET', `FICON ${condition}`);
      return changed(record, { number: i ? '00051' : '51', text: transform(record.text),
        translations: [...record.translations].reverse().map(t => ({ ...t,
          text: '<pre>\n' + transform(t.text).replaceAll('.', '&#46;').replaceAll(' ', '\n ') + '\n</pre>' })) });
    });
    assertRecovered(variants);
  }
});

test('airport FICON keeps both FIRs across XML ingestion, replay and rebase without selecting a region', () => {
  const xml: NotamRecord[] = [];
  for (const record of bmiVariants) {
    const parser = createNotamXmlParser(value => xml.push(value), { count: 1, snapshotAt: bmi.checkedAt });
    parser.write(aixm(record)); parser.finish();
  }
  assertRecovered(xml);
  const evidence = evaluateNativeFields(xml);
  assert.ok(evidence?.fields.some(f => f.field === 'conversion-qualifiers' && f.state === 'retained'));
  for (const [surface, code] of [['TWY A', 'QMXXX'], ['APRON WEST', 'QMNXX']] as const) {
    const adapt = (s: string) => s.replace('RWY 20', surface).replace('QMRXX', code)
      .replaceAll('BMI', 'TST').replace('KZKC', 'KZDV').replace('KZAU', 'KZAB');
    const pair = xml.map(r => changed(r, { locations: ['TST'], icaoLocations: ['KTST'], accountability: 'TST',
      text: adapt(r.text), translations: r.translations.map(t => ({ ...t, text: adapt(t.text) })) }));
    assertRecovered(pair);
  }
});

test('FICON FIR disagreement cannot hide a third conversion, changed geography or missing evidence', () => {
  const [a, b] = bmiVariants;
  const replace = (from: string, to: string) => translated(b, 'OTHER:ICAO', text => text.replace(from, to));
  for (const variant of [replace('KZAU', 'KZDV'), replace('4028N', '4029N'), replace('W005', 'W010'),
    replace('000/999', '010/999'), replace('QMRXX', 'QMRLC'), replace('/A/', '/E/'), replace('KBMI', 'KZAU'),
    replace('2612240443', '2612240444'), replace('2612230530', '2612230531'), replace('100 PCT', '50 PCT'),
    replace('2612230530-2612231000', ''), replace('12/111', '12/112'), replace('NOTAMN', 'NOTAMR'),
    changed(b, { icaoLocations: ['KZAU'] }), changed(b, { schedule: 'DLY 0500-1300' })]) {
    for (const result of deliveries([a, b, variant])) {
      assert.equal(result.issues?.length, 1, JSON.stringify(variant));
      assert.equal(result.records.length, 0);
      assert.equal(collectNotamRecords(result, [a, b]).issues?.length, 1);
    }
  }
  // Even identical E and primary bodies cannot establish an airport report
  // if every rendering lacks the monitoring interval or supplies invalid hours.
  const rewrite = (from: string, to: string) => bmiVariants.map(r => changed(r, {
    text: a.text.replace(from, to), translations: r.translations.map(t => ({ ...t,
      text: t.text.replace('0443 COND', '0443. COND').replace(from, to) })) }));
  for (const pair of [[a, replace('12/111', 'A1582/26')], [a, replace('KZAU', 'CZZZ')],
    [a, replace('/IV/NBO/A/', '////')], [a, replace('KBMI', 'KBMI KZAU')],
    [a, replace('NOTAMN', 'NOTAMR')], [a, replace('/A/', '/E/')],
    [a, b].map(r => changed(r, { icaoLocations: [] })),
    [a, b].map(r => changed(r, { translations: r.translations.filter(t => t.type !== 'LOCAL_FORMAT') })),
    rewrite('FICON', 'RMK'), rewrite('2612230530-2612231000', ''), rewrite('2612230530', '2612231100')]) {
    assert.equal(resolveNotamRevision(pair).kind, 'unresolved');
  }
});

test('contradictory body, monitoring, validity, identity and conversion evidence cannot be erased by a good repeat', () => {
  const contrary = [
    changed(brief, { text: brief.text.replace('WET', 'DRY') }),
    changed(brief, { text: brief.text.replace('NOT MNT', 'MNT') }),
    changed(brief, { text: brief.text.replace('COND NOT MNT .', 'COND NOT MNT 2612060600-2612061300.') }),
    changed(brief, { text: brief.text + ' EXC EMERGENCY' }),
    changed(brief, { schedule: 'DLY 0500-1300' }),
    changed(brief, { startsAt: brief.startsAt! + 60_000, effectiveStart: '202612060115' }),
    changed(brief, { endsAt: brief.endsAt! + 60_000, effectiveEnd: '202612070115' }),
    changed(brief, { endKind: 'estimated' }),
    changed(brief, { year: '2025' }), changed(brief, { number: '52' }),
    changed(brief, { changeType: 'R' }), changed(brief, { lifecycle: 'unknown' }),
    changed(brief, { referred: { series: 'A', number: '1208', year: '2026' } }),
    changed(brief, { locations: ['DEN'] }), changed(brief, { icaoLocations: ['KDEN'] }),
    ...['LOCAL_FORMAT', 'OTHER:ICAO'].flatMap(type => [
      translated(brief, type, text => text.replace('2612060500', '2612060600')),
      translated(brief, type, text => text.replace('2612060114', '2612060115')),
      translated(brief, type, text => text.replace('12/051', '11/051')),
      translated(brief, type, text => text + ' UNKNOWN FOOTER'),
    ]),
    ...['ZDV/Q', '4109N', 'KCYS B)', '2612070114', 'IV/M/A', 'QMXXX'].map(value =>
      translated(brief, 'OTHER:ICAO', text => text.replace(value, ({
        'ZDV/Q': 'ZAB/Q', '4109N': '4110N', 'KCYS B)': 'KDEN B)', '2612070114': '2612070115',
        'IV/M/A': 'IV/BO/A', QMXXX: 'QMXLC',
      } as Record<string, string>)[value]!))),
    translated(brief, 'OTHER:ICAO', text => text.replace('NOTAMR Q)', 'NOTAMR 12/050 Q)')),
    translated(full, 'OTHER:ICAO', text => text.replace('A1209/26', 'A1210/26')),
    changed(brief, { translations: [...brief.translations, { type: 'UNKNOWN', text: 'unsupported content' }] }),
  ];
  for (const variant of contrary) for (const result of deliveries([full, brief, variant])) {
    assert.equal(result.records.length, 0, JSON.stringify(variant)); assert.equal(result.issues?.length, 1);
    assert.equal(collectNotamRecords(result, [full, brief]).issues?.length, 1);
    assert.equal(rebaseNotamRecords(result, [full], full.updatedAt).issues?.length, 1);
  }
});

test('recovery needs complete native and modern conversion evidence and preserves bounded uncertainty', () => {
  for (const variants of [
    [full, brief].map(r => changed(r, { translations: r.translations.filter(t => t.type !== 'LOCAL_FORMAT') })),
    [full, brief].map(r => changed(r, { translations: r.translations.filter(t => t.type !== 'OTHER:ICAO') })),
    [changed(full, { translations: brief.translations }), brief],
  ]) {
    // Exact duplicate source records need no proof. Require a differing primary
    // or rendering here so absence of evidence actually exercises comparison.
    const result = resolveNotamRevision(variants);
    assert.equal(result.kind, 'unresolved');
  }
  const truncated = collectNotamRecords({ records: [], issues: [{ ...issues[0]!, variantsTruncated: true }] }, [full, brief]);
  assert.equal(truncated.issues?.length, 1); assert.equal(truncated.records.length, 0);
  const invalid = [full, brief].map(r => changed(r, {
    text: r.text.replace('2612061300', '2612060400'),
    translations: r.translations.map(t => ({ ...t, text: t.text.replace('2612061300', '2612060400') })),
  }));
  assert.equal(resolveNotamRevision(invalid).kind, 'unresolved');
});

test('intact native source spans recover an empty primary field without synthesizing text', () => {
  const variants = [changed(full, { text: brief.text }), brief];
  for (const result of deliveries(variants)) {
    assert.deepEqual(result.issues ?? [], []); assert.equal(result.records[0]!.text, full.text);
    assert.ok(result.records[0]!.translations.some(t => t.text.endsWith(result.records[0]!.text)));
    assert.equal(collectNotamRecords(result, variants), result);
  }
});

test('field extraction preserves missing-field states without weakening complete-notice parsing', () => {
  for (const record of [full, brief]) {
    const raw = record.translations.find(t => t.type === 'LOCAL_FORMAT')!.text;
    assert.equal(parseLocalNotice(raw).ok, false);
    const local = parseLocalFields(raw); assert.ok(local.ok);
    assert.equal(local.value.validity, 'absent'); assert.equal(local.value.notice.start, '');
    assert.equal(local.value.notice.body, full.text);
    const { representation, segments } = local.value.notice;
    assert.equal(representation.source.slice(segments[0]!.start, segments[0]!.end), full.text);
  }
  const legacy = brief.translations.find(t => t.type === 'OTHER:ICAO')!.text;
  assert.equal(parseIcaoNotice(legacy).ok, false);
  const conversion = parseIcaoConversion(legacy); assert.ok(conversion.ok);
  assert.equal(conversion.value.reference, 'absent'); assert.equal(conversion.value.notice.change, 'R');
  assert.equal(conversion.value.notice.reference, ''); assert.equal(conversion.value.notice.start, '2612060114');
  for (const source of [legacy.replace('NOTAMR', 'NOTAMC'), legacy.replace('12/051', 'A1209/26'),
    legacy.replace(' C)', ' X)'), legacy + ' F) SFC F) GND']) assert.equal(parseIcaoConversion(source).ok, false);
});

// Invented source profiles, independent of the captured CYS body. Full native
// text can remain opaque: these test field evidence, not aviation interpretation.
function fieldPair(classification: 'DOMESTIC' | 'FDC', body: string, end: string, mask: number): [NotamRecord, NotamRecord] {
  const localHeader = classification === 'FDC' ? '!FDC 6/1051 CYS' : '!CYS 12/051 CYS';
  const schedule = 'DLY 0500-1300';
  return [0, 1].map(i => {
    const omitted = i === 1 && !!(mask & 2);
    const interval = mask & 1 && i === 0 ? ` 2612060114-${end}` : '';
    const local = `${localHeader} ${body}${interval}`;
    const icao = `A1209/26 NOTAMN Q) KZDV/QXXXX/${i ? 'IV/BO/A' : '//'}/000/999/4109N10448W005 A) KCYS B) 2612060114 C) ${end}`
      + (omitted ? '' : ` D) ${schedule}`) + ` E) ${body}`;
    return changed(full, { classification, accountability: classification === 'FDC' ? 'FDC' : 'CYS',
      number: classification === 'FDC' ? i ? '01051' : '1051' : i ? '0051' : '51',
      text: i ? body.replaceAll(' ', '\n ') : body,
      effectiveEnd: end === 'PERM' ? 'PERM' : '20' + end.replace('EST', ''),
      endsAt: end === 'PERM' ? null : full.endsAt, endKind: end === 'PERM' ? 'permanent' : end.endsWith('EST') ? 'estimated' : 'fixed',
      schedule: omitted ? '' : schedule,
      ...(mask & 4 && i === 1 ? { effectiveStart: new Date(full.startsAt!).toISOString() } : {}),
      ...(mask & 8 && i === 1 ? { icaoLocations: [] } : {}),
      translations: [{ type: 'LOCAL_FORMAT', text: i ? `<pre>\n${local.replaceAll('.', '&#46;')}\n</pre>` : local },
        { type: 'OTHER:ICAO', text: icao }],
    });
  }) as [NotamRecord, NotamRecord];
}

test('native field evidence composes across classes, opaque bodies, validity, schedules, scopes and sparse delivery', () => {
  const bodies = ['RWY 09/27 CLSD EXC EMERG.', 'COM REMOTE RADIO 123.45 U/S.',
    'OBST CRANE UNKNOWN LOCAL DESCRIPTION. DO NOT DISCARD THIS TEXT.', 'IAP RNAV (GPS) RWY 09 AMDT 2...NOTE: TEST ONLY.'];
  for (const classification of ['DOMESTIC', 'FDC'] as const) for (const body of bodies)
    for (const end of ['2612070114', '2612070114EST', 'PERM']) for (let mask = 0; mask < 16; mask++) {
      const pair = fieldPair(classification, body, end, mask);
      const sparse = changed(pair[1], { translations: [], icaoLocations: [] });
      for (const result of deliveries([...pair, sparse])) {
        const context = JSON.stringify({ classification, body, end, mask, issues: result.issues });
        assert.deepEqual(result.issues ?? [], [], context); assert.equal(result.records.length, 1);
        const resolved = result.records[0]!;
        assert.equal(resolved.text.replace(/\s+/g, ' '), body); assert.equal(resolved.schedule, 'DLY 0500-1300');
        assert.equal(resolved.endKind, pair[0].endKind);
        assert.equal(resolved.sourceUpdatedAt, pair[0].sourceUpdatedAt);
        for (const translation of pair.flatMap(r => r.translations))
          assert.ok(resolved.translations.some(t => t.type === translation.type && t.text === translation.text));
        assert.equal(collectNotamRecords(result, [...pair, sparse]), result);
      }
    }
});

test('captured APRON subject omissions compose with monitoring fields without losing native wording', () => {
  for (const { issue } of subjectCases) {
    const variants = [...issue.variants].sort((a, b) => b.text.length - a.text.length);
    assertRecovered(variants);
    const xml: NotamRecord[] = [];
    for (const record of variants) {
      const parser = createNotamXmlParser(value => xml.push(value), { count: 1, snapshotAt: fixture.checkedAt });
      parser.write(aixm(record)); parser.finish();
    }
    assertRecovered(xml);
  }
});

test('conversion subject fields compose across surfaces while every other word and supplied code constrains them', () => {
  for (const [subject, code] of [['AD', 'QFAXX'], ['APRON', 'QMNXX'], ['RWY', 'QMRXX'], ['TWY', 'QMXXX']]) {
    for (const remainder of ['TEST AREA CLSD EXC EMERG. RMK TWY A OPEN.',
      'TEST AREA FICON WET OBS AT 2612060114. COND NOT MNT 2612060500-2612061300. RMK TWY A OPEN.']) {
      const body = subject + ' ' + remainder;
      const pair = [full, brief].map((r, i) => changed(r, {
        text: i ? body.replace('2612060500-2612061300', '') : body,
        translations: r.translations.map(t => ({ ...t, text: t.text.replace('QMXXX', code!)
          .replace(/TWY C FICON.*$/, t.type === 'OTHER:ICAO' && i ? remainder.replace('0114.', '0114') : body) })),
      }));
      assertRecovered(pair);
      const sparse = changed(pair[1]!, { translations: [] });
      for (const result of deliveries([...pair, sparse])) assert.deepEqual(result.issues ?? [], []);
      const contrary = [
        translated(pair[1]!, 'OTHER:ICAO', text => text.replace(' E) ', ' E) OBST ')),
        translated(pair[1]!, 'OTHER:ICAO', text => text.replace('TWY A OPEN', 'TWY B OPEN')),
        translated(pair[1]!, 'OTHER:ICAO', text => text.replace(' EXC EMERG', '')),
        translated(pair[1]!, 'LOCAL_FORMAT', text => text.replace(body, remainder)),
        changed(pair[1]!, { text: pair[1]!.text.slice(subject!.length + 1) }),
      ].filter(r => r.revision !== pair[1]!.revision);
      for (const variant of contrary) for (const result of deliveries([...pair, variant])) {
        assert.equal(result.issues?.length, 1);
        assert.equal(collectNotamRecords(result, pair).issues?.length, 1);
      }
      for (const badCode of ['QXXXX', 'QOBXX', subject === 'APRON' ? 'QMRXX' : 'QMNXX', '']) {
        const wrong = pair.map(r => translated(r, 'OTHER:ICAO', text => text.replace(code!, badCode)));
        for (const result of deliveries(wrong)) assert.equal(result.issues?.length, 1);
      }
      // No complete, unabridged N conversion remains to corroborate the native body.
      const noWitness = pair.map(r => translated(r, 'OTHER:ICAO', text => text.replace(' E) ' + subject + ' ', ' E) ')));
      for (const result of deliveries(noWitness)) assert.equal(result.issues?.length, 1);
    }
  }
});

test('proved conversion schedules are published even when both structured schedules are equally incomplete', () => {
  for (const schedule of ['', 'DLY']) {
    const pair = [full, brief].map(r => translated(changed(r, { schedule }), 'OTHER:ICAO',
      text => text.replace(/\s+E\)/, ' D) DLY 0500-1300 E)')));
    const evidence = evaluateNativeFields(pair); assert.equal(evidence?.outcome, 'proved');
    assert.equal(evidence?.outcome === 'proved' && evidence.schedule, 'DLY 0500-1300');
    for (const result of deliveries(pair)) {
      assert.deepEqual(result.issues ?? [], []);
      assert.equal(result.records[0]!.schedule, 'DLY 0500-1300');
      assert.equal(collectNotamRecords(result, pair), result);
      for (const record of pair) assert.equal(rebaseNotamRecords(result, [record], record.updatedAt).records[0]!.schedule, 'DLY 0500-1300');
    }
    const contrary = changed(pair[1]!, { schedule: 'DLY 0600-1300' });
    for (const result of deliveries([...pair, contrary])) assert.equal(result.issues?.length, 1);
  }
});

test('monitoring fields work across movement areas, opaque conditions and Q codes without dropping surrounding content', () => {
  for (const [surface, q] of [['RWY 18', 'QMRXX'], ['APRON NORTH RAMP', 'QMNXX'], ['TWY A, A1 AND B BTN RWY 09/27 AND TWY C', 'QMXXX']]) {
    const body = `${surface} FICON 50 PCT 1/8IN WET SN OVER ICE OBS AT 2612060114. COND NOT MNT 2612060500-2612061300. RMK PRESERVE 123.45.`;
    const variants = [full, brief].map((r, i) => changed(r, {
      text: i ? body.replace('2612060500-2612061300', '') : body,
      translations: r.translations.map(t => ({ ...t, text: t.text.replace('QMXXX', q!)
        .replace(/TWY C FICON.*$/, t.type === 'OTHER:ICAO' && i ? body.replace('0114.', '0114') : body) })),
    }));
    assertRecovered(variants);
    for (const mutation of [(text: string) => text.replace('50 PCT', '75 PCT'),
      (text: string) => text.replace('123.45', '123.55'), (text: string) => text.replace('. RMK PRESERVE 123.45.', '.')]) {
      const contrary = translated(variants[1]!, 'LOCAL_FORMAT', mutation);
      for (const result of deliveries([...variants, contrary])) assert.equal(result.issues?.length, 1);
    }
  }
  const earlierObservation = [full, brief].map(r => changed(r, {
    text: r.text.replace('OBS AT 2612060114', 'OBS AT 2612060100'),
    translations: r.translations.map(t => ({ ...t, text: t.text.replace('OBS AT 2612060114', 'OBS AT 2612060100') })),
  }));
  assertRecovered(earlierObservation);
});

test('native field comparison decodes exactly one entity layer across primary and parsed bodies', () => {
  for (const classification of ['DOMESTIC', 'FDC'] as const) {
    const pair = fieldPair(classification, 'RWY 09/27 RMK LIMIT &lt; 5.', '2612070114', 14);
    const nested = pair.map(r => changed(r, { translations: r.translations.map(t => ({ ...t,
      text: t.text.replaceAll('&lt;', '&amp;lt;') })) }));
    for (const result of deliveries(nested)) assert.equal(result.issues?.length, 1);
    const literal = fieldPair(classification, 'RWY 09/27 RMK LITERAL &amp;lt;.', '2612070114', 14);
    for (const result of deliveries(literal)) {
      assert.deepEqual(result.issues ?? [], []);
      assert.equal(result.records[0]!.text.replace(/\s+/g, ' '), literal[0].text);
    }
  }
});

test('diagnostics distinguish omitted, contradictory and unsupported evidence without a separate health allowance', () => {
  const good = evaluateNativeFields([full, brief]); assert.equal(good?.outcome, 'proved');
  assert.ok(good?.fields.some(f => f.field === 'body' && f.state === 'omitted'));
  assert.ok(good?.fields.some(f => f.field === 'validity' && f.state === 'omitted'));
  for (const [variant, field, state] of [
    [translated(full, 'OTHER:ICAO', text => text.replace('2612070114', '2612070115')), 'validity', 'contradictory'],
    [translated(full, 'OTHER:ICAO', () => 'UNSUPPORTED ENVELOPE'), 'syntax', 'unsupported'],
  ] as const) {
    const result = collectNotamRecords({ records: [] }, [brief, variant]);
    const issue = result.issues![0]!;
    const classification = classifyNotamIssue(issue, fixture.checkedAt); assert.equal(classification.blocking, true);
    const summary = describeNotamIssue(issue, classification);
    assert.ok(summary.comparisons.some(c => c.nativeFields?.some(f => f.field === field && f.state === state)));
  }
});

test('native field composition preserves positive cancellation and rejects contrary schedules and unknown conversions', () => {
  for (const classification of ['DOMESTIC', 'FDC'] as const) {
    const pair = fieldPair(classification, 'RWY 09/27 CLSD EXC EMERG.', '2612070114', 14);
    const cancelled = changed(pair[1], { lifecycle: 'cancelled', canceledAt: pair[1].sourceUpdatedAt });
    for (const result of deliveries([...pair, cancelled])) {
      assert.deepEqual(result.issues ?? [], []); assert.equal(result.records[0]!.lifecycle, 'cancelled');
      assert.equal(collectNotamRecords(result, pair).records[0]!.lifecycle, 'cancelled');
    }
    const contrary = [changed(pair[1], { schedule: 'DLY 0600-1300' }),
      translated(pair[0], 'OTHER:ICAO', text => text.replace('0500-1300', '0600-1300')),
      translated(pair[1], 'OTHER:ICAO', text => text.replace('NOTAMN', 'NOTAMR A1208/26')),
      changed(pair[1], { translations: [...pair[1].translations, { type: 'OTHER:ICAO', text: 'UNPARSED' }] })];
    for (const variant of contrary) for (const result of deliveries([...pair, variant])) {
      assert.equal(result.issues?.length, 1); assert.equal(collectNotamRecords(result, pair).issues?.length, 1);
    }
  }
});

test('authenticated restart recovers corroborated fields while retaining real conflicts and source clocks/admission', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'notam-native-fields-')), state = join(directory, 'production');
  t.after(() => rm(directory, { recursive: true, force: true }));
  const now = fixture.checkedAt;
  const clocks = { checkedAt: now, watermark: now, fullSyncAt: now - 600_000, baselineAt: now - 660_000 };
  const asIssue = (id: string, variants: NotamRecord[]): NotamSourceIssue => ({ ...issues[0]!, id,
    variants: variants.map(r => changed(r, { id, sourceId: 'NMS_ID_' + id })) });
  const fdc = asIssue('1111111111111111', fieldPair('FDC', 'IAP RNAV (GPS) RWY 09 AMDT 2...TEST NOTE.', '2612070114', 14));
  const contrary = asIssue('2222222222222222', [full,
    translated(brief, 'OTHER:ICAO', text => text.replace('2612061300', '2612061400'))]);
  const schedulePair = [full, brief].map(r => translated(r, 'OTHER:ICAO',
    text => text.replace(/\s+E\)/, ' D) DLY 0500-1300 E)')));
  const omittedSchedule = asIssue('3333333333333333', schedulePair);
  const retained = [...issues, ...subjectCases.map(c => c.issue), fdc, contrary, omittedSchedule];
  const store = new NotamStore(state, 'production', () => now);
  try {
    await store.restore(); await store.admission.reserve('bulk');
    await store.publish({ schemaVersion: 2, environment: 'production', ...clocks, complete: true, records: [], issues: retained });
  } finally { await store.close(); }
  const budget = await readFile(join(state, 'budget.json'), 'utf8');
  for (let restart = 0; restart < 2; restart++) {
    const service = createNotamService({ enabled: true, environment: 'production', directory,
      credentials: { clientId: 'fixture', clientSecret: 'fixture' } }, {
      now: () => now, signal: new AbortController().signal, fetch: async () => assert.fail('Restore must not fetch'),
    });
    try {
      await service.restore(); assert.equal(service.status.state, 'degraded'); assert.equal(service.status.blockingRecords, 1);
      const snapshot = service.readAirport({ faaId: 'CYS', icaoId: 'KCYS' })!;
      assert.equal(snapshot.contentCoverage, 'incomplete'); assert.equal(snapshot.records.length, 3);
      assert.deepEqual(snapshot.issues?.map(issue => issue.id), [contrary.id]);
      assert.deepEqual(new Set(snapshot.issues?.[0]?.variants), new Set(contrary.variants));
      assert.equal(snapshot.records.find(r => r.id === full.id)!.text, full.text);
      assert.equal(snapshot.records.find(r => r.id === fdc.id)!.schedule, 'DLY 0500-1300');
      assert.equal(snapshot.records.find(r => r.id === omittedSchedule.id)!.schedule, 'DLY 0500-1300');
      for (const { airport, issue } of subjectCases) {
        const recovered = service.readAirport({ faaId: airport })!;
        assert.deepEqual(recovered.issues ?? [], []);
        assert.ok(recovered.records.find(r => r.id === issue.id)?.text.startsWith('APRON '));
      }
      assert.equal(service.sourceIssues?.blocking, 1);
      assert.ok(service.sourceIssues?.samples[0]?.comparisons.some(c => c.nativeFields?.some(f => f.field === 'body' && f.state === 'contradictory')));
      const manifest = JSON.parse(await readFile(join(state, 'current.json'), 'utf8'));
      for (const key of ['checkedAt', 'watermark', 'fullSyncAt', 'baselineAt'] as const) assert.equal(manifest[key], clocks[key]);
      assert.equal(await readFile(join(state, 'budget.json'), 'utf8'), budget);
    } finally { await service.close(); }
  }
});
