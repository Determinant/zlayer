import type { FlightCategory } from './types.js';
import { isTafReport, type TafReport } from './taf.js';
import { isRecord } from './validation.js';

export const STATION_HISTORY_MS = 24 * 3600_000;
export const STATION_HISTORY_GAP_MS = 3 * 60_000;
export const STATION_HISTORY_MAX_ROWS = 2880;
export const STATION_HISTORY_BYTES = 2 * 1024 * 1024;
export type Observation = {
  observedAt: number; receivedAt: number; backfilled?: true; raw: string; category: FlightCategory | null;
  direction: number | 'VRB' | null; speedKt: number | null; gustKt: number | null;
  altimeterInHg: number | null; tempC: number | null; dewpointC: number | null; spreadC: number | null;
  ceilingFt: number | null; ceilingStatus: 'none' | 'unknown' | 'measured';
  visibilitySm: number | null; visibilityText: string | null;
};
export type ForecastEdition = { receivedAt: number; backfilled?: true; report: TafReport };
export type CollectionWindow = { start: number; end: number };
export type ReportKind = 'metar' | 'taf';
export type HistoryImport = { checkedAt: number; status: 'ready' | 'partial' | 'failed' };
export type StationHistory = {
  schemaVersion: 1; station: string; asOf: number;
  metarCoverage: CollectionWindow[]; tafCoverage: CollectionWindow[];
  backfill?: Partial<Record<ReportKind, HistoryImport>>;
  filling?: ReportKind[];
  observations: Observation[]; forecasts: ForecastEdition[];
};

const epoch = (t: unknown): t is number => typeof t === 'number' && Number.isSafeInteger(t) && t > 0 && t <= 8640000000000000;
const measure = (n: unknown, min = -Infinity) => n === null || typeof n === 'number' && Number.isFinite(n) && n >= min;
const direction = (v: unknown) => v === 'VRB' || v === null || typeof v === 'number' && v >= 0 && v <= 360;
function coverage(v: unknown, at: number) {
  let previous = 0;
  return Array.isArray(v) && v.length <= 1441 && v.every(w => {
    if (!isRecord(w) || !epoch(w.start) || !epoch(w.end) || w.start <= previous || w.end < w.start || w.end > at) return false;
    previous = w.end;
    return true;
  });
}

/** Only the station field can identify a report. A later weather token
 * (for example NSC) cannot establish identity. */
export function matchesReportStation(kind: ReportKind, raw: string, station: string): boolean {
  const tokens = raw.trimStart().split(/\s+/, 3).map(t => t.toUpperCase());
  let i = 0;
  if (kind === 'taf' ? tokens[0] === 'TAF' : tokens[0] === 'METAR' || tokens[0] === 'SPECI') i++;
  if (tokens[i] === 'COR' || kind === 'taf' && tokens[i] === 'AMD') i++;
  return tokens[i] === station;
}

export function isHistoryTaf(report: unknown): report is TafReport {
  return isTafReport(report) && report.fcsts.length <= 128 &&
    matchesReportStation('taf', report.rawTAF, report.icaoId);
}

/** One station, UTC milliseconds except for the existing AWC forecast epochs. */
export function isStationHistory(v: unknown): v is StationHistory {
  if (!isRecord(v) || v.schemaVersion !== 1 || typeof v.station !== 'string' || !/^[A-Z0-9]{3,5}$/.test(v.station) ||
      !epoch(v.asOf) || !coverage(v.metarCoverage, v.asOf) || !coverage(v.tafCoverage, v.asOf)) return false;
  const at = v.asOf, start = at - STATION_HISTORY_MS, station = v.station;
  if (v.backfill !== undefined && (!isRecord(v.backfill) || !Object.entries(v.backfill).every(([k, b]) =>
    (k === 'metar' || k === 'taf') && isRecord(b) && epoch(b.checkedAt) && b.checkedAt <= at &&
    (b.status === 'ready' || b.status === 'partial' || b.status === 'failed')))) return false;
  if (v.filling !== undefined && (!Array.isArray(v.filling) || v.filling.length > 2 || new Set(v.filling).size !== v.filling.length ||
    !v.filling.every(k => k === 'metar' || k === 'taf'))) return false;
  let previous = 0;
  if (!Array.isArray(v.observations) || v.observations.length > STATION_HISTORY_MAX_ROWS || !v.observations.every(o => {
    if (!isRecord(o) || o.backfilled !== undefined && o.backfilled !== true ||
        !epoch(o.observedAt) || o.observedAt < start || o.observedAt > at || o.observedAt < previous ||
        !epoch(o.receivedAt) || o.receivedAt > at || typeof o.raw !== 'string' || !matchesReportStation('metar', o.raw, station)) return false;
    previous = o.observedAt;
    return direction(o.direction) && measure(o.tempC) && measure(o.dewpointC) && measure(o.spreadC) &&
      [o.speedKt, o.gustKt, o.altimeterInHg, o.ceilingFt, o.visibilitySm].every(n => measure(n, 0)) &&
      (o.ceilingStatus === 'measured') === (o.ceilingFt !== null) &&
      (o.visibilityText === null || typeof o.visibilityText === 'string') &&
      (o.category === null || ['VFR','MVFR','IFR','LIFR'].some(c => c === o.category)) &&
      ['none','unknown','measured'].some(c => c === o.ceilingStatus);
  })) return false;
  previous = 0;
  return Array.isArray(v.forecasts) && v.forecasts.length <= STATION_HISTORY_MAX_ROWS && v.forecasts.every(f => {
    if (!isRecord(f) || f.backfilled !== undefined && f.backfilled !== true ||
        !epoch(f.receivedAt) || f.receivedAt > at || !isHistoryTaf(f.report) || f.report.icaoId !== station) return false;
    const issued = Date.parse(f.report.issueTime);
    if (issued < previous || issued > at || issued < start && f.report.validTimeTo * 1000 <= start) return false;
    previous = issued;
    return f.report.dbPopTime === undefined || Date.parse(f.report.dbPopTime) <= at;
  });
}
