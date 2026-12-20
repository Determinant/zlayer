import { isAwcGridManifest, isRecord, isSha256, type AwcGridProduct } from '@zlayer/contracts';
import { pluginStorage } from '../storage';
import { preparedJson } from '../prepared-file';
import { pluginFileKey } from '../../../core/storage/plugin-file-cache';
import { optionalStorage } from '../../../core/storage/optional-storage';
import { HRRR_DOWNLOAD_ROOT, nativeManifest, type ForecastManifest } from './native-source';
import { isNativeCatalog, encodeNativeCatalog, decodeNativeCatalog } from './native-catalog';

const MAX_BYTES = 4 * 1024 * 1024;
const catalogs = pluginStorage.files('grid-catalogs', {
  maxEntries: 6, maxBytes: 6 * MAX_BYTES, maxFileBytes: MAX_BYTES, maxUnusedMs: 48 * 3600000,
});

function validate(value: unknown, product: AwcGridProduct, native: boolean): ForecastManifest {
  const manifest = native ? isNativeCatalog(value) ? decodeNativeCatalog(value) : undefined : isAwcGridManifest(value) ? value : undefined;
  if (!manifest || manifest.product !== product || manifest.publishedAt > Date.now() + 60_000) throw new Error('Invalid saved forecast catalog');
  return manifest;
}
const reference = (endpoint: string, product: AwcGridProduct, sha256: string, native: boolean, signal: AbortSignal) => ({
  url: new URL(`${product}.json`, endpoint).href, identity: `catalog-v1/${sha256}`, label: 'Forecast catalog', signal,
  retention: { group: `${product}-catalog`, cohort: sha256 },
  validate: async (bytes: ArrayBuffer) => validate(await preparedJson(bytes, sha256), product, native),
});

/** Large catalogs live with forecast files; settings retain only their authenticated pointer. */
export async function restoreGridCatalog(endpoint: string, product: AwcGridProduct, native: boolean, signal: AbortSignal): Promise<ForecastManifest | undefined> {
  try {
    signal.throwIfAborted();
    const saved: unknown = JSON.parse(pluginStorage.slot(`grid-${product}`).read() ?? 'null');
    if (!isRecord(saved) || typeof saved.endpoint !== 'string' || native && saved.hrrrSource !== HRRR_DOWNLOAD_ROOT) return undefined;
    const compatible = saved.endpoint === endpoint || native &&
      ['/weather/awc/grids/', '/weather/noaa/'].some(path => saved.endpoint === new URL(path, endpoint).href);
    if (!compatible) return undefined;
    if (saved.version === 1 && isSha256(saved.sha256)) {
      return await catalogs.derive({ ...reference(saved.endpoint, product, saved.sha256, native, signal), cacheOnly: true,
        create: async () => { throw new Error('Forecast catalog is not saved'); } });
    }
    // Existing inline catalogs remain readable until a replacement is fully saved.
    return validate(saved.manifest, product, native);
  } catch { signal.throwIfAborted(); return undefined; }
}

export async function rememberGridCatalog(endpoint: string, manifest: ForecastManifest, native: boolean, signal: AbortSignal,
  ready?: (signal: AbortSignal) => Promise<boolean>): Promise<boolean> {
  try {
    const locks = globalThis.navigator?.locks;
    if (!locks) return false;
    const slot = pluginStorage.slot(`grid-${manifest.product}`);
    // Serialize the file save and pointer replacement across map/route consumers
    // and windows, retaining the predecessor until the new pointer commits.
    return await optionalStorage(signal => locks.request(slot.key, { signal }, async () => {
      let previous: unknown;
      try { previous = JSON.parse(slot.read() ?? 'null'); } catch { /* A corrupt pointer has no file to retain. */ }
      if (isRecord(previous) && previous.endpoint === endpoint && typeof previous.checkedAt === 'number' &&
        previous.checkedAt <= Date.now() + 60_000 && (previous.checkedAt > manifest.checkedAt ||
          typeof previous.runTime === 'number' && previous.runTime <= previous.checkedAt && previous.runTime > manifest.runTime)) return false;
      const bytes = new TextEncoder().encode(JSON.stringify(nativeManifest(manifest) ? encodeNativeCatalog(manifest) : manifest)).buffer;
      const sha256 = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(value => value.toString(16).padStart(2, '0')).join('');
      const input = reference(endpoint, manifest.product, sha256, native, signal);
      const keep = [pluginFileKey(input)];
      if (isRecord(previous) && previous.version === 1 && typeof previous.endpoint === 'string' && isSha256(previous.sha256)) {
        try { keep.push(pluginFileKey(reference(previous.endpoint, manifest.product, previous.sha256, native, signal))); }
        catch { /* An invalid prior address must not block a replacement save. */ }
      }
      const result = await catalogs.deriveResult({ ...input, retention: { ...input.retention, keep }, create: async () => bytes });
      signal.throwIfAborted();
      if (!result.saved || ready && !await ready(signal)) return false;
      signal.throwIfAborted();
      const value = JSON.stringify({ version: 1, endpoint,
        ...(native ? { hrrrSource: HRRR_DOWNLOAD_ROOT } : {}), sha256, checkedAt: manifest.checkedAt, runTime: manifest.runTime });
      if (slot.read() !== value) slot.write(value);
      return true;
    }), signal);
  } catch { signal.throwIfAborted(); return false; }
}
