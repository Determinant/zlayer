import type { PreferredRoutesData, PreferredRoutesResource } from '@zlayer/contracts';
import { fetchJson } from '../../core/data/fetch-json';
import { preferredRoutesDocumentGuard } from '../../core/data/references';
import { ResourceCache } from '../../core/data/resource-cache';

const cache = new ResourceCache<PreferredRoutesData>();

export function fetchPreferredRoutes(resource: PreferredRoutesResource, revision: string): Promise<PreferredRoutesData> {
  const key = JSON.stringify([revision, resource]);
  return cache.get(key, () => fetchJson(resource.url,
    preferredRoutesDocumentGuard(resource, revision),
    'FAA preferred routes',
    { policy: resource.cacheOnly ? 'cache-only' : 'cache-first' },
  ));
}
