import { useCallback, useEffect, useMemo, useState } from 'react';
import type { GeoPointFeature, MetarFeatureCollection, NavigationData, NavigationLayerId } from '@zlayer/contracts';
import type { CatalogReadSource } from '../../workspace/read-context';
import { NAVIGATION_LAYERS, type LayerVisibility } from './definitions';
import { useNavigationData } from './data/use-data';
import { useAirportStations } from './data/use-airport-stations';
import { withStationAirports } from './data/airport-stations';
import { useNavigationSearch } from './search/use-search';
import { resolveNavigationFeature } from './details/feature-details';

const hidden: LayerVisibility = { airports: false, navaids: false, fixes: false, 'vfr-waypoints': false };

/** Preserve the view's identity when only another consumer's collections change. */
export function useNavigationSubset(data: NavigationData, layers: readonly NavigationLayerId[]): NavigationData {
  const airports = layers.includes('airports') ? data.airports : undefined;
  const navaids = layers.includes('navaids') ? data.navaids : undefined;
  const fixes = layers.includes('fixes') ? data.fixes : undefined;
  const vfr = layers.includes('vfr-waypoints') ? data['vfr-waypoints'] : undefined;
  return useMemo(() => ({
    ...(airports && { airports }), ...(navaids && { navaids }), ...(fixes && { fixes }),
    ...(vfr && { 'vfr-waypoints': vfr }),
  }), [airports, navaids, fixes, vfr]);
}

/** Map and search use only regional editions. Routes has its own national reader. */
export function useNavDataController({ catalog, enabled, routesEnabled, savedVisibility, references, metars }: {
  catalog: CatalogReadSource | undefined;
  enabled: boolean;
  routesEnabled: boolean;
  savedVisibility: LayerVisibility;
  references: readonly NavigationLayerId[];
  metars: MetarFeatureCollection | undefined;
}) {
  const visibility = enabled ? savedVisibility : hidden;
  const visible = useMemo(() => NAVIGATION_LAYERS.filter(layer => visibility[layer.id]).map(layer => layer.id), [visibility]);
  const { data, loadState, loading, issues, airways } = useNavigationData(
    enabled || references.length ? catalog : undefined, visibility, references);
  const regional = useNavigationSubset(data, visible);
  const globalAirports = useAirportStations(enabled || routesEnabled);
  const stations = visibility.airports ? globalAirports.collection : undefined;
  const mapData = useMemo(() => {
    const airports = withStationAirports(regional.airports, stations);
    return airports && airports !== regional.airports ? { ...regional, airports } : regional;
  }, [regional, stations]);
  const visibleFeatureCount = useMemo(() => Object.values(mapData)
    .reduce((count, collection) => count + collection.features.length, 0), [mapData]);
  const resolveFeature = useCallback((feature: GeoPointFeature) => resolveNavigationFeature(feature, mapData), [mapData]);

  const [query, setQuery] = useState('');
  useEffect(() => { if (!enabled) setQuery(''); }, [enabled]);
  const search = useNavigationSearch(enabled ? catalog : undefined, query, metars, globalAirports.collection);
  return {
    visibility, globalAirports, visibleFeatureCount, resolveFeature, references: data,
    startup: { enabled, visibility, loadState, loading, issues, airways },
    input: { data: mapData, navigationData: regional, globalAirports, visibility, airways, loadState },
    search: { ...search, query, onQueryChange: setQuery, stationError: globalAirports.error,
      loading: search.loading || query.trim().length >= 2 && globalAirports.loading },
  };
}
