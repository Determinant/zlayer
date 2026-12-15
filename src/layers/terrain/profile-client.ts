import { WorkerClient } from '../../core/data/worker-client';
import type { ProfileRequest, ProfileWorker } from './profile.worker';

export function createTerrainProfileClient() {
  let client: WorkerClient<ProfileWorker> | undefined, next = 0;
  return {
    async sample(request: Omit<ProfileRequest, 'id'>, signal: AbortSignal) {
      signal.throwIfAborted();
      if (!client || client.retired) client = new WorkerClient<ProfileWorker>(new Worker(new URL('./profile.worker.ts', import.meta.url),
        { type: 'module' }), 'Terrain profile unavailable');
      const current = client, id = ++next;
      const cancel = () => { void current.call(remote => remote.cancel(id)).catch(() => {}); };
      signal.addEventListener('abort', cancel, { once: true });
      try {
        const result = await current.call(remote => {
          signal.throwIfAborted();
          return remote.sample({ ...request, id });
        });
        signal.throwIfAborted(); return result;
      } finally { signal.removeEventListener('abort', cancel); }
    },
    dispose() { client?.dispose(); client = undefined; },
  };
}
