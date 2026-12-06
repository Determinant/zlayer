import type { NotamRecord } from '@zlayer/contracts';
import { fdcBodyForms, noticeIntervalMatches } from './source-text';
import { equalNotamSchedules, parseNotamSchedule, notamScheduleFits, type WeeklyNotamSchedule } from './schedule';
import { noticeRepresentation, parseIcaoNotice, parseLocalNotice, icaoContentKey, type IcaoContent, type LocalNotice, type Representation } from './representation';
import { compareIcaoQualification } from './notice-qualification';
import { encodingBodySource, utf8BodyWitness } from './notice-encoding';

const bodyContent = (text: string) => noticeRepresentation(text)?.text;
const numberContent = (value: string) => /^\d+$/.test(value) ? value.replace(/^0+(?=\d)/, '') : value;

/** Domestic month/number and international series-number/year are different
 * identities. Padding changes only the decimal number, never the month. */
export function domesticNoticeNumber(value: string): string | undefined {
  const parts = /^(\d{2})\/(\d+)$/.exec(value);
  return parts ? `${parts[1]}/${numberContent(parts[2]!)}` : undefined;
}
export function bindsDomesticLocalNotice(record: NotamRecord, notice: LocalNotice): boolean {
  return record.classification === 'DOMESTIC' && bindsLocalIdentity(record, notice) && noticeIntervalMatches(record, notice);
}

/** Native identity is usable independently of body interpretation or a missing
 * validity suffix. This predicate supplies no content or lifecycle authority. */
export function bindsLocalIdentity(record: NotamRecord, notice: LocalNotice): boolean {
  if (record.series || notice.office !== record.accountability || !record.locations.includes(notice.location)) return false;
  if (record.classification === 'FDC') {
    const [year, number] = notice.number.split('/');
    return notice.office === 'FDC' && /^\d{4}$/.test(record.year) && record.year.endsWith(year!) &&
      numberContent(record.number) === numberContent(number!);
  }
  const identity = domesticNoticeNumber(notice.number);
  return identity !== undefined && record.classification === 'DOMESTIC' &&
    (numberContent(record.number) === identity.split('/')[1] || domesticNoticeNumber(record.number) === identity);
}

function completeLocalNotice(record: NotamRecord, notice: LocalNotice, source: string): boolean {
  const body = bodyContent(record.text);
  if (body === undefined) return false;
  if (record.classification === 'FDC') return !!fdcBodyForms(record, source)?.has(body);
  if (!bindsDomesticLocalNotice(record, notice)) return false;
  if (notice.body === body) return true;
  const schedule = parseNotamSchedule(record.schedule);
  return schedule.kind !== 'empty' && notice.body.startsWith(`${body} `) &&
    equalNotamSchedules(schedule, parseNotamSchedule(notice.body.slice(body.length + 1)));
}

type LocalContent = Readonly<Omit<LocalNotice, 'representation' | 'segments'>>;
export type LocalEvidence = Readonly<{ key: string; notice: LocalContent; intervalOmission: boolean }>;
const localContentKey = (record: NotamRecord, content: LocalContent) => JSON.stringify({ ...content,
  number: record.classification === 'DOMESTIC' ? domesticNoticeNumber(content.number) : content.number });

/** An actual complete native notice witnesses its own terminal interval's
 * omission. The entire remaining header/body must match; an interval inside
 * operational prose never supplies validity. Every retained rendering constrains
 * the proof, including after a merge or authenticated restore. */
