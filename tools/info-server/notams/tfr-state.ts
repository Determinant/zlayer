import { encodeTfrSnapshot, isRecord, isTfrSnapshot, TFR_MAX_BYTES, type TfrSnapshot } from '@zlayer/contracts';

/** Rollback collectors need every issue for retry. Older releases understand
 * unknown ages but reject a retained XML time newer than the index. Keep the
 * exact clocks separately inside the same checksummed private document. */
export function serializeTfrState(value: TfrSnapshot): string {
  if (!isTfrSnapshot(value) || value.recheckIssues) throw new Error('Invalid TFR snapshot');
  const wire = encodeTfrSnapshot(value);
  let data = JSON.stringify(wire);
  if (Buffer.byteLength(data) > TFR_MAX_BYTES) throw new Error('TFR snapshot too large');
  if (!wire.recheckIssues) return data;

  const clocks = new Map<string, number>();
  for (const issue of wire.recheckIssues) {
    if (issue.retainedCheckedAt !== null && issue.retainedCheckedAt > value.checkedAt) clocks.set(issue.id, issue.retainedCheckedAt);
  }
  data = JSON.stringify({ ...value, retainedClocks: Object.fromEntries(clocks),
    notices: value.notices.map(n => clocks.has(n.id) ? { ...n, detailCheckedAt: undefined } : n),
    issues: wire.recheckIssues.map(i => clocks.has(i.id) ? { ...i, retainedCheckedAt: null } : i) });
  if (Buffer.byteLength(data) > TFR_MAX_BYTES) throw new Error('TFR snapshot too large');
  return data;
}

export function parseTfrState(data: string, now: number): TfrSnapshot {
  const saved: unknown = JSON.parse(data);
  if (!isRecord(saved)) throw new Error('Invalid TFR state');
  const { retainedClocks, ...value } = saved;
  if (!isTfrSnapshot(value) || value.recheckIssues) throw new Error('Invalid TFR snapshot');
  if (retainedClocks !== undefined) {
    if (!isRecord(retainedClocks)) throw new Error('Invalid TFR clocks');
    const notices = new Map(value.notices.map(n => [n.id, n]));
    const issues = new Map(value.issues?.map(i => [i.id, i]));
    for (const [id, time] of Object.entries(retainedClocks)) {
      const notice = notices.get(id), issue = issues.get(id);
      if (typeof time !== 'number' || !Number.isSafeInteger(time) || time <= value.checkedAt ||
        !notice || notice.detailCheckedAt !== undefined || issue?.retainedCheckedAt !== null) throw new Error('Invalid retained TFR time');
      notice.detailCheckedAt = time;
      issue.retainedCheckedAt = time;
    }
  }
  const latest = now + 30_000;
  if (value.checkedAt > latest || value.notices.some(n => n.detailCheckedAt !== undefined && n.detailCheckedAt > latest) ||
    value.issues?.some(issue => issue.validityConflict && issue.validityConflict.checkedAt > latest) ||
    [...value.notices, ...(value.issues ?? [])].some(n => n.modifiedAt > value.checkedAt + 60_000)) throw new Error('TFR cache invalid');
  return value;
}
