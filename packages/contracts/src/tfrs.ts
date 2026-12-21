import { isRecord } from './validation.js';

export const TFR_REFRESH_MS = 180_000;
export const TFR_STALE_MS = 2 * TFR_REFRESH_MS;
/** Index checks cannot renew the age of independently downloaded XML detail. */
export const TFR_DETAIL_REFRESH_MS = 15 * 60_000;
export const TFR_MAX_BYTES = 8 * 1024 * 1024;
export const TFR_MAX_NOTICES = 1000;
export type TfrWindow = { startsAt: number; endsAt: number | null;
  daily?: { startSeconds: number; endSeconds: number; days: number[] } };
type TfrPolygon = { type: 'Polygon'; coordinates: [number, number][][] };
export type TfrArea = { id: string; name: string; lower: string; upper: string;
  /** Great-circle edges are densified. Longitudes unwrap within one <180° local interval. */
  geometry: TfrPolygon | null;
  /** Keep derived boundaries separate so older readers cannot show them as FAA graphics. */
  textGeometry?: TfrPolygon;
  /** The XML contained shape data that could not be rendered. */
  boundaryUnsupported?: true;
  /** Null means the published schedule could not be interpreted. */
  windows: TfrWindow[] | null };
export type TfrIndexEntry = { id: string; modifiedAt: number; title: string; type: string; facility: string; state: string;
  /** Explicit null gid in the FAA index. An omitted gid provides no evidence. */
  noGraphic?: true };
/** Conflicting source evidence, never a confirmed activation window. */
export type TfrValidityConflict = { checkedAt: number; startsAt: number; endsAt: number | null; rawValidity: string; text: string };
export type TfrSourceIssue = TfrIndexEntry & { reason: 'detail-unavailable' | 'detail-invalid'; retainedCheckedAt: number | null;
  validityConflict?: TfrValidityConflict };
export type TfrNotice = TfrIndexEntry & {
  /** Detail acquisition start. Absent in legacy snapshots; never infer it from the index. */
  detailCheckedAt?: number;
  startsAt: number; endsAt: number | null; text: string; areas: TfrArea[] };
export type TfrSnapshot = { schemaVersion: 1; source: 'FAA-TFR'; checkedAt: number; notices: TfrNotice[]; error?: string;
  /** Every failed index member remains explicit. Older detail may be retained at its original check time. */
  issues?: TfrSourceIssue[] };

// Earlier schema-1 readers reject the whole snapshot if a retained detail
// postdates the index. Keep the original clocks and the required error. Move
// the entire list together so a legacy reader cannot qualify only a subset
// as harmless source conflicts while overlooking another failed recheck.
export type TfrDocument = TfrSnapshot & { recheckIssues?: TfrSourceIssue[] };
export function encodeTfrSnapshot(snapshot: TfrSnapshot): TfrDocument {
  if (!snapshot.issues?.length) return snapshot;
  const { issues, ...rest } = snapshot;
  return issues.some(issue => issue.retainedCheckedAt !== null && issue.retainedCheckedAt > snapshot.checkedAt)
    ? { ...rest, recheckIssues: issues } : snapshot;
}

/** Normalize a validated document at the HTTP and persistence boundaries. */
export function decodeTfrSnapshot(document: TfrDocument): TfrSnapshot {
  if (!document.recheckIssues) return document;
  const { recheckIssues, ...rest } = document;
  return { ...rest, issues: recheckIssues };
}

const time = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v < 8.64e15;
const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;
const span = (v: Record<string, unknown>) => time(v.startsAt) && (v.endsAt === null || time(v.endsAt) && v.endsAt > v.startsAt);

/** Validate the calendar and ordering before treating a disagreement as two
 * source windows. Keep the original digits, including FAA end-of-day 2400. */
export function tfrValidityFooter(text: string) {
  const match = /(?:^|\D)(\d{10})-(\d{10}|PERM)(?:\s+END PART \d+ OF \d+)?\.?\s*$/.exec(text);
  if (!match) return;
  function timestamp(value: string) {
    const day = `20${value.slice(0, 2)}-${value.slice(2, 4)}-${value.slice(4, 6)}`;
    const midnight = Date.parse(day + 'T00:00:00Z');
    const minutes = Number(value.slice(8)), offset = 60 * Number(value.slice(6, 8)) + minutes;
    if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== day || minutes >= 60 || offset > 1440) return NaN;
    return midnight + offset * 60_000;
  }
  const start = match[1]!, end = match[2]!;
  const startsAt = timestamp(start), endsAt = end === 'PERM' ? null : timestamp(end);
  if (!(startsAt < (endsAt ?? Infinity))) return;
  return { startsAt, endsAt, rawValidity: start + '-' + end };
}

export function tfrValidityStamp(startsAt: number, endsAt: number | null) {
  const stamp = (t: number) => new Date(t).toISOString().replace(/\D/g, '').slice(2, 12);
  return stamp(startsAt) + '-' + (endsAt === null ? 'PERM' : stamp(endsAt));
}