function collectLocalEvidence(records: readonly NotamRecord[]): LocalEvidence | undefined {
  const renderings = records.map(record => record.translations.filter(t => t.type === 'LOCAL_FORMAT')
    .map(({ text }) => ({ record, text, parsed: parseLocalNotice(text) })));
  if (renderings.some(local => !local.length)) return;
  const all = renderings.flat();
  const witness = all.find(({ record, text, parsed }) => parsed.ok && completeLocalNotice(record, parsed.value, text));
  if (!witness?.parsed.ok) return;
  const notice = witness.parsed.value;
  if (!records.every(record => completeLocalNotice(record, notice, witness.text))) return;
  const { representation, segments, ...content } = notice;
  const key = localContentKey(witness.record, content);
  const prefix = (view: Representation, end = Infinity) => view.tokens.filter(token => token.end <= end)
    .map((token, i) => i === 1 && witness.record.classification === 'DOMESTIC'
      ? domesticNoticeNumber(token.value) ?? token.value : token.value).join(' ');
  const withoutInterval = prefix(representation, segments.at(-1)!.end);
  let intervalOmission = false;
  for (const { record, text, parsed } of all) {
    if (parsed.ok && completeLocalNotice(record, parsed.value, text)) {
      const { representation: _representation, segments: _segments, ...other } = parsed.value;
      if (localContentKey(record, other) !== key) return;
    } else {
      const view = noticeRepresentation(text, true);
      if (!view || prefix(view) !== withoutInterval) return;
      intervalOmission = true;
    }
  }
  return { key, notice: content, intervalOmission };
}
// Immutable record identity owns this compact evidence. Never retain token
// graphs or change the record's original headers, translations or body.
const localCache = new WeakMap<NotamRecord, LocalEvidence | null>();
export function localEvidence(record: NotamRecord): LocalEvidence | undefined {
  if (localCache.has(record)) return localCache.get(record) ?? undefined;
  const evidence = collectLocalEvidence([record]);
  localCache.set(record, evidence ?? null); return evidence;
}
export const localKey = (record: NotamRecord): string | undefined => localEvidence(record)?.key;
export function sharedLocalEvidence(previous: NotamRecord, next: NotamRecord): LocalEvidence | undefined {
  const before = localEvidence(previous), after = localEvidence(next);
  if (before && after) return before.key === after.key
    ? { ...before, intervalOmission: before.intervalOmission || after.intervalOmission } : undefined;
  return collectLocalEvidence([previous, next]);
}
export function sharedLocalNotice(previous: NotamRecord, next: NotamRecord): boolean {
  return sharedLocalEvidence(previous, next) !== undefined;
}
export const icaoBody = (notice: IcaoContent) => notice.body + (notice.lower ? ` F) ${notice.lower}` : '') + (notice.upper ? ` G) ${notice.upper}` : '');

/** Match only the field boundaries established by a complete parsed notice.
 * Inputs are already lexical views; never decode again or rewrite body prose.
 * Repetition admits complete copies only, including mixed marker spacing. */
export function matchesIcaoBody(body: string | undefined, notice: IcaoContent, maxCopies = 1): boolean {
  if (body === undefined) return false;
  let offset = 0;
  const take = (value: string) => {
    if (!body.startsWith(value, offset)) return false;
    offset += value.length; return true;
  };
  for (let copy = 0; copy < maxCopies; copy++) {
    if (!take(notice.body)) return false;
    for (const [marker, value] of [['F)', notice.lower], ['G)', notice.upper]] as const) {
      if (!value) continue;
      if (!take(` ${marker}`)) return false;
      take(' ');
      if (!take(value)) return false;
    }
    if (offset === body.length) return true;
    if (!take(' ')) return false;
  }
  return false;
}

/** Recognize a distribution annotation, not arbitrary trailing prose. This only
 * segments lexical evidence; the comparison policy must still prove the entire
 * enclosing notice. See source-comparison.md for authority and supported scope. */
const foreignDisclaimers = [
  'UNITED STATES NOTAM OFFICE DISCLAIMS FOREIGN NOTAM ACCURACY OR COMPLETENESS',
  'UNITED STATES NOF DISCLAIMS FOREIGN NOTAM ACCURACY OR COMPLETENESS',
].map(text => text.split(' '));
function distributionContent(view: Representation): { text: string; source: string; annotated: boolean } {
  for (const words of foreignDisclaimers) {
    const at = view.tokens.length - words.length;
    if (at <= 0 || !words.every((word, i) => view.tokens[at + i]!.value === word)) continue;
    // Original bytes, not decoded comparison text, feed the next parser. This
    // avoids double entity decoding and preserves compact marker source spans.
    return { text: view.tokens.slice(0, at).map(token => token.value).join(' '),
      source: view.source.slice(view.tokens[0]!.start, view.tokens[at - 1]!.end), annotated: true };
  }
  return { text: view.text, source: view.source, annotated: false };
}

export type IcaoEvidence = {
  notices: readonly IcaoContent[];
  /** Equality of two envelopes is weaker than authority to correct a field. */
  recordBound: boolean;
  bodyAnnotation: boolean;
  translationAnnotation: boolean;
  bodyEntityLayer: boolean;
  bodyUtf8Latin1?: boolean;
};
// Retain compact comparison contents, never the national dataset's token graph.
const icaoCache = new WeakMap<NotamRecord, IcaoEvidence | null>();
const aixmIcaoCache = new WeakMap<NotamRecord, IcaoEvidence | null>();

