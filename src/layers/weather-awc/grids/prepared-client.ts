import { transferFile } from '../../../core/storage/file-transfer';
import { pluginStorage } from '../storage';
import { gridKey, forecastPath } from './identity';
import type { NativeFrame, NativeManifest } from './native-source';
import { terrainKey, terrainPath } from './model-terrain';
import { acquireForecast } from './loading';
import { inWorker } from './worker-client';
import type { GridBand } from './packed';

export const MAX_ARTIFACT_BYTES = 16 * 1024 * 1024;
const pressureLevels = pluginStorage.files('pressure-levels', {
  maxEntries: 64, maxBytes: 256 * 1024 * 1024, maxFileBytes: MAX_ARTIFACT_BYTES, maxUnusedMs: 48 * 3600000,
});
const terrain = pluginStorage.files('model-terrain', {
  maxEntries: 4, maxBytes: 32 * 1024 * 1024, maxFileBytes: 8 * 1024 * 1024, maxUnusedMs: 48 * 3600000,
});
export type WindFile = { source: { url: string; identity: string }; retained: typeof pressureLevels.retained };
export const digest = async (bytes: ArrayBuffer) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
  .map(n => n.toString(16).padStart(2, '0')).join('');

/** Authentication is shared by direct forecasts and cached interpolation inputs. */
export async function preparedSource(baseUrl: string, manifest: NativeManifest, frame: NativeFrame, modelTerrain = false) {
  const identity = await digest(new TextEncoder().encode(modelTerrain ? terrainKey(manifest, frame) : gridKey(manifest, frame)).buffer);
  const path = modelTerrain ? terrainPath(manifest, identity) : forecastPath(manifest, frame, identity);
  return { url: new URL(path, baseUrl).href, identity };
}

/** Prefer a map input that is already saved over acquiring its regional view. */
export async function hasWindInput(baseUrl: string, manifest: NativeManifest, frame: NativeFrame, modelTerrain: boolean, signal: AbortSignal) {
  return (modelTerrain ? terrain : pressureLevels).has({ ...await preparedSource(baseUrl, manifest, frame, modelTerrain), signal });
}

export function downloadPrepared(source: { url: string; identity: string }, signal: AbortSignal, maximumBytes = MAX_ARTIFACT_BYTES) {
  return transferFile({ url: source.url, label: 'Prepared forecast', maximumBytes, timeoutMs: 45_000, retries: 1, signal,
    validateResponse(response) {
      if (response.headers.get('x-weather-artifact') !== source.identity || !/^[a-f0-9]{64}$/.test(response.headers.get('x-weather-sha256') ?? '')) {
        throw new Error('Prepared forecast identity is missing or mismatched');
      }
    } }, async ({ blob, response }) => {
      const bytes = await blob.arrayBuffer();
      if (await digest(bytes) !== response.headers.get('x-weather-sha256')) throw new Error('Prepared forecast checksum mismatch');
      return bytes;
    });
}

/** Every consumer shares the same decoded representation. Admission belongs to
 * each input, so a map interpolation cannot hold up an entire route calculation.
 * Returned buffers are borrowed: consumers must not mutate or transfer them. */
async function loadWindInput<T>(baseUrl: string, manifest: NativeManifest, frame: NativeFrame, modelTerrain: boolean,
  signal: AbortSignal, online: boolean, validate: (bytes: ArrayBuffer, signal: AbortSignal) => Promise<T>) {
  const source = await preparedSource(baseUrl, manifest, frame, modelTerrain);
  const files = modelTerrain ? terrain : pressureLevels;
  const result = await files.deriveResult({ ...source, label: 'Wind interpolation input', signal, cacheOnly: !online, run: acquireForecast,
    create: signal => downloadPrepared(source, signal, modelTerrain ? 8 * 1024 * 1024 : MAX_ARTIFACT_BYTES), validate });
  return { ...result, file: { source, retained: files.retained } };
}

export function loadWindPressure(baseUrl: string, manifest: NativeManifest, frame: NativeFrame, signal: AbortSignal, online: boolean) {
  const geometry = { grid: manifest.grid, fields: manifest.fields };
  return loadWindInput(baseUrl, manifest, frame, false, signal, online,
    (bytes, signal) => inWorker(signal, worker => worker.call<{ buffer: ArrayBuffer; bands: GridBand[] }>(remote => remote.decodePacked(bytes, geometry))));
}

export function loadWindTerrain(baseUrl: string, manifest: NativeManifest, frame: NativeFrame, signal: AbortSignal, online: boolean) {
  return loadWindInput(baseUrl, manifest, frame, true, signal, online,
    (bytes, signal) => inWorker(signal, worker => worker.call<Float32Array<ArrayBuffer>>(remote => remote.decodeTerrain(bytes, manifest.grid))));
}
