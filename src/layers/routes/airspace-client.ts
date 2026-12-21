import { WorkerClient } from '../../core/data/worker-client';
import { ResourceError } from '../../core/data/errors';
import { chartRoot } from '../../workspace/catalog/feed';
import type { TerrainProfilePath } from '../terrain/public';
import type { AirspaceProfile } from './airspace-source';
import type { AirspaceWorker } from './airspace.worker';
import type { Remote } from 'comlink';
import type { ProfileAirspace } from './profile-airspace';
import type { SavedAirspace } from './offline';

/** One request owns its worker, including fetch, decoding and synchronous intersection. */
async function readProfile<T>(signal: AbortSignal, read: (remote: Remote<AirspaceWorker>) => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  let reader: WorkerClient<AirspaceWorker>;
  try {
    reader = new WorkerClient<AirspaceWorker>(new Worker(new URL('./airspace.worker.ts', import.meta.url), { type: 'module' }),
      'Airspace reader unavailable. Retry to restart it.');
  } catch (cause) { throw new ResourceError('worker', 'Airspace reader unavailable. Retry to restart it.', { cause }); }
  const abort = () => reader.dispose();
  signal.addEventListener('abort', abort, { once: true });
  try {
    signal.throwIfAborted();
    const result = await reader.call(read);
    signal.throwIfAborted();
    return result;
  } catch (error) { signal.throwIfAborted(); throw error; }
  finally { signal.removeEventListener('abort', abort); reader.dispose(); }
}

export async function loadAirspaceProfile(paths: TerrainProfilePath[], signal: AbortSignal, saved?: SavedAirspace): Promise<AirspaceProfile> {
  const root = new URL(chartRoot(), globalThis.location.href).href;
  const result = await readProfile(signal, remote => remote.prepare(paths, root, saved));
  // Reuse age belongs to the receiving view's clock, not worker execution time.
  return { ...result, loadedAt: Date.now() };
}

export function intersectAirspaceProfile(paths: TerrainProfilePath[], volumes: ProfileAirspace[], signal: AbortSignal) {
  return readProfile(signal, remote => remote.intersect(paths, volumes));
}
