import { pluginStorage } from './storage';
import { useId, useLayoutEffect, useMemo, useState } from 'react';
import { PersistentDetails } from '../../core/ui/persistent-details';

import { routeEntryPins, type FlightProfile, type RouteApproach, type RouteTerminal, type RouteEntry, type RoutePlan } from '@zlayer/domain';
import type { CatalogResponse, GeoPointFeature, NavigationData } from '@zlayer/contracts';

import { RouteEditor } from './editor';
import { RouteNavLog } from './navlog';
import type { RouteLoadStatus } from './use-plan';
import type { RouteAirportStations } from './use-references';
import { RouteRecommendations } from './recommendations';
import type { RouteDraft } from './draft';
import type { RouteMapPreview } from './map-preview';
import { routeConditions } from './conditions';
import type { DirectToAction } from './direct-to';
import type { ProcedureSelection } from '../plates/data';
import type { LayerStore } from '../../core/layers/store';
import type { TerrainApi } from '../terrain/public';
import type { WeatherAwcApi } from '../weather-awc/public';
import type { NotamsApi } from '../notams/public';
import { useRouteFlight, type RouteFlightState } from './use-route-flight';
import { navLogRows } from './navlog-rows';
import type { ProfileFocus } from './profile-inspection';

type RouteBarProps = {
  onFlightProfile?: ((profile: FlightProfile | undefined) => void) | undefined;
  onProfileFocus?: ProfileFocus | undefined;
  terrain?: LayerStore<TerrainApi | undefined> | undefined;
  weather?: LayerStore<WeatherAwcApi | undefined> | undefined;
  notams?: LayerStore<NotamsApi | undefined> | undefined;
  plan: RoutePlan;
  status: RouteLoadStatus;
  catalog: CatalogResponse;
  navigationData?: NavigationData | undefined;
  airportStations?: RouteAirportStations | undefined;
  onUseRoute: (draft: RouteDraft) => void;
  onEditDraft: (edit: (draft: RouteDraft) => RouteDraft) => void;
  onRecommendationPreview?: (preview: RouteMapPreview | undefined) => void;
  onApproachPreview?: ((preview: RouteMapPreview | undefined) => void) | undefined;
  onAppendInput: (input: string) => void;
  onInsertInput: (beforeEntryId: string, input: string) => void;
  onReplaceInput: (entryId: string, input: string) => void;
  onRemoveEntry: (entryId: string) => void;
  onMoveEntry: (fromEntryId: string, toEntryId: string) => void;
  onClear: () => void;
  onFit: () => void;
  onIdentify?: ((feature: GeoPointFeature, pointId?: string) => void) | undefined;
  onDirectTo?: DirectToAction | undefined;
  onApproachChange?: ((entry: RouteEntry, approach: RouteApproach | undefined) => void) | undefined;
  onArrivalChange?: ((entry: RouteEntry, arrival: RouteTerminal | undefined) => void) | undefined;
  onDepartureChange?: ((entry: RouteEntry, departure: RouteTerminal | undefined) => void) | undefined;
  onOpenPlate?: ((selection: ProcedureSelection) => void) | undefined;
};

export function RouteBar({
  plan,
  status,
  catalog,
  navigationData,
  airportStations,
  onUseRoute,
  onEditDraft,
  onRecommendationPreview,
  onApproachPreview,
  onAppendInput,
  onInsertInput,
  onReplaceInput,
  onRemoveEntry,
  onMoveEntry,
  onClear,
  onFit,
  onIdentify,
  onDirectTo,
  onApproachChange,
  onDepartureChange,
  onArrivalChange,
  onOpenPlate,
  terrain,
  weather,
  notams,
  onProfileFocus,
  onFlightProfile,
}: RouteBarProps) {
  const flight = useRouteFlight(plan, weather);
  useLayoutEffect(() => { onFlightProfile?.(flight.profile); }, [flight.profile, onFlightProfile]);
  useLayoutEffect(() => () => onFlightProfile?.(undefined), [onFlightProfile]);
  const [navlogOpen, setNavlogOpen] = useState(false);
  const navlogId = useId();
  const toggleNavlog = () => setNavlogOpen(open => !open);
  return (
    <section className="route-bar" aria-label="Flight route planner">
      <RouteEditor
        plan={plan}
        catalog={catalog}
        navigationData={navigationData}
        airportStations={airportStations}
        status={status}
        navlogOpen={navlogOpen === true}
        navlogId={navlogId}
        onToggleNavlog={toggleNavlog}
        onUseRoute={onUseRoute}
        onEditDraft={onEditDraft}
        onAppendInput={onAppendInput}
        onInsertInput={onInsertInput}
        onReplaceInput={onReplaceInput}
        onRemoveEntry={onRemoveEntry}
        onMoveEntry={onMoveEntry}
        onClear={onClear}
        onFit={onFit}
        onIdentify={onIdentify}
        onDirectTo={onDirectTo}
        approachResource={catalog.procedures}
        approachRouteResource={catalog.terminalProcedures}
        revision={catalog.revision}
        onApproachChange={onApproachChange}
        onDepartureChange={onDepartureChange}
        onArrivalChange={onArrivalChange}
        onApproachPreview={onApproachPreview}
        onOpenPlate={onOpenPlate}
        tools={<>
          <RouteRecommendations catalog={catalog} airportStations={airportStations} tokens={plan.tokens} pins={routeEntryPins(plan.entries)} onUseRoute={onUseRoute}
            {...(onRecommendationPreview ? { onPreviewChange: onRecommendationPreview } : {})} />
          <button
            type="button"
            className="route-fit"
            onClick={onFit}
            disabled={plan.waypoints.length === 0}
            aria-label="Fit route on map"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M8 3H3v5M16 3h5v5M21 16v5h-5M3 16v5h5" />
            </svg>
            <span>Fit</span>
          </button>
          <div className="route-overview">
            <RouteTotals plan={plan} flight={flight} />
            <RouteSummary plan={plan} status={status} />
          </div>
        </>}
      />
      <RouteNavLog id={navlogId} open={navlogOpen} onToggle={toggleNavlog}
        plan={plan} status={status} revision={catalog.revision} onEditDraft={onEditDraft} terrain={terrain} notams={notams} flight={flight} onProfileFocus={onProfileFocus} />
    </section>
  );
}

