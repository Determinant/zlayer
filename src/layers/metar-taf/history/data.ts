import { isStationHistory, STATION_HISTORY_BYTES, type ForecastEdition, type Observation, type StationHistory } from '@zlayer/contracts';
import { requestJson } from '../../../core/data/request-json';
import { pluginStorage } from '../storage';

const slot = pluginStorage.slot('history');
const MAX_CHARS = 192 * 1024;

function readSaved(): StationHistory[] {
  try {
    const value = slot.read();
    if (!value || value.length > MAX_CHARS) return [];
    const data: unknown = JSON.parse(value);
    return Array.isArray(data) && data.length <= 5 ? data.filter(isStationHistory) : [];
  } catch { return []; }
}
export function savedHistory(station: string) {
  return readSaved().find(s => s.station === station && s.asOf <= Date.now() + 60_000);
}
export async function loadHistory(station: string, signal: AbortSignal) {
  const result = await requestJson(`/info-server/api/weather/station-history.json?id=${encodeURIComponent(station)}`,
    isStationHistory, 'Station history', { signal, maxBytes: STATION_HISTORY_BYTES });
  signal.throwIfAborted();
  if (result.station !== station || result.asOf > Date.now() + 60_000) throw new Error('Invalid history source');
  const saved = readSaved();
  const current = saved.find(s => s.station === station && s.asOf <= Date.now() + 60_000);
  if (current && current.asOf > result.asOf) throw new Error('History check regressed');
  // Keep an offline snapshot while the server is still importing its first rows.
  if (current) {
    const lost = [
      ...(current.observations.length && !result.observations.length ? ['metar' as const] : []),
      ...(current.forecasts.length && !result.forecasts.length ? ['taf' as const] : []),
    ];
    if (lost.some(kind => result.filling?.includes(kind))) return result;
    if (lost.some(kind => result.backfill?.[kind]?.status === 'failed')) throw new Error('Archive refresh incomplete');
  }
  if (result.observations.length || result.forecasts.length) {
    const snapshot = { ...result };
    delete snapshot.filling;
    const recent = [snapshot, ...saved.filter(s => s.station !== station)].slice(0, 5);
    while (recent.length && JSON.stringify(recent).length > MAX_CHARS) recent.pop();
    if (recent.length) {
      try { slot.write(JSON.stringify(recent)); } catch { /* Optional offline history. */ }
    }
  } else if (current && !result.filling?.length && !result.metarCoverage.length && !result.tafCoverage.length &&
    (result.backfill?.metar?.status !== 'ready' || result.backfill?.taf?.status !== 'ready')) {
    throw new Error('Archive has no coverage');
  }
  return result;
}

export function nearestObservation(rows: Observation[], t: number) {
  let best = 0;
  for (let i = 1; i < rows.length; i++) {
    if (Math.abs(rows[i]!.observedAt - t) <= Math.abs(rows[best]!.observedAt - t)) best = i;
  }
  return best;
}

/** AWC database time is independent evidence for a late import. Never infer
 * historical availability from issue time alone. */
export function forecastAvailability({ report, receivedAt }: ForecastEdition) {
  return report.dbPopTime ? Math.min(receivedAt, Date.parse(report.dbPopTime)) : receivedAt;
}
export function availableForecasts(forecasts: ForecastEdition[], at: number) {
  return forecasts.filter(f => forecastAvailability(f) <= at && Date.parse(f.report.issueTime) <= at &&
    f.report.validTimeFrom * 1000 <= at && at < f.report.validTimeTo * 1000).reverse();
}

export function forecastType({ report }: ForecastEdition) {
  // A trailing “AMD NOT SKED” is not a revision of the bulletin.
  const code = report.rawTAF;
  const cancellation = code.match(/\b(CNL|NIL)\b/)?.[1];
  const marker = report.revisionType ?? code.match(/^(?:TAF\s+)?(?:[A-Z0-9]{3,5}\s+)?(AMD|COR)\s/i)?.[1]?.toUpperCase();
  return [marker, cancellation].filter(Boolean).join(' ') || 'TAF';
}

export const missing = '—';
export const round = (n: number | null, places = 1) => n === null ? missing : String(Number(n.toFixed(places)));
export const clock = (t: number) => new Date(t).toISOString().slice(11, 16) + 'Z';
export const windFrom = (o: Observation) => o.speedKt === 0 ? 'Calm' : o.direction === 'VRB' ? 'VRB'
  : o.direction === null || o.direction === 0 ? missing : `${String(o.direction).padStart(3, '0')}°T`;
export const speed = (o: Observation) => round(o.speedKt) + (o.gustKt === null ? '' : ` G${round(o.gustKt)}`);
export const ceiling = (o: Observation) => o.ceilingStatus === 'none' ? 'None' : round(o.ceilingFt, 0);
export const visibility = (o: Observation) => o.visibilityText || round(o.visibilitySm, 2);
export const pressure = (o: Observation) => o.altimeterInHg?.toFixed(2) ?? missing;
export const reportType = (o: Observation) => (/^SPECI\b/.test(o.raw) ? 'SPECI' : 'METAR') + (/\bCOR\b/.test(o.raw) ? ' COR' : '');
