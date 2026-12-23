import type { NotamRecord } from '@zlayer/contracts';
import { bindsLocalIdentity, domesticNoticeNumber } from './notice-evidence';
import { compareBodyFields, compareConvertedBodyFields, monitoredSurfaceSubject, type BodyFieldComparison } from './notice-body-fields';
import { noticeRepresentation, parseLocalFields, parseIcaoConversion, type LocalNotice } from './representation';
import { noticeIntervalMatches } from './source-text';
import { equalNotamSchedules, parseNotamSchedule, notamScheduleFits, conflictingNotamSchedules } from './schedule';
import { notamTime } from './validity';

type Field = 'identity' | 'validity' | 'schedule' | 'body' | 'conversion-identity' | 'conversion-location' | 'conversion-qualifiers' | 'syntax';
type State = 'agreed' | 'equivalent' | 'omitted' | 'retained' | 'unsupported' | 'contradictory';
export type NativeFieldAssessment = { field: Field; state: State };
export type NativeFieldEvidence = { fields: NativeFieldAssessment[] } & (
  { outcome: 'proved'; body: string; schedule: string } | { outcome: 'unproven' | 'contradictory' });
const fields: Field[] = ['identity', 'validity', 'schedule', 'body', 'conversion-identity', 'conversion-location', 'conversion-qualifiers', 'syntax'];
const rank: Record<State, number> = { agreed: 0, equivalent: 1, omitted: 2, retained: 3, unsupported: 4, contradictory: 5 };
const nativeBody = (notice: LocalNotice) => notice.office === 'FDC'
  ? notice.preamble + notice.subject + notice.subjectSeparator + notice.body : notice.body;
const nativeIdentity = (notice: LocalNotice) => JSON.stringify([notice.office,
  domesticNoticeNumber(notice.number) ?? notice.number, notice.location]);

// A domestic and an international conversion can disagree on Q's FIR while
// independently identifying the same airport in A. Neither FIR supplies a
// lookup scope. Keep both translations and require one FIR per numbering system.
function canRetainFiconFirs(records: readonly NotamRecord[], body: string,
  conversions: readonly { record: NotamRecord; parsed: ReturnType<typeof parseIcaoConversion> }[]): boolean {
  const first = records[0]!, station = first.locations[0];
  if (first.classification !== 'DOMESTIC' || !station || !/^[A-Y][A-Z]{2}$/.test(station)) return false;
  const airport = 'K' + station, subject = monitoredSurfaceSubject(body, first);
  if (!subject || !records.some(r => r.icaoLocations.includes(airport)) || records.some(r =>
    r.locations.length !== 1 || r.locations[0] !== station || r.icaoLocationVariants || r.sourceIcaoLocations ||
    r.icaoLocations.some(location => location !== airport))) return false;
  const firs = new Map<string, string>();
  let airportScope = false;
  for (const { record, parsed } of conversions) {
    if (!parsed.ok) return false;
    const { notice } = parsed.value;
    const [fir, code, , , scope] = notice.q;
    if (notice.change !== 'N' || notice.locations.length !== 1 || notice.locations[0] !== airport ||
      !fir || !/^KZ[A-Z]{2}$/.test(fir) || code !== 'Q' + subject + 'XX' || scope && scope !== 'A') return false;
    const comparison = compareBodyFields(body, notice.body, record);
    if (comparison.outcome !== 'equal' && comparison.rule !== 'observation-separator') return false;
    airportScope ||= scope === 'A';
    const header = domesticNoticeNumber(notice.identity) ? 'domestic' : 'international';
    if (firs.has(header) && firs.get(header) !== fir) return false;
    firs.set(header, fir);
  }
  return airportScope && firs.size === 2;
}

/** Combine field evidence from native notices, their conversions and structured
 * records. Missing fields do not discard other parsed fields. Every supplied
 * assertion is checked; none of these comparisons grants lifecycle, revision or
 * association authority. Existing complete-native precedence remains separate. */
