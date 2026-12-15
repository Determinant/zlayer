import { WeatherSourceError, WeatherPreparationError } from './source-error';
import type { Worker } from 'node:worker_threads';
import { availableParallelism } from 'node:os';
import { normalizeAdvisories, legacyAdvisories } from '../../src/layers/weather-awc/source';
import { AdvisoryGeometryProcessingError } from '../../src/layers/weather-awc/source-geometry';
import { gridKey, forecastPath } from '../../src/layers/weather-awc/grids/identity';
import { terrainKey, terrainPath } from '../../src/layers/weather-awc/grids/model-terrain';
import { createTaskLimiter } from '../../src/core/data/task-limiter';
import { isAwcAdvisorySnapshot, type AwcAdvisoryProduct, type AwcGridProduct } from '@zlayer/contracts';
import type { NativeFrame, NativeManifest, SourceRecord } from '../../src/layers/weather-awc/grids/native-source';
import { discover } from './discovery';
import type { WeatherCache } from './cache';
import { HttpError, InvalidForecastSourceError, MiB, advisoryResource, advisoryRefreshAge, modelResource, modelMetadataResource, resourceFor, type Resource } from './weather-resources';
import { digest, type Payload } from './upstream';
import { workerError, type ConversionJob, type ConversionRequest, type ConversionResponse } from './worker-protocol';
import { createServerWorker, workerModule } from './worker-job';
import { sourceBlocks, sourceRecordKey } from './source-records';
import { selectNativeFrame } from '../../src/layers/weather-awc/grids/selection';
import type { ModelMirror } from '../../src/layers/weather-awc/grids/source-version';
import { windBlockKey, windBlockPath, type WindBlockGroup } from '../../src/layers/weather-awc/grids/wind-blocks';
import { encodeNativeCatalog } from '../../src/layers/weather-awc/grids/native-catalog';

export function forecastResource(manifest: NativeManifest, frame: NativeFrame): Resource {
  const identity = digest(Buffer.from(gridKey(manifest, frame)));
  return resourceFor(`/api/weather/grids/${forecastPath(manifest, frame, identity)}`);
}
export function terrainResource(manifest: NativeManifest, frame: NativeFrame): Resource {
  return resourceFor(`/api/weather/grids/${terrainPath(manifest, digest(Buffer.from(terrainKey(manifest, frame))))}`);
}
export function windBlockResource(manifest: NativeManifest, group: WindBlockGroup): Resource {
  return resourceFor(`/api/weather/grids/${windBlockPath(manifest, group, digest(Buffer.from(windBlockKey(manifest, group))))}`);
}

