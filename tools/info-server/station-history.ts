import { join } from 'node:path';
import type { Worker } from 'node:worker_threads';
import { setTimeout as delay } from 'node:timers/promises';
import type { UpstreamLoad } from './upstream';
import { fetchHistory, type HistoryBatch } from './history-source';
import type { ReportKind } from '@zlayer/contracts';
import { createServerWorker, workerModule } from './worker-job';
import { HttpError } from './weather-resources';

export type HistoryJob =
  | { action: 'append'; kind: ReportKind; at: number; changes: string[] }
  | HistoryBatch
  | { action: 'query'; at: number; station: string; filling: ReportKind[] }
  | { action: 'close' };
export type HistoryMessage = { id: number; file: string; job: HistoryJob };
type Answer = { id: number; value?: string; needs?: ReportKind[]; error?: string };

/** SQLite and report decoding run serially off the HTTP thread. A failed
 * archive cannot interrupt live delivery. The next generation retries all IDs. */
export function createStationHistory(directory: string, load: UpstreamLoad, signal: AbortSignal,
  now: () => number, log?: (message: string) => void) {
  const file = join(directory, 'station-history-v1.sqlite');
  let worker: Worker | undefined, serial = 0, closed = false;
  const pending = new Map<number, (answer: Answer) => void>();
  const errors: Record<ReportKind, string | null> = { metar: null, taf: null };
  function start() {
    const w = createServerWorker(workerModule(import.meta.url, 'history-worker'));
    w.on('message', (answer: Answer) => pending.get(answer.id)?.(answer));
    w.on('error', cause => log?.(`Station history worker: ${cause}`));
    w.on('exit', () => {
      if (w !== worker) return;
      worker = undefined;
      for (const [id, finish] of pending) finish({ id, error: 'Station history worker stopped' });
    });
    return w;
  }
  async function request(job: HistoryJob): Promise<Answer> {
    if (closed) throw new Error('Station history is closing');
    const w = worker ??= start();
    const id = ++serial;
    return new Promise<Answer>((resolve, reject) => {
      const deadline = setTimeout(() => {
        pending.get(id)?.({ id, error: 'Station history timed out' });
        void w.terminate();
      }, 15_000).unref();
      pending.set(id, answer => {
        pending.delete(id); clearTimeout(deadline);
        if (answer.error) reject(new Error(answer.error));
        else resolve(answer);
      });
      try { w.postMessage({ id, file, job } satisfies HistoryMessage); }
      catch (cause) { pending.get(id)?.({ id, error: String(cause) }); }
    });
  }
  const active = new Map<string, Map<ReportKind, Promise<void>>>();
  async function fill(station: string, kind: ReportKind) {
    const demand = AbortSignal.any([signal, AbortSignal.timeout(kind === 'metar' ? 20_000 : 45_000)]);
    const job = await fetchHistory(kind, station, load, demand, now, async batch => {
      signal.throwIfAborted();
      await request(batch);
    }, log);
    if (signal.aborted) return;
    try { await request(job); }
    catch (cause) {
      // A malformed response rolls back the entire import, including its
      // success marker. Cache the failed attempt to bound retries.
      log?.(`${station} ${kind} archive import failed: ${cause}`);
      if (kind === 'metar') await request({ action: 'import', station, kind, at: now(), status: 'failed' });
    }
  }
  async function query(station: string, filling = [...(active.get(station)?.keys() ?? [])]) {
    const { value, needs } = await request({ action: 'query', station, at: now(), filling });
    if (!value || !needs) throw new Error('Missing station history result');
    return { value, needs };
  }
  return {
    errors,
    async append(kind: ReportKind, at: number, index: Map<string, string>, previous?: Map<string, string>) {
      const changes: string[] = [];
      for (const [id, report] of index) if (errors[kind] || previous?.get(id) !== report) changes.push(report);
      try {
        await request({ action: 'append', kind, at, changes });
        errors[kind] = null;
      } catch (cause) {
        errors[kind] = String(cause).slice(0, 240);
        log?.(`${kind} history unavailable: ${errors[kind]}`);
      }
    },
    async read(target: string, allowFill = true) {
      const station = /^\/api\/weather\/station-history\.json\?id=([a-zA-Z0-9]{3,5})$/.exec(target)?.[1]?.toUpperCase();
      if (!station) throw new HttpError(400, 'Supply one station ID');
      try {
        const result = await query(station);
        if (!allowFill || !result.needs.length || active.has(station) || signal.aborted) return Buffer.from(result.value);
        // Leave capacity in the shared AWC queue for current products.
        // While both slots are occupied, return any saved reports. A later
        // poll can claim a slot without queueing unbounded work here.
        if (active.size >= 2) return Buffer.from((await query(station, result.needs)).value);
        const tasks = new Map<ReportKind, Promise<void>>();
        active.set(station, tasks);
        for (const kind of result.needs) {
          tasks.set(kind, fill(station, kind).catch(cause => log?.(`History backfill failed: ${cause}`)).finally(() => {
            tasks.delete(kind);
            if (!tasks.size) active.delete(station);
          }));
        }
        // A slow TAF walk should not hold up observations. Subsequent polls
        // return immediately with the station's stored rows and pending kinds.
        await Promise.race([Promise.all(tasks.values()), delay(1800, undefined, { ref: false })]);
        return Buffer.from((await query(station)).value);
      } catch (cause) {
        log?.(`Station history query failed: ${cause}`);
        throw new HttpError(503, 'Station history unavailable', 30);
      }
    },
    async close() {
      await Promise.all([...active.values()].flatMap(tasks => [...tasks.values()]));
      const w = worker;
      try { if (w) await request({ action: 'close' }); }
      finally { closed = true; await w?.terminate(); }
    },
  };
}