function RouteSummary({ plan, status }: Pick<RouteBarProps, 'plan' | 'status'>) {
  if (status === 'loading') return <span id="route-summary" className="route-summary is-muted">Loading FAA index…</span>;
  const messages = plan.issues.map(issue => issue.message);
  if (plan.procedures.length) messages.push('SID/STAR planning preview: paths and restrictions depend on the available procedure data. Consult the plates.');
  if (status === 'error') messages.unshift('Route data unavailable. Connect to download the FAA index.');
  if (status === 'partial') messages.unshift('Some route data is unavailable; the route may be incomplete.');
  const tecDetails = plan.tecRoutes.flatMap(({ route }) => [
    `${route.designator}: ${route.route}`,
    ...routeConditions(route).map(([label, value]) => `${label}: ${value}`),
    'Published TEC definition; eligibility and ATC clearance are not verified.',
  ]);
  const approachDetails = plan.approachDepictions?.length
    ? ['Holds, procedure turns, intercepts and altitude-dependent paths are schematic. They contribute terrain coverage but are excluded from route distance. Entry types use the planned arrival course; “ENTRY ?” needs an incoming leg. Follow the plate for timing, altitudes and turns.'] : [];
  const connectionDetails = plan.planningConnections?.length
    ? ['Dotted lines connect known waypoints across gaps for map and terrain planning. Route distance uses resolved legs.'] : [];
  if (messages.length > 0 || tecDetails.length > 0 || approachDetails.length > 0 || connectionDetails.length > 0) {
    const warning = messages.length > 0;
    return (
      <PersistentDetails storage={pluginStorage} storageKey="route-summary-open" className={`route-summary${warning ? ' is-error' : ''}${approachDetails.length ? ' has-approach-details' : ''}`}>
        <summary aria-label={warning ? `Route issues (${messages.length}): ${messages[0]}` : approachDetails.length ? 'Approach map details' : tecDetails.length ? 'TEC route details and published conditions' : 'Route map details'}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            {warning ? <path d="M12 3 2 21h20Z M12 9v5 M12 17v1" />
              : <><circle cx="12" cy="12" r="9" /><path d="M12 11v6 M12 7v1" /></>}
          </svg>
          <span>{warning ? messages[0] : `${approachDetails.length ? 'Approach' : tecDetails.length ? 'TEC' : 'Route'} details`}</span>
        </summary>
        <ul id="route-summary" className="route-issues" aria-live="polite">
          {[...messages, ...tecDetails, ...approachDetails, ...connectionDetails].map((message, index) => <li key={index}>{message}</li>)}
        </ul>
      </PersistentDetails>
    );
  }
  return null;
}

function RouteTotals({ plan, flight }: { plan: RoutePlan; flight: RouteFlightState }) {
  const { rows, incomplete } = useMemo(() => navLogRows(plan, null, flight.departureTime, flight.profile, flight.legs), [plan, flight.departureTime, flight.profile, flight.legs]);
  if (rows.length < 2) return null;
  const total = rows.at(-1)!.totalConsumption;
  const minutes = total.minutes === null ? null : Math.round(total.minutes);
  const time = minutes === null ? '—' : `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
  return <div id="route-totals" className="route-totals" role="status" aria-label="Route totals" title={`${flight.windStatus}${incomplete ? ' · known legs only' : ''}`}>
    <span><strong>{plan.distanceNm.toFixed(1)}</strong> NM{incomplete ? '*' : ''}</span>
    <span><strong>{time}</strong> <small>h:mm</small></span>
    <span><strong>{total.gallons === null ? '—' : total.gallons.toFixed(1)}</strong> G</span>
  </div>;
}