/** Background preparation owns these workers. HTTP readers never queue conversions. */
export function createProcessing(cache: WeatherCache, shutdown: AbortSignal, now = Date.now, log?: (message: string) => void) {
  type Slot = { worker?: Worker | undefined; idle?: ReturnType<typeof setTimeout> | undefined;
    stopped?: Promise<number> | undefined; busy: boolean };
  // Native grids allocate large decoded arrays. Leave headroom for independent
  // radar/chart workers and the resident NOTAM dataset in this shared process.
  const slots: Slot[] = Array.from({ length: Math.min(2, availableParallelism()) }, () => ({ busy: false }));
  const prepare = createTaskLimiter(slots.length);
  const stop = (slot: Slot) => {
    clearTimeout(slot.idle);
    if (slot.worker) { slot.stopped = slot.worker.terminate(); slot.worker = undefined; }
    return slot.stopped;
  };
  shutdown.addEventListener('abort', () => { for (const slot of slots) void stop(slot); }, { once: true });
  // Composite responses inherit their oldest dependency's check time. Refresh
  // aging inputs before assembling them, leaving time to finish within the TTL.
  const readMetadata = (resource: Resource, signal: AbortSignal) => cache.get(resource, resource.ttl / 2, signal);
  const read = async (path: string, signal: AbortSignal, mirror?: ModelMirror) => { signal.throwIfAborted();
    return readMetadata(path.endsWith('.idx') ? modelResource(path, undefined, undefined, undefined, mirror) : modelMetadataResource(path, mirror), signal); };
  const plans = new WeakMap<NativeManifest, ReturnType<typeof sourceBlocks>>();
  const reader = (manifest: NativeManifest) => {
    let plan = plans.get(manifest);
    if (!plan) { plan = sourceBlocks(manifest.frames.flatMap(frame => Object.values(frame.records))); plans.set(manifest, plan); }
    // One admitted conversion owns these buffers. Multiple fields in a block
    // share its authenticated read, including hits in the on-disk source cache.
    const blocks = new Map<string, Promise<Payload>>();
    const inputs = new Map<string, { resource: Resource; payload: Payload }>();
    const rejectRecord = async (record: SourceRecord, message: string) => {
      const input = inputs.get(sourceRecordKey(record));
      const error = new InvalidForecastSourceError(message);
      if (input) await cache.reject(input.resource, input.payload, error);
      return error;
    };
    const readRecord = async (record: SourceRecord, signal: AbortSignal) => {
      signal.throwIfAborted();
      const block = plan.get(sourceRecordKey(record));
      const resource = block?.resource ?? modelResource(record.path, `bytes=${record.start}-${record.end ?? ''}`, record.indexHash, record.version);
      let pending = blocks.get(resource.key);
      if (!pending) { pending = cache.get(resource, undefined, signal); blocks.set(resource.key, pending); }
      const payload = await pending;
      inputs.set(sourceRecordKey(record), { resource, payload });
      const start = record.start - (block?.start ?? record.start);
      const body = payload.body.subarray(start, record.end === undefined ? undefined : start + record.end - record.start + 1);
      if (body.length < 20 || body.toString('ascii', 0, 4) !== 'GRIB' || body.readBigUInt64BE(8) !== BigInt(body.length) ||
        body.toString('ascii', body.length - 4) !== '7777') throw await rejectRecord(record, 'Source record does not match its index range');
      return body;
    };
    return { readRecord, rejectRecord };
  };
  async function convert(job: ConversionJob, signal: AbortSignal, manifest: NativeManifest): Promise<ArrayBuffer> {
    return prepare(signal, async () => {
      signal.throwIfAborted();
      const { readRecord, rejectRecord } = reader(manifest);
      const slot = slots.find(slot => !slot.busy)!;
      slot.busy = true;
      const timeout = new AbortController(), work = AbortSignal.any([signal, timeout.signal]);
      const timer = setTimeout(() => timeout.abort(new HttpError(503, 'Forecast preparation timed out', 5)), 150_000).unref();
      const sources = new Map<string, Buffer>();
      try {
        // Terrain is retained by each worker and read only when its run changes.
        const records = job.kind === 'wind-blocks' ? [] : job.terrainOnly ? [job.frame.records.terrain]
          : Object.entries(job.frame.records).filter(([field]) => field !== 'terrain').map(([, record]) => record);
        await Promise.all(records.map(async record => {
          if (record) {
            const payload = await readRecord(record, work);
            work.throwIfAborted(); sources.set(sourceRecordKey(record), payload);
          }
        }));
        work.throwIfAborted(); clearTimeout(slot.idle);
        if (!slot.worker) await slot.stopped;
        work.throwIfAborted();
        slot.worker ??= createServerWorker(workerModule(import.meta.url, 'worker'));
        const current = slot.worker;
        return await new Promise<ArrayBuffer>((resolve, reject) => {
          let finished = false;
          const cleanup = () => { finished = true; work.removeEventListener('abort', aborted);
            current.off('message', message); current.off('error', fail); current.off('messageerror', fail); current.off('exit', exited); };
          const fail = (error: Error) => { if (finished) return; cleanup(); void stop(slot); reject(error); };
          const aborted = () => fail(work.reason);
          const exited = () => fail(new Error('Forecast worker stopped'));
          const message = (value: ConversionResponse) => {
            if (value.type === 'prepared' && job.kind === 'wind-blocks') {
              const frame = job.group.frames[value.index];
              if (!frame) { fail(new Error('Invalid prepared input index')); return; }
              void cache.read(job.group.terrain ? terrainResource(manifest, frame) : forecastResource(manifest, frame)).then(payload => {
                if (finished) return;
                if (!payload) { fail(new Error('Wind block input is not prepared')); return; }
                const body = Uint8Array.from(payload.body).buffer;
                current.postMessage({ type: 'read', id: value.id, body } satisfies ConversionRequest, [body]);
              }, error => fail(error instanceof Error ? error : new Error(String(error))));
            } else if (value.type === 'read') {
              const key = sourceRecordKey(value.record), prepared = sources.get(key);
              sources.delete(key);
              void (prepared ? Promise.resolve(prepared) : readRecord(value.record, work)).then(payload => {
                if (finished) return;
                const body = Uint8Array.from(payload).buffer;
                current.postMessage({ type: 'read', id: value.id, body } satisfies ConversionRequest, [body]);
              }, error => fail(error instanceof Error ? error : new Error(String(error))));
            } else if (value.type === 'error') {
              if (value.error.code === 'invalid-source' && value.error.record) {
                // Finish quarantine before the failed generation can be retried.
                void rejectRecord(value.error.record, value.error.message).then(fail, fail);
              } else fail(workerError(value.error));
            }
            else if (value.type === 'done') { cleanup(); resolve(value.value); }
            else fail(new Error('Unexpected forecast worker response'));
          };
          current.on('message', message); current.once('error', fail); current.once('messageerror', fail); current.once('exit', exited);
          work.addEventListener('abort', aborted, { once: true });
          if (work.aborted) { aborted(); return; }
          current.postMessage({ type: 'convert', job } satisfies ConversionRequest);
        });
      } finally {
        clearTimeout(timer); timeout.abort(); sources.clear(); slot.busy = false;
        slot.idle = setTimeout(() => { void stop(slot); }, 30_000).unref();
      }
    });
  }
  const json = (value: unknown, checkedAt: number): Payload => {
    const body = Buffer.from(JSON.stringify(value));
    return { body, checkedAt, sha256: digest(body), status: 200, headers: { 'content-type': 'application/json' } };
  };
  async function load(resource: Resource): Promise<Payload> {
    const advisory = /^\/api\/weather\/advisories\/(gairmet(?:-v3)?|sigmet|cwa)\.json$/.exec(new URL(resource.url).pathname);
    if (!advisory) throw new HttpError(404, 'Forecasts are published by the background updater');
    const product = advisory[1]!.replace('-v3', '') as AwcAdvisoryProduct, source = advisoryResource(product);
    if (advisory[1] === 'gairmet') {
      const canonical = await cache.get(resourceFor('/api/weather/advisories/gairmet-v3.json'), advisoryRefreshAge(product), shutdown);
      return json(legacyAdvisories(JSON.parse(canonical.body.toString())), canonical.checkedAt);
    }
    const input = await cache.get(source, advisoryRefreshAge(product), shutdown);
    try {
      const parsed: unknown = JSON.parse(input.body.toString()), collections = product === 'gairmet' && Array.isArray(parsed) ? parsed : [parsed];
      const snapshot = normalizeAdvisories(product, collections, input.checkedAt, product === 'gairmet' ? source.url : source.url.split('?')[0]!, product === 'gairmet');
      if (product === 'gairmet') {
        const previous = await cache.read(resource);
        if (previous) {
          const saved = JSON.parse(previous.body.toString());
          if (input.checkedAt < previous.checkedAt) throw new WeatherSourceError('G-AIRMET check time regressed', 'stale-source');
          if (isAwcAdvisorySnapshot(saved)) {
            const latest = (records: typeof snapshot.advisories) => {
              const cycles = new Map<string, number>();
              for (const record of records) cycles.set(record.issuer, Math.max(cycles.get(record.issuer) ?? 0, record.validFrom - record.forecastHour! * 3_600_000));
              return cycles;
            };
            const before = latest(saved.advisories);
            for (const [issuer, cycle] of latest(snapshot.advisories)) {
              if (cycle < (before.get(issuer) ?? 0)) throw new WeatherSourceError(`G-AIRMET ${issuer.slice(0, 80)} cycle regressed`, 'stale-source');
            }
          }
        }
      }
      const payload = json(snapshot, input.checkedAt);
      if (input.headers['x-weather-evidence']) payload.headers['x-weather-evidence'] = input.headers['x-weather-evidence'];
      return payload;
    }
    catch (cause) {
      // A failed transformation cannot quarantine otherwise usable source bytes
      // or commit a new partial snapshot blaming those bytes for a local failure.
      if (cause instanceof AdvisoryGeometryProcessingError) throw new WeatherPreparationError(cause.message);
      const error = cause instanceof WeatherSourceError ? cause : new WeatherSourceError(cause instanceof Error ? cause.message.slice(0, 300) : 'Invalid advisory source');
      await cache.reject(source, input, error);
      throw error;
    }
  }
  async function catalog(product: AwcGridProduct): Promise<Payload> {
    const manifest = await discover(read, product, shutdown, now(), undefined, (run, provider, reason) =>
      log?.(`Forecast source rejected (${product}, ${new Date(run).toISOString()}, ${provider}): ${reason}`));
    return json(encodeNativeCatalog(product === 'winds' ? { ...manifest, windBlocks: 1 } : manifest), manifest.checkedAt);
  }
  async function forecast(manifest: NativeManifest, frame: NativeFrame, terrainOnly = false): Promise<Payload> {
    // The worker receives one validated selection, not the full catalog.
    const selected = selectNativeFrame({ ...manifest, frames: [] }, frame);
    const body = Buffer.from(await convert({ ...selected, terrainOnly }, shutdown, manifest));
    if (body.length > 16 * MiB) throw new Error('Prepared forecast exceeds its byte limit');
    return { body, sha256: digest(body), checkedAt: manifest.checkedAt, status: 200,
      headers: { 'content-type': 'application/octet-stream', 'x-weather-artifact': digest(Buffer.from(terrainOnly ? terrainKey(manifest, frame) : gridKey(manifest, frame))) } };
  }
  async function windBlocks(manifest: NativeManifest, group: WindBlockGroup): Promise<Payload> {
    const body = Buffer.from(await convert({ kind: 'wind-blocks', manifest: { ...manifest, frames: [] }, group }, shutdown, manifest));
    return { body, sha256: digest(body), checkedAt: manifest.checkedAt, status: 200,
      headers: { 'content-type': 'application/octet-stream', 'x-weather-artifact': digest(Buffer.from(windBlockKey(manifest, group))) } };
  }
  return { load, catalog, forecast, windBlocks, concurrency: slots.length, close: async () => { await Promise.all(slots.map(stop)); } };
}
