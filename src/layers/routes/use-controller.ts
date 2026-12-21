import { useCallback, useEffect, useMemo, useState, type ComponentProps } from 'react';
import { DEFAULT_ROUTE_PROFILE } from '@zlayer/domain';
import type { CatalogResponse } from '@zlayer/contracts';
import type { GpsService } from '../../core/gps/service';
import type { RouteBar } from './bar';
import type { RouteMapPreview } from './map-preview';
import type { RouteEditingActions } from './public';
import { useRouteDraft } from './use-draft';
import { useRoutePlan } from './use-plan';
import type { RouteAirportStations } from './use-references';
import { useDirectTo } from './use-direct-to';
import { EMPTY_ROUTE_DRAFT, insertRouteFeature, removeRouteEntry, replaceRouteFeature } from './draft';

/** Own route intent, transient previews and edits together. Unloading stops plan
 * demand and clears previews without replacing the saved draft. */
export function useRouteController({ catalog, enabled, gps, directToEnabled, airportStations }: {
  catalog: CatalogResponse | undefined; enabled: boolean;
  airportStations?: RouteAirportStations;
  gps: Pick<GpsService, 'subscribe' | 'getSnapshot'>; directToEnabled: boolean;
}) {
  const [draft, update, conflict] = useRouteDraft();
  const onCruiseAltitudeChange = useCallback((cruiseAltitudeFt: number) => update(current => ({ ...current,
    profile: { ...(current.profile ?? DEFAULT_ROUTE_PROFILE), cruiseAltitudeFt },
  })), [update]);
  const [focusNonce, setFocusNonce] = useState(0);
  const [recommendations, setRecommendations] = useState<RouteMapPreview>();
  const [approach, setApproach] = useState<RouteMapPreview>();
  const preview = enabled ? approach ?? recommendations : undefined;
  useEffect(() => {
    if (!enabled) { setRecommendations(undefined); setApproach(undefined); }
  }, [enabled]);
  const route = useRoutePlan(enabled ? catalog : undefined, enabled ? draft : EMPTY_ROUTE_DRAFT, enabled ? update : undefined, airportStations);
  const { action, confirmation } = useDirectTo(gps, route.plan, update);
  const directTo = directToEnabled ? action : undefined;
  const displayedRoutes = useMemo(() => preview?.routes.map(value => value.plan) ?? [route.plan], [route.plan, preview]);
  const actions = useMemo<RouteEditingActions>(() => ({
    insert: (id, feature) => update(current => insertRouteFeature(current, id, feature)),
    replace: (id, feature) => update(current => replaceRouteFeature(current, id, feature)),
    remove: id => update(current => removeRouteEntry(current, id)),
  }), [update]);
  const barProps = {
    plan: route.plan, navigationData: route.data, status: route.status, pending: route.pending, airportStations,
    update, conflict, onDirectTo: directTo, onFit: () => setFocusNonce(current => current + 1),
    onRecommendationPreview: setRecommendations, onApproachPreview: setApproach,
  } satisfies Omit<ComponentProps<typeof RouteBar>, 'catalog' | 'onOpenPlate'>;
  return { ...route, hasEntries: draft.entries.length > 0, preview, confirmation, barProps,
    featureRoute: { plan: route.plan, update, onDirectTo: directTo, navigationData: route.data, catalog, onIdentificationPreview: setApproach },
    mapInput: { route: route.plan, routePreview: preview, displayedRoutes, focusNonce, actions, onCruiseAltitudeChange } };
}