export function evaluateNativeFields(records: readonly NotamRecord[]): NativeFieldEvidence | undefined {
  const first = records[0];
  if (!first || !['DOMESTIC', 'FDC'].includes(first.classification) || records.some(record =>
    record.id !== first.id || record.classification !== first.classification || record.lifecycle !== 'active' ||
    record.changeType !== 'N' || record.series || record.referred || !/^\d{4}$/.test(record.year))) return;
  const locals = records.flatMap(record => record.translations.filter(t => t.type === 'LOCAL_FORMAT')
    .map(t => ({ record, parsed: parseLocalFields(t.text) })));
  const conversions = records.flatMap(record => record.translations.filter(t => t.type === 'OTHER:ICAO')
    .map(t => ({ record, parsed: parseIcaoConversion(t.text) })));
  const locations = new Set(records.flatMap(record => [...record.locations, ...record.icaoLocations]));
  const schedules = [...records.map(record => record.schedule), ...conversions.flatMap(({ parsed }) =>
    parsed.ok ? [parsed.value.notice.schedule] : [])].map(source => ({ source, parsed: parseNotamSchedule(source) }));
  // A complete supplied D field may witness omissions; opaque text is usable
  // only by equality. Missing monitoring hours inside E never enter this list.
  const schedule = schedules.find(value => value.parsed.kind === 'weekly' && value.parsed.window)
    ?? schedules.find(value => value.parsed.kind !== 'empty') ?? schedules[0]!;
  const scheduleWitness = conversions.some(({ parsed }) => parsed.ok && parsed.value.notice.schedule &&
    equalNotamSchedules(parseNotamSchedule(parsed.value.notice.schedule), schedule.parsed));
  // A primary body is preferred for stable presentation. If it lost a named
  // field, an intact native body can supply the original bytes: header removal
  // uses source spans, never reconstruction from interpreted facts.
  const bodies = [...new Set([...records.map(record => record.text), ...locals.flatMap(({ parsed }) => {
    if (!parsed.ok) return [];
    const { representation, segments } = parsed.value.notice;
    const start = representation.tokens[3]?.start, end = segments.at(-1)?.end;
    return start !== undefined && end !== undefined ? [representation.source.slice(start, end)] : [];
  })])];
  let best: NativeFieldEvidence | undefined, bestFailures = Infinity;
  for (const candidate of bodies) {
    const candidateBody = noticeRepresentation(candidate)?.text;
    const states = new Map<Field, State>(fields.map(field => [field, 'agreed']));
    const mark = (field: Field, state: State) => { if (rank[state] > rank[states.get(field)!]) states.set(field, state); };
    // Parsed fields have already decoded one entity layer; raw primary bodies
    // enter through noticeRepresentation below, exactly once as well.
    const compareBody = (source: string | undefined, record: NotamRecord, conversionCode?: string) => {
      const comparison: BodyFieldComparison = candidateBody === undefined || source === undefined
        ? { outcome: 'unsupported' } : conversionCode === undefined ? compareBodyFields(candidateBody, source, record)
          : compareConvertedBodyFields(candidateBody, source, record, conversionCode);
      if (comparison.outcome !== 'equal') mark('body', comparison.outcome === 'recovered'
        ? comparison.rule === 'observation-separator' ? 'equivalent' : 'omitted' : comparison.outcome);
      return comparison;
    };
    if (!locals.length || !conversions.length) mark('syntax', 'unsupported');
    if (records.some(record => record.translations.some(t => t.type !== 'LOCAL_FORMAT' && t.type !== 'OTHER:ICAO')))
      mark('syntax', 'unsupported');
    for (const value of schedules) {
      if (equalNotamSchedules(value.parsed, schedule.parsed)) continue;
      if (scheduleWitness && schedule.parsed.kind === 'weekly' && schedule.parsed.window && notamScheduleFits(value.parsed, schedule.parsed))
        mark('schedule', 'omitted');
      else mark('schedule', conflictingNotamSchedules(value.parsed, schedule.parsed) ? 'contradictory' : 'unsupported');
    }
    for (const record of records) {
      compareBody(noticeRepresentation(record.text)?.text, record);
      if (notamTime(record.effectiveStart) !== record.startsAt ||
        record.effectiveEnd !== 'PERM' && notamTime(record.effectiveEnd) !== record.endsAt) mark('validity', 'contradictory');
    }
    let native: LocalNotice | undefined, completeNativeBody = false;
    for (const { record, parsed } of locals) {
      if (!parsed.ok) { mark('syntax', 'unsupported'); continue; }
      const { notice, validity } = parsed.value;
      if (native && nativeIdentity(native) !== nativeIdentity(notice)) mark('identity', 'contradictory');
      native ??= notice;
      if (!bindsLocalIdentity(record, notice)) mark('identity', 'contradictory');
      const body = compareBody(nativeBody(notice), record);
      completeNativeBody ||= body.outcome === 'equal';
      if (validity === 'absent') mark('validity', 'omitted');
      else if (!noticeIntervalMatches(record, notice)) mark('validity', 'contradictory');
    }
    if (!native || !completeNativeBody) mark('body', 'unsupported');
    if (native && records.some(record => !bindsLocalIdentity(record, native!))) mark('identity', 'contradictory');
    let modern = false, completeConvertedBody = false;
    const identities = new Set<string>(), qualifiers = Array.from({ length: 8 }, () => new Set<string>());
    const stations = new Set<string>(), intervals = new Set<string>();
    const qualifierPatterns = [/^[A-Z]{4}$/, /^Q[A-Z]{4}$/, /^(?:I|V|IV)$/, /^[NBOMK]{1,3}$/, /^[AEW]{1,3}$/,
      /^\d{3}$/, /^\d{3}$/, /^\d{4}[NS]\d{5}[EW]\d{3}$/];
    for (const { record, parsed } of conversions) {
      if (!parsed.ok) { mark('syntax', 'unsupported'); continue; }
      const { notice, reference } = parsed.value;
      const domestic = domesticNoticeNumber(notice.identity);
      if (domestic !== undefined) {
        if (record.classification !== 'DOMESTIC' || !native || domestic !== domesticNoticeNumber(native.number))
          mark('conversion-identity', 'contradictory');
      } else {
        identities.add(notice.identity);
        if (!notice.identity.endsWith('/' + record.year.slice(-2))) mark('conversion-identity', 'contradictory');
      }
      if (reference === 'absent') mark('syntax', 'omitted');
      else if (notice.change !== 'N' || notice.reference) mark('conversion-identity', 'contradictory');
      else modern = true;
      if (notice.segments.length !== 1 || notice.lower || notice.upper) mark('syntax', 'unsupported');
      const body = compareBody(notice.body, record, notice.q[1]);
      completeConvertedBody ||= reference === 'not-applicable' && body.outcome === 'equal';
      if (!noticeIntervalMatches(record, notice)) mark('validity', 'contradictory');
      intervals.add(JSON.stringify([notice.start, notice.end]));
      if (!notice.locations.length || notice.locations.some(location => !locations.has(location))) mark('conversion-location', 'contradictory');
      stations.add(JSON.stringify([...notice.locations].sort()));
      notice.q.forEach((value, i) => {
        // A legacy domestic conversion has a three-letter FIR spelling. This
        // comparison is checked against an actually supplied modern Q field;
        // it creates no airport/FIR association and rewrites no source value.
        if (i === 0 && reference === 'absent' && /^[A-Z]{3}$/.test(value)) value = 'K' + value;
        if (!value) {
          if (i >= 1 && i <= 4) mark('conversion-qualifiers', 'omitted');
          else mark('conversion-qualifiers', 'unsupported');
        } else {
          if (!qualifierPatterns[i]!.test(value)) mark('conversion-qualifiers', 'unsupported');
          qualifiers[i]!.add(value);
        }
      });
    }
    if (!modern || !completeConvertedBody) mark('syntax', 'unsupported');
    if (identities.size > 1) mark('conversion-identity', 'contradictory');
    if (qualifiers.some((values, i) => i > 0 && values.size > 1)) mark('conversion-qualifiers', 'contradictory');
    if (qualifiers[0]!.size > 1) mark('conversion-qualifiers',
      candidateBody && canRetainFiconFirs(records, candidateBody, conversions) ? 'retained' : 'contradictory');
    if (stations.size > 1) mark('conversion-location', 'contradictory');
    if (intervals.size > 1) mark('validity', 'contradictory');
    const assessments = fields.map(field => ({ field, state: states.get(field)! }));
    const failures = assessments.filter(({ state }) => rank[state] >= rank.unsupported);
    const outcome = !failures.length ? 'proved' : failures.some(({ state }) => state === 'contradictory') ? 'contradictory' : 'unproven';
    if (outcome === 'proved') return { outcome, body: candidate, schedule: schedule.source, fields: assessments };
    const result: NativeFieldEvidence = { outcome, fields: assessments };
    // Select a failed explanation only. Counting failures never qualifies a
    // candidate or supplies any publication value.
    if (failures.length < bestFailures) { best = result; bestFailures = failures.length; }
  }
  return best;
}
