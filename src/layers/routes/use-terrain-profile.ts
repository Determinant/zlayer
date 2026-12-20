import { useEffect, useMemo, useRef, useState } from 'react';
import type { TerrainApi, TerrainProfile, TerrainProfilePath } from '../terrain/public';
import { createLayerStore, type LayerStore } from '../../core/layers/store';
import { useLayerSnapshot } from '../../core/layers/use-snapshot';
import { observeOfflineInventory } from '../../offline/inventory-events';

const absent = createLayerStore<TerrainApi | undefined>(undefined), noSource = createLayerStore('');
type Result = { key: string; api: TerrainApi; data?: TerrainProfile; error?: string; loading: boolean };
const reusable = (result: Result | undefined, key: string, api: TerrainApi | undefined) =>
  result?.key === key && result.api === api && result.data?.bins.every(bin =>
    bin.complete && bin.inner50.complete && bin.inner25.complete && bin.centerline.complete);
export function useTerrainProfile(provider: LayerStore<TerrainApi | undefined> | undefined, paths: TerrainProfilePath[],
  pathKey: string, halfWidthNm: number, active: boolean) {
  const api = useLayerSnapshot(active ? provider ?? absent : absent), source = useLayerSnapshot(api?.profileSource ?? noSource);
  const request = useMemo(() => ({ paths, halfWidthNm }), [paths, halfWidthNm]);
  const key = useMemo(() => JSON.stringify([source, halfWidthNm]) + pathKey, [source, halfWidthNm, pathKey]);
  const [result, setResult] = useState<Result>();
  const latest = useRef<Result | undefined>(undefined);
  const refresh = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    if (!active || !api || !request.paths.length) return;
    const controller = new AbortController();
    let busy = false, queued = false;
    const publish = (next: Result) => {
      if (!controller.signal.aborted) { latest.current = next; setResult(next); }
    };
    const run = async () => {
      busy = true;
      while (queued && !controller.signal.aborted && !reusable(latest.current, key, api)) {
        queued = false;
        const previous = latest.current;
        const retained = previous?.key === key && previous.api === api && previous.data ? { data: previous.data } : {};
        publish({ key, api, ...retained, loading: true });
        try { publish({ key, api, data: await api.sampleProfile(request, controller.signal), loading: false }); }
        catch (error) { publish({ key, api, ...retained, loading: false,
          error: error instanceof Error ? error.message : 'Terrain profile unavailable' }); }
      }
      busy = false;
    };
    const recover = () => {
      if (reusable(latest.current, key, api)) return;
      queued = true; if (!busy) void run();
    };
    // Repair events share one active query and one pending retry. A completed
    // result makes that retry unnecessary; partial terrain stays drawn meanwhile.
    refresh.current = recover;
    const stop = observeOfflineInventory(recover);
    window.addEventListener('online', recover); recover();
    return () => { refresh.current = undefined; stop(); window.removeEventListener('online', recover); controller.abort(); };
  }, [api, key, request, active]);
  const current = result?.key === key && result.api === api ? result : undefined;
  return { data: api ? current?.data : undefined, error: current?.error, available: !!api,
    loading: active && !!api && request.paths.length > 0 && (!current || current.loading), retry: () => refresh.current?.() };
}