function validityConflict(v: unknown): v is TfrValidityConflict {
  return isRecord(v) && time(v.checkedAt) && span(v) && text(v.text, 256 * 1024) && typeof v.rawValidity === 'string' &&
    tfrValidityFooter(v.text)?.rawValidity === v.rawValidity && v.rawValidity !== tfrValidityStamp(v.startsAt as number, v.endsAt as number | null);
}
function window(v: unknown): v is TfrWindow {
  if (!isRecord(v) || !span(v)) return false;
  if (v.daily === undefined) return true;
  const d = v.daily;
  return isRecord(d) && [d.startSeconds, d.endSeconds].every(n => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < 86400) &&
    Array.isArray(d.days) && d.days.length > 0 && d.days.length <= 7 && new Set(d.days).size === d.days.length &&
    d.days.every(n => Number.isInteger(n) && n >= 0 && n <= 6);
}
function area(v: unknown): v is TfrArea {
  if (!isRecord(v) || !text(v.id, 128) || !text(v.name, 256) || !text(v.lower, 128) || !text(v.upper, 128) ||
    !(v.windows === null || Array.isArray(v.windows) && v.windows.length > 0 && v.windows.length <= 128 && v.windows.every(window))) return false;
  if (v.boundaryUnsupported !== undefined) return v.boundaryUnsupported === true && v.geometry === null && v.textGeometry === undefined;
  if (v.textGeometry !== undefined && v.geometry !== null) return false;
  if (v.geometry === null && v.textGeometry === undefined) return true;
  const g = v.geometry ?? v.textGeometry;
  return isRecord(g) && g.type === 'Polygon' && Array.isArray(g.coordinates) && g.coordinates.length > 0 && g.coordinates.length <= 16 &&
    g.coordinates.every(r => Array.isArray(r) && r.length >= 4 && r.length <= 8192 && r.every(p => Array.isArray(p) && p.length === 2 &&
      p.every(n => typeof n === 'number' && Number.isFinite(n)) && Math.abs(p[0]) <= 540 && Math.abs(p[1]) <= 85) &&
      Math.abs(r[0][0]) <= 180 && Math.max(...r.map(p => p[0])) - Math.min(...r.map(p => p[0])) < 180 &&
      r[0][0] === r.at(-1)[0] && r[0][1] === r.at(-1)[1]);
}
export function isTfrIndexEntry(v: unknown): v is TfrIndexEntry & Record<string, unknown> {
  return isRecord(v) && typeof v.id === 'string' && /^\d\/\d{4}$/.test(v.id) && time(v.modifiedAt) &&
    text(v.title, 2048) && text(v.type, 128) && text(v.facility, 32) && text(v.state, 64) &&
    (v.noGraphic === undefined || v.noGraphic === true);
}
export function isTfrNotice(v: unknown): v is TfrNotice {
  return isTfrIndexEntry(v) && (v.detailCheckedAt === undefined || time(v.detailCheckedAt)) && span(v) && text(v.text, 256 * 1024) &&
    Array.isArray(v.areas) && v.areas.length <= 128 && v.areas.every(area) && new Set(v.areas.map(a => a.id)).size === v.areas.length &&
    v.areas.every((a, _, areas) => !a.textGeometry || v.noGraphic && areas.length === 1 && a.textGeometry.coordinates.length === 1 &&
      a.lower === 'SFC' && /^[1-9]\d{0,4} ft (AGL|MSL)$/.test(a.upper) && a.windows?.length === 1 && !a.windows[0]!.daily &&
      a.windows[0]!.startsAt === v.startsAt && a.windows[0]!.endsAt === v.endsAt && v.endsAt !== null) &&
    v.areas.every(a => a.windows === null || a.windows.every((w: TfrWindow) => w.startsAt >= (v.startsAt as number) &&
      (v.endsAt === null || w.endsAt !== null && w.endsAt <= (v.endsAt as number))));
}
export function isTfrSnapshot(v: unknown): v is TfrDocument {
  if (!isRecord(v) || v.schemaVersion !== 1 || v.source !== 'FAA-TFR' || !time(v.checkedAt) ||
    !(v.error === undefined || text(v.error, 128)) ||
    !Array.isArray(v.notices) || v.notices.length > TFR_MAX_NOTICES || !v.notices.every(isTfrNotice) ||
    new Set(v.notices.map(n => n.id)).size !== v.notices.length) return false;
  const recheck = v.recheckIssues !== undefined;
  if (recheck && v.issues !== undefined) return false;
  const issues = recheck ? v.recheckIssues : v.issues;
  if (issues === undefined) return true; // Legacy complete snapshots remain readable.
  if (!Array.isArray(issues) || issues.length > TFR_MAX_NOTICES || issues.length && !v.error) return false;
  const notices = new Map(v.notices.map(n => [n.id, n]));
  const ids = new Set<string>();
  let postIndex = false;
  for (const issue of issues) {
    if (!isTfrIndexEntry(issue) || ids.has(issue.id) ||
      issue.reason !== 'detail-unavailable' && issue.reason !== 'detail-invalid') return false;
    if (issue.validityConflict !== undefined && (issue.reason !== 'detail-invalid' || !validityConflict(issue.validityConflict))) return false;
    ids.add(issue.id);
    const retained = notices.get(issue.id);
    if (retained) {
      // XML can be rechecked after this index. Only legacy details lack their
      // own clock, so only those need the index as an upper bound.
      if (retained.detailCheckedAt !== undefined) {
        if (issue.retainedCheckedAt !== retained.detailCheckedAt) return false;
        if (retained.detailCheckedAt > v.checkedAt) postIndex = true;
      } else if (issue.retainedCheckedAt !== null && (!time(issue.retainedCheckedAt) || issue.retainedCheckedAt > v.checkedAt)) return false;
    } else if (issue.retainedCheckedAt !== null) return false;
  }
  return (!recheck || postIndex) && new Set([...notices.keys(), ...ids]).size <= TFR_MAX_NOTICES;
}
