import { isAwcGridManifest, isRecord, type AwcGridProduct } from '@zlayer/contracts';
import { requestJson } from '../../../core/data/request-json';
import { withAbort } from '../../../core/data/abort';
import { FORECAST_CACHE_BYTES, pluginStorage } from '../storage';
import { decodeGrid, gridKey, type DecodedGrid } from './format';
import { HRRR_DOWNLOAD_ROOT, nativeManifest, type ForecastManifest, type ForecastFrame } from './native-source';
import { isNativeCatalog, encodeNativeCatalog, decodeNativeCatalog } from './native-catalog';
import { hasConvertedGrid, loadConvertedGrid, retainedConvertedGrids } from './conversion-client';
import { loadForecast } from './loading';
import { releaseConversionWorker } from './worker-client';
import { weatherTiming } from './performance';
import { forecastRetention } from './retention';
import { selectForecast } from './selection';

const frames = pluginStorage.files('grids', {
  maxEntries: 64, maxBytes: FORECAST_CACHE_BYTES, maxFileBytes: 16 * 1024 * 1024,
  maxUnusedMs: 48 * 3600000, legacyCache: 'zlayers-awc-grids-v1',
});
export type GridProductState = { manifest?: ForecastManifest; checkedAt?: number; error?: string; storageError?: string; loading: boolean };
type CatalogTask = { controller: AbortController; users: number; result: Promise<GridProductState> };
type Catalog = { state: GridProductState; updatedAt?: number; task?: CatalogTask };

export class GridClient {
  private readonly catalogs = new Map<AwcGridProduct, Catalog>();
  private readonly memory = new Map<string, DecodedGrid>();
  private readonly targets = new Map<AwcGridProduct, { key: string; bytes: number }[]>();
  // Receipt objects distinguish a newer save from the same boolean value read
  // before an asynchronous inventory check. Metadata-only copies share a token.
  private readonly receipts = new WeakMap<DecodedGrid, { saved: boolean }>();
  private retained = new Set<string>();
  private readonly listeners = new Set<() => void>();
  subscribeMemory(listener: () => void): () => void {
    this.listeners.add(listener); return () => { this.listeners.delete(listener); };
  }

