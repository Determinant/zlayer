import { createLayerStore } from '../../src/core/layers/store';
import type { TerrainApi, TerrainProfile, TerrainProfileQuery } from '../../src/layers/terrain/public';
import type { FlightProfile } from '@zlayer/domain';

/** Controlled provider for the real hook's reuse, cancellation and recovery checks. */
export function createProfileProbe() {
  const source = createLayerStore('probe-1');
  const probe = {
    mode: 'complete' as 'complete' | 'partial' | 'error' | 'deferred',
    elevations: [100],
    calls: [] as { signal: AbortSignal; resolve(): void }[],
    source: source.publish,
    async sample(query: TerrainProfileQuery, signal: AbortSignal): Promise<TerrainProfile> {
      const data: TerrainProfile = { sourceKey: source.getSnapshot(), halfWidthNm: query.halfWidthNm,
        bins: query.paths.flatMap(path => probe.elevations.map((elevationFt, i, elevations) => {
          const sample = { elevationFt, complete: probe.mode !== 'partial' };
          return { ...sample, pathId: path.id, startNm: path.startNm + path.distanceNm * i / elevations.length,
            endNm: path.startNm + path.distanceNm * (i + 1) / elevations.length,
            inner25: sample, inner50: sample, centerline: sample };
        })) };
      let resolve!: () => void;
      const pending = new Promise<TerrainProfile>(done => { resolve = () => done(data); });
      probe.calls.push({ signal, resolve });
      if (probe.mode === 'error') throw new Error('Probe unavailable');
      if (probe.mode !== 'deferred') resolve();
      return pending;
    },
  };
  return { probe, api: (api: TerrainApi): TerrainApi => ({ ...api, profileSource: source, sampleProfile: probe.sample }) };
}

declare global {
  interface Window {
    profileProbe: ReturnType<typeof createProfileProbe>['probe'];
    profileConnections: { terrain: { activate(): void; deactivate(): void }; routes: { activate(): void; deactivate(): void };
      notams?: { activate(): void; deactivate(): void } | undefined;
      flight(): FlightProfile | undefined };
  }
}
