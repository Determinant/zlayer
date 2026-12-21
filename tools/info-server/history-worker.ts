import { DatabaseSync } from 'node:sqlite';
import { parentPort } from 'node:worker_threads';
import { createHash } from 'node:crypto';
import { STATION_HISTORY_BYTES, STATION_HISTORY_MS, STATION_HISTORY_GAP_MS, STATION_HISTORY_MAX_ROWS,
  isStationHistory, type CollectionWindow, type HistoryImport, type ReportKind,
  type MetarFeature, type Observation, type TafReport } from '@zlayer/contracts';
import { metarAltimeter, metarWeatherProperties } from '@zlayer/domain';
import { readMetarHistory } from './report-source';
import type { HistoryJob, HistoryMessage } from './station-history';

const number = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? v : null;
function observation(feature: MetarFeature, receivedAt: number): Observation {
  const p = feature.properties, parsed = metarWeatherProperties(feature);
  const tempC = number(p.temp), dewpointC = number(p.dewp);
  const setting = metarAltimeter(p.rawOb);
  const direction = number(p.wdir), pressure = number(p.altimInHg);
  return { observedAt: Date.parse(String(p.obsTime)), receivedAt, raw: p.rawOb!, category: parsed.flightCategory ?? null,
    direction: p.wdir === 'VRB' ? 'VRB' : direction !== null && direction >= 0 && direction <= 360 ? direction : null,
    speedKt: number(p.wspd), gustKt: number(p.wgst),
    altimeterInHg: setting?.unit === 'inHg' ? setting.amount : pressure !== null && pressure > 0 ? pressure : null,
    tempC, dewpointC, spreadC: tempC === null || dewpointC === null ? null : Math.round((tempC - dewpointC) * 10) / 10,
    ceilingFt: parsed.metarCeilingFt ?? null, ceilingStatus: parsed.metarCeilingStatus ?? 'unknown',
    visibilitySm: parsed.metarVisibilitySm ?? null, visibilityText: p.visib == null ? null : String(p.visib) };
}

function open(file: string) {
  const db = new DatabaseSync(file);
  try {
    // Separate disk ceiling (1 GiB of 4096-byte pages). No eviction of live products.
    db.exec(`PRAGMA page_size=4096; PRAGMA max_page_count=262144; PRAGMA journal_mode=WAL;
      PRAGMA busy_timeout=2000;
      CREATE TABLE IF NOT EXISTS editions (
        station TEXT, kind TEXT, event INTEGER, received INTEGER, until INTEGER, hash BLOB, body TEXT,
        UNIQUE(station, kind, event, hash));
      CREATE INDEX IF NOT EXISTS expiry ON editions(event);
      CREATE TABLE IF NOT EXISTS imports (station TEXT, kind TEXT, checked INTEGER, status TEXT, PRIMARY KEY(station, kind));
      CREATE TABLE IF NOT EXISTS batches (kind TEXT, received INTEGER, PRIMARY KEY(kind, received));`);
    return db;
  } catch (error) { db.close(); throw error; }
}

function append(db: DatabaseSync, job: Extract<HistoryJob, { action: 'append' | 'import' }>) {
  const { at, kind } = job;
  const changes = job.action === 'import' && job.kind === 'metar'
    ? job.xml ? readMetarHistory(job.station, job.xml) : [] : job.changes;
  const insert = db.prepare(`INSERT INTO editions VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(station,kind,event,hash) DO UPDATE SET
      body=json_set(editions.body, '$.report.dbPopTime', json_extract(excluded.body, '$.report.dbPopTime'))
    WHERE excluded.kind='taf' AND json_extract(editions.body, '$.report.dbPopTime') IS NULL
      AND json_extract(excluded.body, '$.report.dbPopTime') IS NOT NULL`);
  db.exec('BEGIN IMMEDIATE');
  try {
    const cutoff = at - 2 * STATION_HISTORY_MS;
    db.prepare('DELETE FROM editions WHERE event < ?').run(cutoff);
    db.prepare('DELETE FROM imports WHERE checked < ?').run(cutoff);
    db.prepare('DELETE FROM batches WHERE received < ?').run(cutoff);
    for (const text of changes) {
      let station: string, event: number, until: number, raw: string, body: string;
      if (kind === 'metar') {
        const feature: MetarFeature = JSON.parse(text);
        const record = observation(feature, at);
        station = feature.properties.icaoId!; event = until = record.observedAt; raw = record.raw;
        body = JSON.stringify(job.action === 'import' ? { ...record, backfilled: true } : record);
      } else {
        const report: TafReport = JSON.parse(text);
        station = report.icaoId; event = Date.parse(report.issueTime); until = report.validTimeTo * 1000;
        raw = (report.revisionType ?? '') + '\0' + report.rawTAF;
        body = JSON.stringify({ receivedAt: at, report, ...(job.action === 'import' ? { backfilled: true } : {}) });
      }
      if (event >= cutoff && event <= at + 3600_000) {
        insert.run(station, kind, event, at, until, createHash('sha256').update(raw).digest(), body);
      }
    }
    if (job.action === 'import') {
      db.prepare('INSERT OR REPLACE INTO imports VALUES (?,?,?,?)').run(job.station, kind, at, job.status);
    } else db.prepare('INSERT OR IGNORE INTO batches VALUES (?,?)').run(kind, at);
    db.exec('COMMIT');
  } catch (cause) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw cause;
  }
}

