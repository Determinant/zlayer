import { useEffect, useMemo } from 'react';
import type { CatalogResponse, NavigationData } from '@zlayer/contracts';
import { type RouteDraft, type RoutePlan } from '@zlayer/domain';
import { useRouteBearing } from './use-reference-bearing';
import { useRouteReferences, type RouteLoadStatus, type RouteAirportStations } from './use-references';
import { normalizeResolvedRoute, routeResolver } from './resolver';

export type { RouteLoadStatus } from './use-references';

export function useRoutePlan(
  catalog: CatalogResponse | undefined,
  draft: RouteDraft,
  onNormalize?: (edit: (current: RouteDraft) => RouteDraft) => void,
  airportStations?: RouteAirportStations,
): { plan: RoutePlan; data: NavigationData; status: RouteLoadStatus; pending: boolean } {
  const active = draft.entries.length > 0;
  const { resolver, data, terminal, status, pending } = useRouteResolver(catalog, active, draft, airportStations);
  const resolved = useMemo(() => resolver(draft), [draft, resolver]);
  const { plan, normalized } = useMemo(() => {
    // A failed round has settled too. Its missing products can still hide
    // duplicate stations or entire legs until recovery.
    if (pending || status !== 'ready') return { plan: resolved, normalized: draft };
    return normalizeResolvedRoute(draft, resolved, resolver, terminal);
  }, [draft, resolver, resolved, terminal, status, pending]);
  useEffect(() => { if (normalized !== draft) onNormalize?.(current => current === draft ? normalized : current); }, [draft, normalized, onNormalize]);
  return { plan, data, status, pending };
}

/** One resource subscription and shared national index for an active view. */
export function useRouteResolver(catalog: CatalogResponse | undefined, active: boolean, draft?: RouteDraft, airportStations?: RouteAirportStations) {
  const { data, airways, terminal, preferred, status, pending } = useRouteReferences(catalog, active, airportStations);
  const magnetic = useRouteBearing(catalog?.revision, data, active ? draft?.entries : undefined);
  // GPS coordinates resolve independently of navigation-resource availability.
  const resolver = useMemo(() => routeResolver(data, airways, terminal, preferred, magnetic), [data, airways, terminal, preferred, magnetic]);
  return { resolver, data, terminal, status, pending };
}