export function bindsIcaoIdentityAndInterval(record: NotamRecord, notice: IcaoContent): boolean {
  const number = numberContent(record.number);
  return /^[A-Z]$/.test(record.series) && /^\d{1,4}$/.test(number) && /^\d{4}$/.test(record.year) &&
    record.changeType === notice.change &&
    notice.identity === `${record.series}${number.padStart(4, '0')}/${record.year.slice(-2)}` &&
    notice.locations.some(code => [...record.locations, ...record.icaoLocations].includes(code)) &&
    noticeIntervalMatches(record, notice, true);
}
export function bindsIcaoRecord(record: NotamRecord, notice: IcaoContent): boolean {
  return bindsIcaoIdentityAndInterval(record, notice) &&
    equalNotamSchedules(parseNotamSchedule(notice.schedule), parseNotamSchedule(record.schedule));
}

/** One original clean body and a complete clean ICAO notice witness a single
 * UTF-8/Latin-1 difference. Accumulated evidence can qualify sparse observations,
 * but every supplied body, translation and structured binding still constrains
 * it. These compact views never replace raw translations or source fields. */
export function utf8NoticeEvidence(records: readonly NotamRecord[]): { body: string; notices: IcaoContent[] } | undefined {
  if (!records.length || records.some(record => record.id !== records[0]!.id || record.lifecycle !== 'active' || record.changeType !== 'N')) return;
  for (const candidate of records) {
    const witness = utf8BodyWitness(candidate.text);
    if (!witness) continue;
    let encodingSeen = false, cleanNotice = false, localEnvelope: string | undefined;
    const notices: IcaoContent[] = [];
    const matches = (source: string) => {
      const match = witness.matches(source);
      encodingSeen ||= match === 'encoded';
      return match;
    };
    const complete = records.every(record => matches(record.text) && record.translations.every(translation => {
      if (translation.type === 'OTHER:ICAO') {
        const parsed = parseIcaoNotice(translation.text);
        if (!parsed.ok) return false;
        const { representation: _representation, segments, ...notice } = parsed.value;
        const match = matches(encodingBodySource(parsed.value));
        if (segments.length !== 1 || notice.lower || notice.upper || !match) return false;
        cleanNotice ||= match === 'clean';
        notices.push({ ...notice, body: witness.body });
        return true;
      }
      if (translation.type !== 'LOCAL_FORMAT') return false;
      const parsed = parseLocalNotice(translation.text);
      if (!parsed.ok) return false;
      const { representation: _representation, segments: _segments, ...notice } = parsed.value;
      // A native FDC conversion has its own number; it cannot supply the ICAO
      // identity. Its entire header, location, validity and body still agree.
      if (notice.office !== 'FDC' || !record.locations.includes(notice.location) ||
        !noticeIntervalMatches(record, notice) || !matches(encodingBodySource(parsed.value))) return false;
      const key = JSON.stringify({ ...notice, body: '' });
      if (localEnvelope !== undefined && key !== localEnvelope) return false;
      localEnvelope = key; return true;
    }));
    if (!complete || !cleanNotice || !encodingSeen) continue;
    // Missing structured hours may fit a complete D field. This is the existing
    // omission rule, never permission to choose between supplied schedules.
    if (!records.every(record => notices.every(notice => {
      const supplied = parseNotamSchedule(record.schedule), schedule = parseNotamSchedule(notice.schedule);
      return bindsIcaoIdentityAndInterval(record, notice) && (equalNotamSchedules(supplied, schedule) ||
        schedule.kind === 'weekly' && notamScheduleFits(supplied, schedule));
    }))) continue;
    const schedule = parseNotamSchedule(notices[0]!.schedule);
    if (!notices.every(notice => equalNotamSchedules(parseNotamSchedule(notice.schedule), schedule))) continue;
    const contents = notices.map(notice => ({ ...notice, schedule: '' })), key = icaoContentKey(contents[0]!);
    if (contents.every(notice => icaoContentKey(notice) === key) || compareIcaoQualification(contents))
      return { body: candidate.text, notices };
  }
  return;
}

/** A complete D field may witness missing structured hours independently of
 * timing evaluation. Bind identity/interval/body first, then check every
 * supplied schedule and every retained rendering against that same witness. */
