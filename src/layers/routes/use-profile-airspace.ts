import { useEffect, useMemo, useRef, useState } from 'react';
import type { TerrainProfilePath } from '../terrain/public';
import { intersectAirspaceProfile, loadAirspaceProfile } from './airspace-client';
import type { AirspaceProfile } from './airspace-source';
import { profileAirspaceBounds, profileTfrVolumes, type AirspaceCrossing } from './profile-airspace';
import { createLayerStore, type LayerStore } from '../../core/layers/store';
import { useLayerSnapshot } from '../../core/layers/use-snapshot';
import type { NotamsApi, TfrDisplayState } from '../notams/public';
import type { SavedBundle } from '../../offline/bundle-repository';
import { observeOfflineInventory } from '../../offline/inventory-events';
import { savedProfileAirspace } from './offline';
import { jsonIdentity } from '../../core/data/json-identity';

const FRESH_MS = 60 * 60 * 1000;
type Result = { key: string; data?: AirspaceProfile; error?: string };
const empty: AirspaceCrossing[] = [];
const absent = createLayerStore<NotamsApi | undefined>(undefined), noTfrs = createLayerStore<TfrDisplayState | undefined>(undefined);
export function useProfileAirspace(paths: TerrainProfilePath[], active: boolean, pathKey = active ? JSON.stringify(paths) : '',
  bundles?: readonly SavedBundle[]) {
  const request = useMemo(() => paths, [pathKey]);
  const bounds = useMemo(() => active ? profileAirspaceBounds(request) : [], [active, request]);
  const saved = useMemo(() => bounds.length && bundles?.length ? savedProfileAirspace(bundles, bounds) : undefined, [bundles, bounds]);
  const sourceKey = useMemo(() => saved ? jsonIdentity(saved) : '', [saved]);
  const [attempt, setAttempt] = useState(0), [result, setResult] = useState<Result>();
  const pending = useRef<AbortController | undefined>(undefined);
  const latest = useRef<Result | undefined>(undefined), key = `${attempt}:${sourceKey}:${pathKey}`;
  const fresh = (r: Result | undefined) => r?.key === key && !!r.data &&
    Date.now() >= r.data.loadedAt && Date.now() - r.data.loadedAt < FRESH_MS;
  useEffect(() => {
    if (!active || !bounds.length) return;
    const refresh = () => {
      if (!pending.current && !fresh(latest.current)) setAttempt(v => v + 1);
    };
    window.addEventListener('online', refresh);
    // Repair replaces missing bytes without changing the manifest or route key.
    const stop = saved ? observeOfflineInventory(refresh) : undefined;
    // Refresh while visible, and on reopening if the retained result has aged out.
    const timer = window.setInterval(() => { if (latest.current?.data) refresh(); }, 60_000);
    return () => { stop?.(); window.removeEventListener('online', refresh); window.clearInterval(timer); };
  }, [active, key, bounds]);
  useEffect(() => {
    if (!active || !bounds.length || fresh(latest.current)) return;
    const controller = new AbortController();
    pending.current = controller;
    const publish = (next: Result) => { if (!controller.signal.aborted) { latest.current = next; setResult(next); } };
    void loadAirspaceProfile(request, controller.signal, saved).then(data => publish({ key, data }))
      .catch(error => publish({ key, error: error instanceof Error ? error.message : 'Airspace unavailable' }))
      .finally(() => { if (pending.current === controller) pending.current = undefined; });
    return () => { controller.abort(); if (pending.current === controller) pending.current = undefined; };
  }, [active, bounds, key]);
  const current = result?.key === key && (!result.data || fresh(result)) ? result : undefined;
  const data = current?.data;
  return { crossings: data?.crossings ?? empty, data, error: current?.error, loading: active && bounds.length > 0 && !current,
    retry: () => setAttempt(v => v + 1) };
}

export function useProfileTfrs(paths: TerrainProfilePath[], active: boolean, provider?: LayerStore<NotamsApi | undefined>,
  pathKey = active ? JSON.stringify(paths) : '') {
  const api = useLayerSnapshot(active ? provider ?? absent : absent);
  const state = useLayerSnapshot(api?.tfrs ?? noTfrs);
  const volumes = useMemo(() => state?.areas.length ? profileTfrVolumes(state.areas, paths) : [], [state?.areas, paths]);
  // Timing and freshness never restart intersections. Geometry/altitude changes do.
  const serialized = useMemo(() => pathKey + JSON.stringify(volumes), [pathKey, volumes]);
  const request = useMemo(() => [paths, volumes] as const, [serialized]);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ key: string; attempt: number; api: NotamsApi; data?: AirspaceCrossing[]; error?: string }>();
  const latest = useRef(result);
  useEffect(() => {
    if (!api || !request[0].length || !request[1].length || latest.current?.key === serialized && latest.current.api === api && latest.current.data) return;
    const controller = new AbortController();
    const publish = (next: NonNullable<typeof result>) => { if (!controller.signal.aborted) { latest.current = next; setResult(next); } };
    void intersectAirspaceProfile(...request, controller.signal).then(data => publish({ key: serialized, attempt, api, data }))
      .catch(error => publish({ key: serialized, attempt, api, error: error instanceof Error ? error.message : 'TFR profile unavailable' }));
    return () => controller.abort();
  }, [api, request, attempt]);
  const current = result?.key === serialized && result.api === api && (result.data || result.attempt === attempt) ? result : undefined;
  const crossings = useMemo(() => {
    const details = new Map(state?.areas.map(({ geometry: _geometry, ...area }) => [`TFR:${area.id}`, area]));
    return current?.data?.flatMap(crossing => {
      const tfr = details.get(crossing.volume.id);
      return tfr ? [{ ...crossing, volume: { ...crossing.volume, tfr } }] : [];
    }) ?? empty;
  }, [current?.data, state?.areas]);
  return { state, available: !!api, crossings, error: current?.error,
    loading: !!api && request[0].length > 0 && request[1].length > 0 && !current,
    retry: () => setAttempt(value => value + 1) };
}