function query(db: DatabaseSync, { station, at, filling }: Extract<HistoryJob, { action: 'query' }>) {
  const start = at - STATION_HISTORY_MS;
  function coverage(kind: ReportKind) {
    const windows: CollectionWindow[] = [];
    const checks = db.prepare('SELECT received FROM batches WHERE kind=? AND received BETWEEN ? AND ? ORDER BY received');
    for (const row of checks.iterate(kind, start - STATION_HISTORY_GAP_MS, at)) {
      const received = Number(row.received), last = windows.at(-1);
      if (last && received - last.end <= STATION_HISTORY_GAP_MS) last.end = received;
      else windows.push({ start: received, end: received });
    }
    return windows.filter(w => w.end >= start);
  }
  let bytes = 0;
  function records(kind: ReportKind) {
    const rows = db.prepare(`SELECT body FROM editions WHERE station=? AND kind=? AND received<=?
      AND event<=? AND (event>=? OR until>?) ORDER BY event, json_extract(body,'$.backfilled') DESC, received, rowid`);
    const result: unknown[] = [];
    for (const row of rows.iterate(station, kind, at, at, start, start)) {
      const body = String(row.body);
      bytes += Buffer.byteLength(body);
      if (bytes > STATION_HISTORY_BYTES || result.length >= STATION_HISTORY_MAX_ROWS) throw new Error('History size limit');
      result.push(JSON.parse(body));
    }
    return result;
  }
  const needs: ReportKind[] = [], backfill: Partial<Record<ReportKind, HistoryImport>> = {};
  const metarCoverage = coverage('metar'), tafCoverage = coverage('taf');
  const check = db.prepare('SELECT checked, status FROM imports WHERE station=? AND kind=? AND checked BETWEEN ? AND ?');
  for (const kind of ['metar', 'taf'] as const) {
    // One continuous tail of live batches can extend a previous import.
    // Station silence is normal and does not by itself trigger more traffic.
    const last = (kind === 'metar' ? metarCoverage : tafCoverage).at(-1);
    const covered = (since: number) => last && last.start <= since + STATION_HISTORY_GAP_MS && last.end >= at - STATION_HISTORY_GAP_MS;
    if (covered(start)) continue;
    const saved = check.get(station, kind, start, at);
    if (saved) {
      const checkedAt = Number(saved.checked), status = saved.status as HistoryImport['status'];
      backfill[kind] = { checkedAt, status };
      if (at - checkedAt < (status === 'ready' ? 300_000 : 60_000) || status === 'ready' && covered(checkedAt)) continue;
    }
    needs.push(kind);
  }
  const result = { schemaVersion: 1, station, asOf: at, metarCoverage, tafCoverage,
    ...(Object.keys(backfill).length ? { backfill } : {}), ...(filling.length ? { filling } : {}),
    observations: records('metar'), forecasts: records('taf') };
  if (!isStationHistory(result)) throw new Error('Invalid archived reports');
  const json = JSON.stringify(result);
  if (Buffer.byteLength(json) > STATION_HISTORY_BYTES) throw new Error('History size limit');
  return { value: json, needs };
}

let db: DatabaseSync | undefined;
parentPort!.on('message', ({ id, file, job }: HistoryMessage) => {
  try {
    let answer;
    if (job.action === 'close') { db?.close(); db = undefined; }
    else {
      db ??= open(file);
      if (job.action === 'query') answer = query(db, job);
      else append(db, job);
    }
    parentPort!.postMessage({ id, ...answer });
  } catch (error) { parentPort!.postMessage({ id, error: String(error) }); }
});
