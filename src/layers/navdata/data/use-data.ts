import { routingCatalog, type CatalogReadSource } from '../../../workspace/read-context';
import { useEffect, useMemo, useRef, useState } from 'react';

import type {
  AirwayDataResponse,
  FeatureCollectionResponse,
  NavigationData,
  NavigationLayerId,
} from '@zlayer/contracts';

import { fetchAirways, fetchNavigationResult, navigationRequestKey, regionalNavigationLayers, type NavigationIssue } from '../api';
import type { LayerVisibility } from '../definitions';
import { useOnline } from '../../../core/use-online';
import { useInventoryVersion } from '../../../offline/use-inventory-version';

export type NavigationLoadStatus = 'loading' | 'ready' | 'partial' | 'error';
export type NavigationLoadState = Partial<Record<NavigationLayerId, NavigationLoadStatus>>;
const noReferences: readonly NavigationLayerId[] = [];

/** Share reads with reference consumers, but report readiness only for the map. */
export function useNavigationData(
  catalog: CatalogReadSource | undefined,
  visibility: LayerVisibility,
  references: readonly NavigationLayerId[] = noReferences,
): { data: NavigationData; loadState: NavigationLoadState; loading: boolean; issues: NavigationIssue[]; airways: AirwayDataResponse | undefined } {
  const airwaysEnabled = visibility.fixes;
  const layers = useMemo(() => {
    if (!catalog) return [];
    const revision = routingCatalog(catalog).revision;
    return regionalNavigationLayers(catalog)
      .filter(({ id }) => visibility[id] || references.includes(id))
      .map(layer => ({ layer, revision, key: navigationRequestKey(layer, revision, catalog.charts, catalog) }));
  }, [catalog, visibility, references]);
  const [loaded, setLoaded] = useState<Partial<Record<NavigationLayerId, {
    key: string; status: NavigationLoadStatus; collection?: FeatureCollectionResponse | undefined; issues?: NavigationIssue[];
  }>>>({});
  const online = useOnline();
  const inventoryVersion = useInventoryVersion();
  const [airwayState, setAirwayState] = useState<{ key: string; data: AirwayDataResponse | undefined }>();
  const routing = catalog ? routingCatalog(catalog) : undefined;
  const airwayKey = routing?.airways ? JSON.stringify([routing.revision, routing.airways]) : undefined;

  useEffect(() => {
    if (!routing?.airways || !airwaysEnabled || !airwayKey) { setAirwayState(undefined); return; }
    let cancelled = false;
    void fetchAirways(routing.airways, routing.revision).then(data => {
      if (!cancelled) setAirwayState({ key: airwayKey, data });
    }).catch(() => {
      // Chart-use tags still provide enroute filtering when the optional feed fails.
      if (!cancelled) setAirwayState(current => current?.key === airwayKey
        ? current : { key: airwayKey, data: undefined });
    });
    return () => { cancelled = true; };
  }, [routing, airwayKey, airwaysEnabled, online, inventoryVersion]);

  // A visibility change affects only the layers whose demand changed. A
  // reconnect, inventory repair or new catalog starts a fresh acquisition.
  const active = useRef(new Map<NavigationLayerId, object>());
  useEffect(() => {
    const requests = active.current;
    return () => requests.clear();
  }, [catalog, online, inventoryVersion]);

  useEffect(() => {
    const requests = active.current;
    setLoaded(current => {
      const next: typeof current = {};
      for (const { layer, key } of layers) {
        const entry = current[layer.id];
        if (entry?.key === key) next[layer.id] = entry;
      }
      return Object.keys(next).length === Object.keys(current).length ? current : next;
    });
    if (!catalog) return;
    for (const id of requests.keys()) if (!layers.some(({ layer }) => layer.id === id)) requests.delete(id);
    for (const { layer, key, revision } of layers) {
      const id = layer.id;
      if (requests.has(id)) continue;
      const request = {};
      requests.set(id, request);
      setLoaded(current => ({ ...current, [id]: { key, status: 'loading',
        collection: current[id]?.key === key ? current[id]?.collection : undefined } }));
      void fetchNavigationResult(layer, revision, catalog.charts, catalog).then(({ collection, issues }) => {
        if (requests.get(id) !== request) return;
        setLoaded(current => ({ ...current, [id]: { key,
          status: !collection ? 'error' : issues.length ? 'partial' : 'ready', collection, issues } }));
      });
    }
  }, [catalog, layers, online, inventoryVersion]);

  const { data, loadState, issues, loading } = useMemo(() => {
    const data: NavigationData = {};
    const loadState: NavigationLoadState = {};
    const issues: NavigationIssue[] = [];
    let loading = false;
    for (const { layer: { id }, key } of layers) {
      const entry = loaded[id];
      if (entry?.key !== key) {
        if (visibility[id]) loading = true;
        continue;
      }
      if (entry.collection) data[id] = entry.collection;
      if (!visibility[id]) continue;
      if (entry.status === 'loading') loading = true;
      loadState[id] = entry.status;
      issues.push(...entry.issues ?? []);
    }
    return { data, loadState, issues, loading };
  }, [layers, loaded, visibility]);
  const airwaysCurrent = airwaysEnabled && airwayKey !== undefined && airwayState?.key === airwayKey;
  return { data, loadState, issues, loading: loading || !!(airwaysEnabled && routing?.airways && !airwaysCurrent),
    airways: airwaysCurrent ? airwayState?.data : undefined };
}
