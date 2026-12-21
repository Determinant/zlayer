import { STATION_HISTORY_MS, isHistoryTaf, type HistoryImport, type ReportKind, type TafReport } from '@zlayer/contracts';
import { orderTafForecasts } from '@zlayer/domain';
import type { UpstreamLoad } from './upstream';

export type HistoryBatch = {
  action: 'import'; station: string; at: number; status: HistoryImport['status'];
} & ({ kind: 'metar'; xml?: Uint8Array } | { kind: 'taf'; changes: string[] });

/** Only the internal archive constructs these URLs. Use the same rate limit,
 * bounded transfers, admission and backoff as live AWC products. */
export async function fetchHistory(kind: ReportKind, station: string, load: UpstreamLoad, signal: AbortSignal,
  now: () => number, progress: (batch: HistoryBatch) => Promise<void>, log?: (message: string) => void): Promise<HistoryBatch> {
  const at = now();
  let saved = 0;
  const get = (query: string) => {
    signal.throwIfAborted();
    const url = `https://aviationweather.gov/api/data/${kind}?ids=${station}&${query}`;
    return load({ key: url, url, kind: kind === 'metar' ? 'metar-history' : 'json', upstream: 'awc',
      ttl: 0, maxBytes: kind === 'metar' ? 2 * 1024 * 1024 : 128 * 1024, revalidate: true }, signal);
  };
  const finish = (status: HistoryImport['status'], changes: string[] = []): HistoryBatch =>
    ({ action: 'import', kind: 'taf', at: now(), station, changes, status });
  try {
    if (kind === 'metar') {
      const result = await get('format=xml&hours=48');
      return { action: 'import', kind, station, at: now(), status: 'ready',
        ...(result.status === 204 ? {} : { xml: result.body }) };
    }
    // TAF has a point-in-time API. Step behind each issue so amendments
    // between regular cycles are discoverable. Include the carry-in issue.
    let cursor = Math.floor(at / 60_000) * 60_000;
    for (let step = 0; step < 10; step++) {
      const date = new Date(cursor).toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '_');
      const result = await get(`format=json&time=issue&date=${date}`);
      // Upstream has already checked the TAF JSON contract and result limit.
      const reports: (TafReport & { remarks?: unknown })[] = JSON.parse(result.body.toString());
      if (!reports.length) return finish('ready');
      const report = reports[0]!;
      const issue = Date.parse(report.issueTime);
      if (reports.length !== 1 || report.icaoId !== station || !isHistoryTaf(report) ||
          issue >= cursor + 60_000 || issue > at ||
          report.dbPopTime && Date.parse(report.dbPopTime) > now()) throw new Error('Unexpected AWC TAF issue');
      const revision = typeof report.remarks === 'string' ? report.remarks.trim() : '';
      const edition: TafReport = { icaoId: station, issueTime: report.issueTime, rawTAF: report.rawTAF,
        validTimeFrom: report.validTimeFrom, validTimeTo: report.validTimeTo,
        ...(report.dbPopTime ? { dbPopTime: report.dbPopTime } : {}),
        ...(revision === 'AMD' || revision === 'COR' ? { revisionType: revision } : {}),
        fcsts: orderTafForecasts(report) };
      const changes = [JSON.stringify(edition)];
      if (issue <= at - STATION_HISTORY_MS && report.validTimeFrom * 1000 <= at - STATION_HISTORY_MS) return finish('ready', changes);
      await progress(finish('partial', changes));
      saved++;
      cursor = Math.floor(issue / 60_000) * 60_000 - 60_000;
    }
    return finish('partial');
  } catch (cause) {
    log?.(`${station} ${kind} history backfill failed: ${String(cause).slice(0, 200)}`);
    return kind === 'metar' ? { action: 'import', kind, station, at: now(), status: 'failed' }
      : finish(saved ? 'partial' : 'failed');
  }
}
