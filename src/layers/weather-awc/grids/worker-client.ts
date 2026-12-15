import { WorkerClient } from '../../../core/data/worker-client';
import { ResourceError } from '../../../core/data/errors';
import type { GridConversionWorker } from './conversion.worker';
import { loadForecast } from './loading';

let sharedWorker: WorkerClient<GridConversionWorker> | undefined;
let idleTimer: ReturnType<typeof setTimeout> | undefined;
let busy = false;
export function createWorker() {
  try { return new WorkerClient<GridConversionWorker>(new Worker(new URL('./conversion.worker.ts', import.meta.url), { type: 'module' }), 'Weather worker unavailable'); }
  catch (cause) { throw new ResourceError('worker', 'Weather worker unavailable', { cause }); }
}
export function releaseConversionWorker() {
  clearTimeout(idleTimer); idleTimer = undefined;
  if (!busy) { sharedWorker?.dispose(); sharedWorker = undefined; }
}
export function inWorker<T>(signal: AbortSignal, work: (worker: WorkerClient<GridConversionWorker>) => Promise<T>): Promise<T> {
  return loadForecast(signal, async () => {
    signal.throwIfAborted();
    if (busy) throw new Error('Forecast worker admission is not serialized');
    clearTimeout(idleTimer); idleTimer = undefined;
    if (!sharedWorker || sharedWorker.retired) sharedWorker = createWorker();
    const worker = sharedWorker; busy = true;
    const cancel = () => worker.dispose(); signal.addEventListener('abort', cancel, { once: true });
    try { return await work(worker); }
    catch (error) { worker.dispose(); throw error; }
    finally {
      signal.removeEventListener('abort', cancel);
      try { if (!worker.retired) await worker.call(remote => remote.reset()); }
      finally { busy = false; idleTimer = setTimeout(releaseConversionWorker, 30_000); }
    }
  });
}
