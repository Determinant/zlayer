import { expose } from 'comlink';
import type { TerrainSource } from '@zlayer/contracts';
import { createTerrainElevationReader } from './data';
import { sampleTerrainProfile } from './profile-sampling';
import type { TerrainProfile, TerrainProfileQuery } from './public';

export type ProfileRequest = TerrainProfileQuery & { id: number; sources: TerrainSource[]; sourceKey: string; base: string; tileUrl: string };
export type ProfileWorker = { sample(request: ProfileRequest): Promise<TerrainProfile>; cancel(id: number): void };
let sourceKey = '', reader: ReturnType<typeof createTerrainElevationReader> | undefined;
const jobs = new Map<number, AbortController>();
expose({
  async sample(request) {
    const controller = new AbortController(); jobs.set(request.id, controller);
    try {
      if (!reader || sourceKey !== request.sourceKey) {
        reader = createTerrainElevationReader(request.sources, request.base, request.tileUrl); sourceKey = request.sourceKey;
      }
      const bins = await sampleTerrainProfile(request, reader, controller.signal);
      return { bins, sourceKey: request.sourceKey, halfWidthNm: request.halfWidthNm };
    } finally { jobs.delete(request.id); }
  },
  cancel(id) { jobs.get(id)?.abort(); },
} satisfies ProfileWorker);
