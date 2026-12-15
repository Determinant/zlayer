import type { AwcGridProduct } from '@zlayer/contracts';
import type { NativeFrame, NativeManifest } from '../../src/layers/weather-awc/grids/native-source';
import { isNativeCatalog, decodeNativeCatalog, NATIVE_CATALOG_PUBLICATION, isPublishedNativeCatalog } from '../../src/layers/weather-awc/grids/native-catalog';
import type { WeatherCache } from './cache';
import { forecastResource, terrainResource, windBlockResource, type createProcessing } from './processing';
import { windBlockGroups, type WindBlockGroup } from '../../src/layers/weather-awc/grids/wind-blocks';
import type { Resource } from './weather-resources';
import { HttpError, InvalidForecastSourceError, resourceFor } from './weather-resources';
import type { Payload } from './upstream';
import type { InfoMetrics } from './metrics';

const PRODUCTS: AwcGridProduct[] = ['clouds', 'icing', 'winds'];
const DISCOVERY_INTERVAL_MS = 6 * 60_000;
export const PUBLISHED_CATALOG = NATIVE_CATALOG_PUBLICATION;
const catalogResource = (product: AwcGridProduct) => resourceFor(`/api/weather/grids/${product}.json`);
function generation(manifest: NativeManifest, payload: Payload) {
  const files: { resource: Resource; frame: NativeFrame; terrain: boolean; group?: WindBlockGroup }[] =
    manifest.frames.map(frame => ({ resource: forecastResource(manifest, frame), frame, terrain: false }));
  if (manifest.product === 'winds') files.unshift({ resource: terrainResource(manifest, manifest.frames[0]!), frame: manifest.frames[0]!, terrain: true });
  if (manifest.windBlocks) files.push(...windBlockGroups(manifest).map(group => ({ resource: windBlockResource(manifest, group),
    frame: group.frames[0]!, terrain: group.terrain, group })));
  const sourceMirrors = [...new Set(manifest.frames.flatMap(frame => Object.values(frame.records).map(record =>
    record.version?.mirror ?? (record.path.startsWith('hrrr/') ? 'google-hrrr' : 'nomads-ifi'))))].sort();
  return { manifest, payload, files, sourceMirrors, validThrough: Math.max(...manifest.frames.map(frame => frame.validTime)) };
}
type Generation = ReturnType<typeof generation>;
type State = { current?: Generation | undefined; candidate?: Generation | undefined;
  task?: Promise<void> | undefined;
  nextCheck: number; completed: number; error?: string | undefined };

/** Prepare in the background, then atomically publish the complete catalog.
 * HTTP readers never discover sources or prepare missing forecast files. */