export function sharedIcaoSchedule(previous: NotamRecord, next: NotamRecord): WeeklyNotamSchedule | undefined {
  let witness: WeeklyNotamSchedule | undefined;
  const notices: IcaoContent[] = [];
  const encoding = utf8NoticeEvidence([previous, next]);
  for (const record of [previous, next]) {
    if (record.lifecycle !== 'active' || record.changeType !== 'N') return;
    const evidence = encoding ?? icaoEvidence(record, 'aixm');
    if (!evidence?.notices.length) return;
    for (const notice of evidence.notices) {
      const schedule = parseNotamSchedule(notice.schedule);
      if (!bindsIcaoIdentityAndInterval(record, notice) || schedule.kind !== 'weekly' || !schedule.window ||
        !notamScheduleFits(parseNotamSchedule(record.schedule), schedule)) return;
      if (witness && !equalNotamSchedules(witness, schedule)) return;
      notices.push({ ...notice, schedule: '' }); witness = schedule;
    }
  }
  // Schedule agreement and record binding are established above. Other content
  // must be equal or independently qualified across the complete retained set;
  // a corrected Q field must not invalidate the same complete D-field witness.
  const key = notices[0] && icaoContentKey(notices[0]);
  return notices.every(notice => icaoContentKey(notice) === key) || compareIcaoQualification(notices) ? witness : undefined;
}

/** All supplied ICAO renderings must parse and account for the whole primary
 * body. Never silently skip an unknown or contradictory retained translation.
 * Record binding is separately required for semantic corrections. Unchanged
 * envelopes can prove representation equality even when source metadata itself
 * is inconsistent; this never repairs or chooses between those metadata fields. */
export function icaoEvidence(record: NotamRecord, textKind: 'rendered' | 'aixm' = 'rendered'): IcaoEvidence | undefined {
  // AIXM event:text owns E); F/G remain separate fields in every full translation.
  // Reconciliation accepts that E-only body or the existing complete E-through-G
  // rendering. Client subject recovery keeps its existing rendered-body contract.
  const cache = textKind === 'aixm' ? aixmIcaoCache : icaoCache;
  if (cache.has(record)) return cache.get(record) ?? undefined;
  cache.set(record, null);
  const encoding = textKind === 'aixm' ? utf8NoticeEvidence([record]) : undefined;
  if (encoding) {
    const evidence: IcaoEvidence = { notices: encoding.notices,
      recordBound: encoding.notices.every(notice => bindsIcaoRecord(record, notice)),
      bodyAnnotation: false, translationAnnotation: false, bodyEntityLayer: false, bodyUtf8Latin1: true };
    cache.set(record, evidence); return evidence;
  }
  const translations = record.translations.filter(t => t.type === 'OTHER:ICAO');
  if (!translations.length) return;
  const view = noticeRepresentation(record.text);
  if (!view) return;
  const distribution = record.classification === 'INTL' && record.lifecycle === 'active' && record.changeType === 'N';
  const primary = distribution ? distributionContent(view) : { text: view.text, annotated: false };
  // Some AIXM bodies carry one extra XML-escaping layer relative to their own
  // complete ICAO rendering. Only that independently bound rendering can witness
  // the extra layer; the lexer and rendered-text consumers remain single-layer.
  const nested = textKind === 'aixm' && view.changes.includes('entities') ? noticeRepresentation(view.text) : undefined;
  const notices: IcaoContent[] = [];
  let recordBound = true, translationAnnotation = false, bodyEntityLayer = false;
  for (const { text } of translations) {
    const view = noticeRepresentation(text, true);
    if (!view) return;
    const rendering = distribution ? distributionContent(view) : { source: text, annotated: false };
    const parsed = parseIcaoNotice(rendering.source);
    if (!parsed.ok || parsed.value.change !== 'N') return;
    if (!matchesIcaoBody(primary.text, parsed.value, 32) &&
      !(textKind === 'aixm' && primary.text === parsed.value.body)) {
      const supplied = parseNotamSchedule(record.schedule), schedule = parseNotamSchedule(parsed.value.schedule);
      // Missing hours can fit the complete D witness; the ordinary schedule
      // comparator still must reconcile all observations before publication.
      if (!nested?.changes.includes('entities') || record.translations.some(t => t.type !== 'LOCAL_FORMAT' && t.type !== 'OTHER:ICAO') ||
        !bindsIcaoIdentityAndInterval(record, parsed.value) ||
        !(equalNotamSchedules(supplied, schedule) || schedule.kind === 'weekly' && notamScheduleFits(supplied, schedule)) ||
        !(nested.text === parsed.value.body || matchesIcaoBody(nested.text, parsed.value))) return;
      bodyEntityLayer = true;
    }
    const { representation: _representation, segments: _segments, ...content } = parsed.value;
    recordBound &&= bindsIcaoRecord(record, content);
    translationAnnotation ||= rendering.annotated;
    notices.push(content);
  }
  const evidence = { notices, recordBound, bodyAnnotation: primary.annotated, translationAnnotation, bodyEntityLayer };
  cache.set(record, evidence); return evidence;
}
