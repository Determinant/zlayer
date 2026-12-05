import type { NotamRecord } from '@zlayer/contracts';
import { localKey, icaoEvidence, bindsIcaoIdentityAndInterval } from '../../../src/layers/notams/notice-evidence';
import { equalNotamSchedules, notamScheduleFits, parseNotamSchedule } from '../../../src/layers/notams/schedule';
import { notamTime } from '../../../src/layers/notams/validity';
import { notamCancellationIdentity } from './cancellation-identity';
import { noticeRepresentation } from '../../../src/layers/notams/representation';

const notamTimeFraction = (value: string) => (/\.(\d+)Z$/.exec(value)?.[1] ?? '').padEnd(9, '0');
export const notamNumberContent = (value: string) => /^\d+$/.test(value) ? value.replace(/^0+(?=\d)/, '') : value;

/** NMS source time orders revisions; AIXM counters and retrieval order do not. */
export function compareNotamRevision(next: Pick<NotamRecord, 'updatedAt' | 'sourceUpdatedAt'>,
  previous: Pick<NotamRecord, 'updatedAt' | 'sourceUpdatedAt'>): number {
  return next.updatedAt - previous.updatedAt || notamTimeFraction(next.sourceUpdatedAt).localeCompare(notamTimeFraction(previous.sourceUpdatedAt));
}

/** A source-ID cancellation is an independent event, sometimes later than the
 * unchanged source revision. This predicate grants no cross-identity authority. */
export function hasPositiveNotamCancellation(record: NotamRecord): boolean {
  const canceledAt = notamTime(record.canceledAt);
  return record.lifecycle === 'cancelled' && canceledAt !== null && (canceledAt > record.updatedAt ||
    canceledAt === record.updatedAt && notamTimeFraction(record.canceledAt) >= notamTimeFraction(record.sourceUpdatedAt));
}

const identityFields = ['id', 'classification', 'number', 'series', 'year', 'changeType'] as const;
function identityDifferences(previous: NotamRecord, next: NotamRecord) {
  return identityFields.filter(field => field === 'number'
    ? notamNumberContent(previous.number) !== notamNumberContent(next.number) : previous[field] !== next[field]);
}

/** A complete native or ICAO notice binds the supplied identity and interval.
 * Sparse observations can use that witness; content comparison still checks
 * every supplied body, schedule, location and translation independently. */
function noticeIdentityWitness(record: NotamRecord): boolean {
  if (localKey(record) !== undefined) return true;
  const evidence = icaoEvidence(record, 'aixm');
  return !!evidence?.notices.length && evidence.notices.every(notice => {
    const supplied = parseNotamSchedule(record.schedule), witness = parseNotamSchedule(notice.schedule);
    return bindsIcaoIdentityAndInterval(record, notice) && (equalNotamSchedules(supplied, witness) ||
      witness.kind === 'weekly' && notamScheduleFits(supplied, witness));
  });
}

/** Even a partial leading ICAO R/C header constrains the supplied N. A native
 * witness cannot waive that header or a replacement/cancellation reference. */
function contradictsNewNoticeType(record: NotamRecord): boolean {
  // An explicit original-ID cancellation may render its tombstone as NOTAMC
  // while retaining the original N identity. That event's presentation is not
  // the identity of a separate NOTAMC message and cannot resurrect the notice.
  if (hasPositiveNotamCancellation(record)) return false;
  return record.referred !== null ||
    [record.text, ...record.translations.map(t => t.text)].some(text => {
      const tokens = noticeRepresentation(text, true)?.tokens;
      return /^[A-Z]\d{4}\/\d{2}$/.test(tokens?.[0]?.value ?? '') &&
        /^NOTAM/.test(tokens?.[1]?.value ?? '') && tokens?.[1]?.value !== 'NOTAMN';
    });
}

/** Identity evidence precedes both lifecycle and content decisions. A witnessed
 * omission has the same meaning before and after original-ID cancellation;
 * it establishes neither cancellation authority nor content equivalence. */
export function compareNotamIdentity(previous: NotamRecord, next: NotamRecord) {
  type Proof = 'source-year-omission' | 'source-change-type-omission';
  const fields = identityDifferences(previous, next);
  const unchanged = { before: previous, after: next, fields, proofs: [] as Proof[] };
  // Check supplied N against explicit R/C evidence even before an omission
  // arrives. Otherwise inactive merging could discard the contrary rendering,
  // making a later omission's outcome depend on batch order.
  if ([previous, next].some(record => record.changeType === 'N') && [previous, next].some(contradictsNewNoticeType))
    return { ...unchanged, fields: [...new Set([...fields, 'changeType' as const])] };
  if (!fields.length || compareNotamRevision(previous, next) !== 0 ||
    fields.some(field => field !== 'year' && field !== 'changeType')) return unchanged;
  const yearOmitted = fields.includes('year'), typeOmitted = fields.includes('changeType');
  const year = previous.year || next.year, changeType = previous.changeType || next.changeType;
  if (yearOmitted && (previous.year && next.year || !/^\d{4}$/.test(year)) ||
    typeOmitted && (previous.changeType && next.changeType || changeType !== 'N')) return unchanged;

  // Propose only values actually supplied by this revision. Validate all needed
  // omissions together: year and type witnesses can depend on each other, but
  // neither is committed unless its own evidence requirement succeeds.
  const view = (record: NotamRecord) => record.year === year && record.changeType === changeType
    ? record : { ...record, year, changeType };
  const before = view(previous), after = view(next), records = [before, after];
  const witness = () => records.some(noticeIdentityWitness);
  if (typeOmitted) {
    // A native envelope does not spell N/R/C. Its complete binding may confirm
    // the supplied N, never infer a type or grant cancellation authority.
    if (records.some(record => !(record.lifecycle === 'active' && !record.canceledAt || hasPositiveNotamCancellation(record)))) return unchanged;
    const retained = records.some(record => record.sourceChangeTypes?.includes('') && record.sourceChangeTypes.includes('N'));
    if (!retained && !witness()) return unchanged;
  }
  if (yearOmitted) {
    const retained = records.some(record => record.sourceYears?.includes('') && record.sourceYears.includes(year));
    if (!retained && !records.some(record => hasPositiveNotamCancellation(record) || notamCancellationIdentity(record).witness) &&
      !witness()) return unchanged;
  }
  return { before, after, fields: [], proofs: [
    ...(yearOmitted ? ['source-year-omission' as const] : []),
    ...(typeOmitted ? ['source-change-type-omission' as const] : []),
  ] };
}
