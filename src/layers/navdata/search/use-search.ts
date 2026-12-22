import { routingCatalog, type CatalogReadSource } from '../../../workspace/read-context';
import { useEffect, useMemo, useState } from 'react';

import type { FeatureCollectionResponse, MetarFeatureCollection, NavigationLayerId, SearchResult } from '@zlayer/contracts';
import { mergeMetarsIntoAirports, createNavigationSearch, normalizeRouteCoordinate, parseRouteCoordinate } from '@zlayer/domain';

import { fetchNavigationResult, regionalNavigationLayers, type NavigationIssue, type NavigationResult } from '../api';
import { useOnline } from '../../../core/use-online';
import { useInventoryVersion } from '../../../offline/use-inventory-version';
import { withStationAirports } from '../data/airport-stations';

const SEARCH_DEBOUNCE_MS = 120;

export type NavigationMatch = SearchResult | { layer: 'coordinate'; feature: SearchResult['feature'] };

type SearchState = {
  catalog: CatalogReadSource;
  query: string;
  layers: Array<{ id: NavigationLayerId; pending: boolean; result?: NavigationResult }>;
};

export function useNavigationSearch(
  catalog: CatalogReadSource | undefined,
  query: string,
  metars: MetarFeatureCollection | undefined,
  stations?: FeatureCollectionResponse,
): { results: NavigationMatch[]; loading: boolean; unavailable: NavigationLayerId[]; issues: NavigationIssue[] } {
  const text = query.trim().toUpperCase();
  const coordinate = useMemo(() => {
    const token = normalizeRouteCoordinate(text);
    return token ? parseRouteCoordinate(token) : undefined;
  }, [text]);
  const normalizedQuery = coordinate ? '' : text;
  const [state, setState] = useState<SearchState>();
  const online = useOnline();
  const inventoryVersion = useInventoryVersion();

  useEffect(() => {
    if (!catalog || normalizedQuery.length < 2) {
      setState(undefined);
      return;
    }

    let cancelled = false;
    const layers = regionalNavigationLayers(catalog);
    setState(previous => previous?.catalog === catalog && previous.query === normalizedQuery
      ? { ...previous, layers: previous.layers.map(layer => ({ ...layer, pending: true })) } : undefined);
    const timer = window.setTimeout(() => {
      setState(previous => previous ?? { catalog, query: normalizedQuery,
        layers: layers.map(({ id }) => ({ id, pending: true })) });
      for (const layer of layers) void fetchNavigationResult(layer, routingCatalog(catalog).revision, catalog.charts, catalog)
        .then(result => {
          if (cancelled) return;
          setState(previous => previous?.catalog === catalog && previous.query === normalizedQuery ? {
            ...previous, layers: previous.layers.map(entry => entry.id === layer.id
              ? { id: layer.id, pending: false, result } : entry),
          } : previous);
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [catalog, normalizedQuery, online, inventoryVersion]);

  const current = state?.catalog === catalog && state?.query === normalizedQuery ? state : undefined;
  // Station-only results obey the same debounce as the national feeds.
  const search = useMemo(() => createNavigationSearch(normalizedQuery), [normalizedQuery]);
  const matches = useMemo(() => {
    if (!current) return [];
    const collections = current.layers.flatMap(({ result }) => result?.collection ? [result.collection] : []);
    const airport = collections.find(collection => collection.meta.layer === 'airports');
    const combined = withStationAirports(airport, stations);
    return search(airport ? collections.map(collection => collection === airport ? combined! : collection)
      : [...collections, ...(combined ? [combined] : [])]);
  }, [current, search, stations]);
  // Weather does not affect ranking. Enrich only the bounded airport results.
  const results = useMemo(() => {
    if (!metars) return matches;
    const airports = matches.filter(result => result.layer === 'airports');
    if (!airports.length) return matches;
    const enriched = mergeMetarsIntoAirports({ type: 'FeatureCollection',
      features: airports.map(result => result.feature),
      meta: { revision: '', layer: 'airports', returned: airports.length, truncated: false },
    }, metars).features;
    let index = 0;
    return matches.map(result => result.layer === 'airports' ? { ...result, feature: enriched[index++]! } : result);
  }, [matches, metars]);
  if (coordinate && catalog) return {
    results: [{ layer: 'coordinate', feature: coordinate }], loading: false, unavailable: [], issues: [],
  };
  return {
    results,
    loading: Boolean(catalog && normalizedQuery.length >= 2 && (!current || current.layers.some(layer => layer.pending))),
    unavailable: current?.layers.filter(layer => !layer.pending && !layer.result?.collection).map(layer => layer.id) ?? [],
    issues: current?.layers.flatMap(layer => layer.result?.issues ?? []) ?? [],
  };
}