  /** Share a 96 MiB decoded budget across scalar and wind streams. Selected
   * bundles rank before their next/previous neighbors; distant preparation never
   * pushes a useful nearby frame out of memory. */
  neighborhood(product: AwcGridProduct, manifest?: ForecastManifest, frames: readonly ForecastFrame[] = []): void {
    this.targets.set(product, manifest ? frames.map(frame => ({ key: gridKey(manifest, frame),
      bytes: 16 + manifest.grid.width * manifest.grid.height * manifest.fields.length * 4 })) : []);
    const candidates = [...this.targets.values()].flatMap(items => items.map((item, rank) => ({ ...item,
      bytes: this.memory.get(item.key)?.byteLength ?? item.bytes, rank }))).sort((a, b) => a.rank - b.rank);
    let bytes = 0;
    const retained = new Set(candidates.filter(item => {
      if (bytes + item.bytes > 96 * 1024 * 1024) return false;
      bytes += item.bytes; return true;
    }).map(item => item.key));
    const changed = retained.size !== this.retained.size || [...retained].some(key => !this.retained.has(key));
    this.retained = retained;
    for (const key of this.memory.keys()) if (!this.retained.has(key)) this.memory.delete(key);
    if (![...this.targets.values()].some(items => items.length)) releaseConversionWorker();
    if (changed) queueMicrotask(() => { for (const listener of this.listeners) listener(); });
  }
  wants(manifest: ForecastManifest, frame: ForecastFrame): boolean { return this.retained.has(gridKey(manifest, frame)); }
  peek(manifest: ForecastManifest, frame: ForecastFrame): DecodedGrid | undefined {
    const key = gridKey(manifest, frame), previous = this.memory.get(key);
    if (!previous || previous.manifest === manifest) return previous;
    const value = { ...previous, manifest, frame };
    const receipt = this.receipts.get(previous);
    if (receipt) this.receipts.set(value, receipt);
    this.memory.set(key, value);
    return value;
  }
  saved(data: DecodedGrid): boolean { return this.receipts.get(data)?.saved === true; }
  subscribeFiles(listener: () => void): () => void { return pluginStorage.subscribeFiles(listener); }
  /** Reconcile old save receipts without decoding, touching LRU, or downloading. */
  async checkSaved(manifest: ForecastManifest, selected: readonly ForecastFrame[], signal: AbortSignal): Promise<boolean[]> {
    const before = selected.map(frame => {
      const data = this.peek(manifest, frame);
      return data && this.receipts.get(data);
    });
    const converted = selected.filter(frame => 'levels' in frame || 'records' in frame);
    const archived = selected.filter(frame => 'path' in frame);
    const [native, legacy] = await Promise.all([
      retainedConvertedGrids(this.baseUrl, manifest, converted, signal),
      frames.retained(archived.map(frame => ({ url: new URL(frame.path, this.baseUrl).href,
        identity: `grid-v1/${gridKey(manifest, frame)}`, byteLength: frame.bytes })), signal),
    ]);
    signal.throwIfAborted();
    const retained = new Map<ForecastFrame, boolean>([...converted.map((frame, i) => [frame, native[i]!] as const),
      ...archived.map((frame, i) => [frame, legacy[i]!] as const)]);
    return selected.map((frame, index) => {
      const saved = retained.get(frame)!, memory = this.peek(manifest, frame);
      if (memory) {
        const current = this.receipts.get(memory);
        if (current !== before[index]) return current?.saved === true;
        this.receipts.set(memory, { saved });
      }
      return saved;
    });
  }
  async prepare(manifest: ForecastManifest, frame: ForecastFrame, signal: AbortSignal, online: boolean): Promise<boolean> {
    signal.throwIfAborted();
    const memory = this.peek(manifest, frame);
    // Preparation may retry an optional save without evicting the usable display.
    if (memory) return this.saved(memory) || online && this.saved(await this.acquire(manifest, frame, signal, online));
    // Nearby frames are decoded ahead of time. Distant saved files need only a
    // receipt check; their bytes are authenticated when selected/warmed.
    if (!this.wants(manifest, frame)) {
      const selected = selectForecast(manifest, frame);
      const saved = selected.kind !== 'archive'
        ? await hasConvertedGrid(this.baseUrl, selected, signal)
        : await frames.has({
          url: new URL(selected.frame.path, this.baseUrl).href, identity: `grid-v1/${gridKey(manifest, frame)}`, byteLength: selected.frame.bytes, signal,
          retention: await forecastRetention(this.baseUrl, manifest, frame) });
      if (saved) return true;
    }
    return this.saved(await this.load(manifest, frame, signal, online));
  }
  constructor(readonly baseUrl: string, readonly native = false) {}
  /** One lazy catalog check serves overlays and route queries. Cancellation only
   * stops the network when its last consumer leaves; failures back off together. */
  async catalog(product: AwcGridProduct, signal: AbortSignal, online = true): Promise<GridProductState> {
    signal.throwIfAborted();
    let catalog = this.catalogs.get(product);
    if (!catalog) { catalog = { state: this.restore(product) }; this.catalogs.set(product, catalog); }
    if (!online) return catalog.state;
    const age = Date.now() - (catalog.updatedAt ?? -Infinity);
    if (!catalog.task && age >= 0 && age < (catalog.state.error ? 30_000 : 5 * 60_000)) return catalog.state;
    if (!catalog.task) {
      const record = catalog, controller = new AbortController();
      const task: CatalogTask = { controller, users: 0, result: Promise.resolve().then(async () => {
        controller.signal.throwIfAborted();
        try {
          const manifest = await this.refresh(product, controller.signal);
          controller.signal.throwIfAborted();
          record.state = { manifest, checkedAt: Date.now(), loading: false };
        } catch (error) {
          controller.signal.throwIfAborted();
          record.state = { ...record.state, error: error instanceof Error ? error.message : 'Forecast refresh failed' };
        }
        record.updatedAt = Date.now();
        return record.state;
      }).finally(() => { if (record.task === task) delete record.task; }) };
      catalog.task = task;
    }
    const task = catalog.task;
    task.users++;
    let active = true;
    const release = () => {
      if (!active) return;
      active = false;
      if (--task.users === 0) {
        if (catalog.task === task) delete catalog.task;
        task.controller.abort();
      }
    };
    signal.addEventListener('abort', release, { once: true });
    try { return await withAbort(task.result, signal); }
    finally { signal.removeEventListener('abort', release); release(); }
  }
  retryCatalog(product: AwcGridProduct): void {
    const catalog = this.catalogs.get(product);
    if (catalog) delete catalog.updatedAt;
  }
  restore(product: AwcGridProduct): GridProductState {
    try {
      const saved: unknown = JSON.parse(pluginStorage.slot(`grid-${product}`).read() ?? 'null');
      const valid: (value: unknown) => value is ForecastManifest = this.native ? isNativeCatalog : isAwcGridManifest;
      if (isRecord(saved) && (saved.endpoint === this.baseUrl || this.native && ['/weather/awc/grids/', '/weather/noaa/'].some(path => saved.endpoint === new URL(path, this.baseUrl).href)) && (!this.native || saved.hrrrSource === HRRR_DOWNLOAD_ROOT) && valid(saved.manifest) &&
        saved.manifest.product === product && saved.manifest.publishedAt <= Date.now() + 60_000) return {
          manifest: this.native && nativeManifest(saved.manifest) ? decodeNativeCatalog(saved.manifest) : saved.manifest, loading: false };
    } catch { /* Optional cache. */ }
    return { loading: false };
  }
  remember(manifest: ForecastManifest): boolean {
    try {
      const slot = pluginStorage.slot(`grid-${manifest.product}`), value = JSON.stringify({ endpoint: this.baseUrl,
        ...(this.native ? { hrrrSource: HRRR_DOWNLOAD_ROOT } : {}), manifest: nativeManifest(manifest) ? encodeNativeCatalog(manifest) : manifest });
      if (slot.read() !== value) slot.write(value);
      return true;
    } catch { return false; }
  }
  /** Read live metadata; the controller saves it after a matching file receipt. */
  async refresh(product: AwcGridProduct, signal: AbortSignal): Promise<ForecastManifest> {
    const manifest = this.native ? decodeNativeCatalog(await requestJson(new URL(`${product}.json`, this.baseUrl).href, isNativeCatalog, 'Weather forecast', { signal }))
      : await requestJson(new URL(`${product}.json`, this.baseUrl).href, isAwcGridManifest, 'Weather forecast', { signal });
    if (manifest.product !== product || manifest.publishedAt > Date.now() + 60_000) throw new Error('Forecast product or source clock mismatch');
    signal.throwIfAborted();
    return manifest;
  }
  async load(manifest: ForecastManifest, frame: ForecastFrame, signal: AbortSignal, online: boolean, onReady?: (data: DecodedGrid) => void): Promise<DecodedGrid> {
    signal.throwIfAborted();
    return this.peek(manifest, frame) ?? this.acquire(manifest, frame, signal, online, onReady);
  }
  private async acquire(manifest: ForecastManifest, frame: ForecastFrame, signal: AbortSignal, online: boolean, onReady?: (data: DecodedGrid) => void): Promise<DecodedGrid> {
    const done = weatherTiming('forecast-ready');
    let savedTiming: (() => void) | undefined;
    let live: DecodedGrid | undefined;
    const ready = (value: DecodedGrid) => {
      if (signal.aborted) return;
      live ??= { ...value, manifest, frame, endpoint: this.baseUrl }; done();
      savedTiming ??= weatherTiming('save-after-ready'); onReady?.(live);
    };
    const result = await (async () => {
      const selected = selectForecast(manifest, frame);
      if (selected.kind !== 'archive') return loadConvertedGrid(this.baseUrl, selected, signal, online, ready);
      const url = new URL(selected.frame.path, this.baseUrl).href;
      return frames.loadResult({ url, identity: `grid-v1/${gridKey(manifest, frame)}`, byteLength: selected.frame.bytes, run: loadForecast,
        retention: await forecastRetention(this.baseUrl, manifest, frame),
        label: 'This forecast time / altitude', signal, cacheOnly: !online, retries: 1,
        onReady: ready,
        validate: (bytes, signal) => decodeGrid(bytes, selected.manifest, selected.frame, signal),
      });
    })().finally(() => savedTiming?.());
    signal.throwIfAborted();
    // The immutable identity already validates these values. Preserve the
    // displayed object when only its persistence receipt needed recovery.
    const data = this.peek(manifest, frame) ?? live ?? result.value;
    this.receipts.set(data, { saved: result.saved });
    if (this.wants(manifest, frame)) this.memory.set(gridKey(manifest, frame), data);
    return data;
  }
}