export function createForecastWarming(cache: WeatherCache, processing: Pick<ReturnType<typeof createProcessing>, 'catalog' | 'forecast' | 'windBlocks' | 'concurrency'>,
  signal: AbortSignal, options: { now?: () => number; log?: (message: string) => void; metrics?: InfoMetrics } = {}) {
  const now = options.now ?? Date.now;
  let clock = now();
  const states = new Map(PRODUCTS.map(product => [product, { nextCheck: 0, completed: 0 } as State]));
  function retain() {
    cache.retain(PRODUCTS.flatMap(product => {
      const state = states.get(product)!;
      return [catalogResource(product).key, ...(state.current?.files ?? []).map(file => file.resource.key),
        ...(state.candidate?.files ?? []).map(file => file.resource.key)];
    }));
  }
  async function update(product: AwcGridProduct, state: State) {
    const prepare = async () => {
      // Resume brief outages, but periodically reconsider a failing run. A newer
      // source may be usable while this candidate keeps returning 502/503.
      if (state.candidate && (now() < state.candidate.payload.checkedAt ||
        now() - state.candidate.payload.checkedAt >= DISCOVERY_INTERVAL_MS || now() >= state.candidate.validThrough)) {
        state.candidate = undefined;
      }
      if (!state.candidate) {
        const payload = await processing.catalog(product);
        signal.throwIfAborted();
        const catalog: unknown = JSON.parse(payload.body.toString());
        if (!isNativeCatalog(catalog) || catalog.product !== product || catalog.checkedAt !== payload.checkedAt) throw new Error('Invalid discovered forecast catalog');
        const manifest = decodeNativeCatalog(catalog);
        if (state.current && state.current.manifest.checkedAt <= now() && manifest.runTime < state.current.manifest.runTime) throw new Error('Source returned an older forecast run');
        state.candidate = generation(manifest, payload); retain();
      }
      const candidate = state.candidate;
      state.completed = 0;
      // Regional views depend on prepared planes; finish that phase first.
      for (const phase of [candidate.files.filter(file => !file.group), candidate.files.filter(file => file.group)]) {
        for (let start = 0; start < phase.length; start += processing.concurrency) {
          // Keep the shared workers useful when only one product needs updating.
          // Settle the whole batch before retrying or releasing its retained files.
          const batch = await Promise.allSettled(phase.slice(start, start + processing.concurrency).map(async file => {
            signal.throwIfAborted();
            if (!await cache.check(file.resource)) {
              const payload = file.group ? await processing.windBlocks(candidate.manifest, file.group)
                : await processing.forecast(candidate.manifest, file.frame, file.terrain);
              signal.throwIfAborted();
              await cache.put(file.resource, payload);
            }
            state.completed++;
          }));
          for (const result of batch) if (result.status === 'rejected') throw result.reason;
        }
      }
      if (!candidate.files.every(file => cache.has(file.resource))) throw new Error('Forecast generation is not fully saved');
      await cache.put(catalogResource(product), { ...candidate.payload,
        headers: { ...candidate.payload.headers, 'x-weather-catalog': PUBLISHED_CATALOG } },
      { resources: state.current?.files.map(file => file.resource) ?? [], milliseconds: DISCOVERY_INTERVAL_MS });
      state.current = candidate; state.candidate = undefined; state.error = undefined;
      // Keep the preceding files through the PWA's five-minute poll plus a request.
      state.nextCheck = now() + DISCOVERY_INTERVAL_MS;
      retain();
      options.log?.(`Published ${product} ${new Date(candidate.manifest.runTime).toISOString()}: ${candidate.files.length} saved files`);
    };
    try {
      if (options.metrics) await options.metrics.measure(`forecast.${product}`, prepare);
      else await prepare();
    } catch (error) {
      if (signal.aborted) return;
      const message = error instanceof Error ? error.message : String(error);
      if (message !== state.error) options.log?.(`Forecast update failed (${product}): ${message}`);
      state.error = message;
      // Removed, changed or invalid sources need discovery on the next attempt.
      // Transport failures can resume within the bounded discovery interval.
      if (!(error instanceof HttpError) || error instanceof InvalidForecastSourceError || [403, 404, 409, 416].includes(error.status)) {
        state.candidate = undefined;
      }
      retain();
      state.nextCheck = now() + 30_000;
    }
  }
  return {
    async restore() {
      for (const product of PRODUCTS) {
        const payload = await cache.read(catalogResource(product));
        if (!payload || !isPublishedNativeCatalog(payload.headers['x-weather-catalog'])) continue;
        let catalog: unknown;
        try { catalog = JSON.parse(payload.body.toString()); } catch { /* Invalid saved catalog. */ }
        if (!isNativeCatalog(catalog) || catalog.product !== product || catalog.checkedAt !== payload.checkedAt) { await cache.discard(catalogResource(product)); continue; }
        const manifest = decodeNativeCatalog(catalog);
        const saved = generation(manifest, payload);
        let complete = true;
        for (const file of saved.files) if (!await cache.check(file.resource)) { complete = false; break; }
        if (complete) {
          const state = states.get(product)!;
          state.current = saved;
          state.nextCheck = manifest.checkedAt + DISCOVERY_INTERVAL_MS;
        }
        else await cache.discard(catalogResource(product));
      }
      retain();
    },
    refresh() {
      if (now() < clock) for (const state of states.values()) state.nextCheck = 0;
      clock = now();
      for (const [product, state] of states) if (!signal.aborted && !state.task && now() >= state.nextCheck) {
        state.task = update(product, state).finally(() => { state.task = undefined; });
      }
    },
    get status() {
      return Object.fromEntries([...states].map(([product, state]) => [product, {
        ready: !!state.current && cache.has(catalogResource(product)) && state.current.files.every(file => cache.has(file.resource)),
        runTime: state.current?.manifest.runTime, checkedAt: state.current?.manifest.checkedAt,
        sourceMirrors: state.current?.sourceMirrors, candidateRunTime: state.candidate?.manifest.runTime,
        validThrough: state.current?.validThrough, nextAttemptAt: state.nextCheck,
        preparing: !!state.task, completed: state.completed, total: state.candidate?.files.length,
        ...(state.error ? { error: state.error } : {}),
      }]));
    },
    async close() { await Promise.allSettled([...states.values()].map(state => state.task)); },
  };
}
