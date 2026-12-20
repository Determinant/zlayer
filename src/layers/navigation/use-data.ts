import { routingCatalog, type CatalogReadSource } from '../../workspace/read-context';
import { useEffect, useMemo, useRef, useState } from 'react';

import type {
  AirwayDataResponse,
  FeatureCollectionResponse,
  NavigationData,
  NavigationLayerId,
} from '@zlayer/contracts';

import { fetchAirways, fetchNavigationResult, navigationRequestKey, regionalNavigationLayers, type NavigationIssue } from './api';
import type { LayerVisibility } from './definitions';
import { useOnline } from '../../core/use-online';
import { useInventoryVersion } from '../../offline/use-inventory-version';

export type NavigationLoadStatus = 'loading' | 'ready' | 'partial' | 'error';
export type NavigationLoadState = Partial<Record<NavigationLayerId, NavigationLoadStatus>>;

export function useNavigationData(
  catalog: CatalogReadSource | undefined,
  visibility: LayerVisibility,
  airwaysEnabled = visibility.fixes,
): { data: NavigationData; loadState: NavigationLoadState; loading: boolean; issues: NavigationIssue[]; airways: AirwayDataResponse | undefined } {
  const [loaded, setLoaded] = useState<Partial<Record<NavigationLayerId, {
    key: string; status: NavigationLoadStatus; collection?: FeatureCollectionResponse | undefined; issues?: NavigationIssue[];
  }>>>({});
  const online = useOnline();
  const inventoryVersion = useInventoryVersion();
  const [airwayState, setAirwayState] = useState<{ key: string; data: AirwayDataResponse | undefined }>();
  const routing = catalog ? routingCatalog(catalog) : undefined;
  const airwayKey = routing?.airways ? JSON.stringify([routing.revision, routing.airways]) : undefined;

  useEffect(() => {
    if (!routing || !airwaysEnabled || !airwayKey) { setAirwayState(undefined); return; }
    const resource = routing.airways;
    if (!resource) return;
    let cancelled = false;
    const load = () => {
      void fetchAirways(resource, routing.revision).then(data => {
        if (!cancelled) setAirwayState({ key: airwayKey, data });
      }).catch(() => {
        // Chart-use tags still provide enroute filtering offline. A failed
        // optional airway request must also settle the initial loading state.
        if (!cancelled) setAirwayState(current => current?.key === airwayKey
          ? current : { key: airwayKey, data: undefined });
      });
    };
    load();
    return () => { cancelled = true; };
  }, [routing, airwayKey, airwaysEnabled, online, inventoryVersion]);

  // A visibility change affects only the layers whose demand changed. A
  // reconnect, inventory repair or new catalog starts a fresh acquisition.
  const active = useRef(new Map<NavigationLayerId, object>());
  useEffect(() => {
    const requests = active.current;
    setLoaded(current => {
      if (!catalog) return Object.keys(current).length ? {} : current;
      const next: typeof current = {};
      for (const layer of regionalNavigationLayers(catalog)) {
        const entry = current[layer.id];
        if (entry?.key === navigationRequestKey(layer, routingCatalog(catalog).revision, catalog.charts, catalog)) next[layer.id] = entry;
      }
      return Object.keys(next).length === Object.keys(current).length ? current : next;
    });
    return () => requests.clear();
  }, [catalog, online, inventoryVersion]);

  useEffect(() => {
    if (!catalog) return;
    const requests = active.current;
    for (const layer of regionalNavigationLayers(catalog)) {
      const id = layer.id;
      if (!visibility[id]) { requests.delete(id); continue; }
      if (requests.has(id)) continue;
      const request = {};
      requests.set(id, request);
      const revision = routingCatalog(catalog).revision;
      const key = navigationRequestKey(layer, revision, catalog.charts, catalog);
      setLoaded(current => ({ ...current, [id]: { key, status: 'loading',
        collection: current[id]?.key === key ? current[id]?.collection : undefined } }));
      void fetchNavigationResult(layer, revision, catalog.charts, catalog).then(({ collection, issues }) => {
        if (requests.get(id) !== request) return;
        setLoaded(current => ({ ...current, [id]: { key,
          status: !collection ? 'error' : issues.length ? 'partial' : 'ready', collection, issues } }));
      });
    }
  }, [catalog, visibility, online, inventoryVersion]);

  const { data, loadState, issues, loading } = useMemo(() => {
    const data: NavigationData = {};
    const loadState: NavigationLoadState = {};
    const issues: NavigationIssue[] = [];
    let loading = false;
    for (const layer of catalog ? regionalNavigationLayers(catalog) : []) {
      const entry = loaded[layer.id];
      if (!catalog || entry?.key !== navigationRequestKey(layer, routingCatalog(catalog).revision, catalog.charts, catalog)) {
        if (visibility[layer.id]) loading = true;
        continue;
      }
      if (visibility[layer.id] && entry.status === 'loading') loading = true;
      loadState[layer.id] = entry.status;
      if (entry.collection) data[layer.id] = entry.collection;
      if (visibility[layer.id]) issues.push(...entry.issues ?? []);
    }
    return { data, loadState, issues, loading };
  }, [catalog, loaded, visibility]);
  const airwaysCurrent = airwayKey !== undefined && airwayState?.key === airwayKey;
  return { data, loadState, issues, loading: loading || !!(airwaysEnabled && routing?.airways && !airwaysCurrent),
    airways: airwaysCurrent ? airwayState?.data : undefined };
}
