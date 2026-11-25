import { GLOBAL_PRESSURE_LEADS, GLOBAL_PRESSURE_PROCESSING, isGlobalPressureCatalog,
  type GlobalPressureCatalog, type GlobalPressureFile } from '@zlayer/contracts';
import type { WeatherCache } from './cache';
import { HttpError, resourceFor } from './weather-resources';
import { digest } from './upstream';
import { pressurePublicationPending, pressureSource } from './pressure-source';
import { workerJob, workerModule } from './worker-job';
import type { PressureJob } from './pressure-worker';
import { WorkerInputError } from './worker-protocol';

export const PUBLISHED_PRESSURE = GLOBAL_PRESSURE_PROCESSING;
const catalogResource = () => resourceFor('/api/weather/progs/global-pressure.json');
const fileResource = (file: GlobalPressureFile) => resourceFor(`/api/weather/progs/global-pressure/${file.path}`);
const checkInterval = 5 * 60_000;

/** Prepare one complete model cycle before publishing its catalog. Source and
 * artifact work stays out of HTTP; only one bounded scalar worker runs at once.
 * An incomplete newer cycle leaves the previous complete cycle authoritative. */
export function createPressureWarming(cache: WeatherCache, signal: AbortSignal,
  options: { now?: () => number; log?: (message: string) => void } = {}) {
  const now = options.now ?? Date.now;
  let catalog: GlobalPressureCatalog | undefined, task: Promise<void> | undefined, error: string | undefined;
  let nextCheck = 0, clock = now(), candidateRunTime: number | undefined;
  const building = new Set<string>();
  const protect = () => cache.retain([catalogResource().key, ...building, ...(catalog?.frames.map(f => fileResource(f).key) ?? [])], 'global-pressure');
  protect();
  async function update() {
    try {
      const latest = Math.floor(now() / (6 * 3600_000)) * 6 * 3600_000;
      let next: GlobalPressureCatalog | undefined;
      for (let age = 0; age < 3; age++) {
        const runTime = latest - age * 6 * 3600_000;
        if (catalog && catalog.runTime <= now() && runTime < catalog.runTime) break;
        candidateRunTime = runTime;
        try {
          // Discover the last lead first so a publishing cycle costs one bounded
          // probe, rather than acquiring its entire unfinished forecast range.
          const last = await pressureSource(cache, runTime, GLOBAL_PRESSURE_LEADS.at(-1)!, signal);
          const frames: GlobalPressureFile[] = [];
          let checkedAt = last.checkedAt;
          for (const leadHours of GLOBAL_PRESSURE_LEADS) {
            signal.throwIfAborted();
            const input = leadHours === GLOBAL_PRESSURE_LEADS.at(-1) ? last : await pressureSource(cache, runTime, leadHours, signal);
            const payload = await cache.get(input.resource, undefined, signal);
            checkedAt = Math.min(checkedAt, input.checkedAt);
            const previous = catalog?.runTime === runTime ? catalog.frames.find(f => f.leadHours === leadHours && f.sourceHash === payload.sha256) : undefined;
            if (previous && await cache.check(fileResource(previous))) { frames.push(previous); continue; }
            const bytes = Uint8Array.from(payload.body).buffer;
            const job: PressureJob = { bytes, runTime, leadHours, source: { ...input.source, sha256: payload.sha256 } };
            const prepared = await workerJob<ArrayBuffer>(workerModule(import.meta.url, 'pressure-worker'), job, signal, [bytes]).catch(async cause => {
              if (cause instanceof WorkerInputError && cause.inputIndices.includes(0))
                await cache.reject(input.resource, payload, new HttpError(502, cause.message, 30));
              throw cause;
            });
            signal.throwIfAborted();
            const body = Buffer.from(prepared), sha256 = digest(body);
            const file: GlobalPressureFile = { validTime: runTime + leadHours * 3600_000, leadHours,
              path: `${sha256}.json`, sha256, sourceHash: payload.sha256, byteLength: body.length };
            const resource = fileResource(file);
            building.add(resource.key); protect();
            await cache.put(resource, { body, sha256, status: 200, checkedAt: input.checkedAt,
              headers: { 'content-type': 'application/json', 'x-weather-artifact': PUBLISHED_PRESSURE } });
            frames.push(file);
          }
          next = { schemaVersion: 1, model: 'gfs', processing: GLOBAL_PRESSURE_PROCESSING, runTime, checkedAt, frames };
          break;
        } catch (cause) {
          signal.throwIfAborted();
          if (!pressurePublicationPending(cause)) throw cause;
          // Release only unpublished candidate artifacts; never the selected cycle.
          building.clear(); protect();
        }
      }
      if (!next || !isGlobalPressureCatalog(next)) throw new Error('No complete recent GFS pressure cycle is available');
      const body = Buffer.from(JSON.stringify(next));
      await cache.put(catalogResource(), { body, sha256: digest(body), status: 200, checkedAt: next.checkedAt,
        headers: { 'content-type': 'application/json', 'x-weather-catalog': PUBLISHED_PRESSURE } },
      { resources: catalog?.frames.map(fileResource) ?? [], milliseconds: 10 * 60_000 });
      if (error) options.log?.('Global pressure update recovered');
      catalog = next; error = undefined; nextCheck = now() + checkInterval;
    } catch (cause) {
      if (signal.aborted) return;
      const message = cause instanceof Error ? cause.message : String(cause);
      if (error !== message) options.log?.(`Global pressure update failed: ${message}`);
      error = message; nextCheck = now() + 30_000;
    } finally { candidateRunTime = undefined; building.clear(); protect(); }
  }
  return {
    async restore() {
      const resource = catalogResource(), payload = await cache.read(resource);
      if (!payload) return;
      let value: unknown;
      try { value = JSON.parse(payload.body.toString()); } catch { /* Reject damaged saved state. */ }
      if (payload.headers['x-weather-catalog'] === PUBLISHED_PRESSURE && isGlobalPressureCatalog(value) &&
        value.checkedAt === payload.checkedAt && await cache.checkAll(value.frames.map(fileResource))) {
        catalog = value; nextCheck = value.checkedAt + checkInterval; protect();
      } else await cache.discard(resource);
    },
    refresh() {
      if (now() < clock) nextCheck = 0;
      clock = now();
      if (!signal.aborted && !task && now() >= nextCheck) task = update().finally(() => { task = undefined; });
    },
    get status() {
      return { ready: !!catalog && cache.has(catalogResource()) && catalog.frames.every(f => cache.has(fileResource(f))),
        preparing: !!task, runTime: catalog?.runTime, validThrough: catalog?.frames.at(-1)?.validTime,
        checkedAt: catalog?.checkedAt, nextAttemptAt: nextCheck, candidateRunTime, ...(error ? { error } : {}) };
    },
    async close() { await task; },
  };
}
