import { pluginStorage } from './storage';
import { useId, useLayoutEffect, useState } from 'react';
import { PersistentDetails } from '../../core/ui/persistent-details';

import { routeEntryPins, type FlightProfile } from '@zlayer/domain';

import { RouteEditor, type RouteEditorProps } from './editor';
import { RouteNavLog } from './navlog';
import { RouteRecommendations } from './recommendations';
import type { DraftConflict } from './use-draft';
import type { RouteMapPreview } from './map-preview';
import { routeConditions } from './conditions';
import type { LayerStore } from '../../core/layers/store';
import type { TerrainApi } from '../terrain/public';
import type { WeatherAwcApi } from '../weather-awc/public';
import type { NotamsApi } from '../notams/public';
import { useRouteFlight, type RouteFlightState } from './use-route-flight';
import { elapsedTime } from '../../core/format/time';
import { useMagneticModel } from '../../core/geo/use-magnetic-model';
import { fetchMagneticModel } from '../../workspace/catalog/catalog';
import type { ProfileFocus } from './profile-inspection';
import type { SavedBundle } from '../../offline/bundle-repository';

type RouteBarProps = Omit<RouteEditorProps, 'navlogOpen' | 'navlogId' | 'onToggleNavlog' | 'tools'> & {
  conflict?: DraftConflict | undefined;
  bundles?: readonly SavedBundle[];
  pending: boolean;
  onRecommendationPreview?: (preview: RouteMapPreview | undefined) => void;
  onFlightProfile?: ((profile: FlightProfile | undefined) => void) | undefined;
  onProfileFocus?: ProfileFocus | undefined;
  terrain?: LayerStore<TerrainApi | undefined> | undefined;
  weather?: LayerStore<WeatherAwcApi | undefined> | undefined;
  notams?: LayerStore<NotamsApi | undefined> | undefined;
};

export function RouteBar({ pending, conflict, onRecommendationPreview, terrain, weather, notams, bundles,
  onProfileFocus, onFlightProfile, ...editor }: RouteBarProps) {
  const { plan, status, catalog, airportStations, update, onFit } = editor;
  const [navlogOpen, setNavlogOpen] = useState(false);
  const model = useMagneticModel(catalog.revision, navlogOpen, fetchMagneticModel);
  const flight = useRouteFlight(plan, weather, status !== 'ready');
  useLayoutEffect(() => { onFlightProfile?.(flight.profile); }, [flight.profile, onFlightProfile]);
  useLayoutEffect(() => () => onFlightProfile?.(undefined), [onFlightProfile]);
  const navlogId = useId();
  const toggleNavlog = () => setNavlogOpen(open => !open);
  return (
    <section className="route-bar" aria-label="Flight route planner">
      {conflict && <div role="alert" className="route-draft-conflict ui-meta">
        <span>Another window changed the route. This draft is only in this window.</span>
        <button type="button" className="ui-button ui-button--compact" onClick={conflict.loadOther}>Load other draft</button>
        <button type="button" className="ui-button ui-button--compact" onClick={conflict.keepLocal}>Keep this draft</button>
      </div>}
      <RouteEditor {...editor} navlogOpen={navlogOpen} navlogId={navlogId} onToggleNavlog={toggleNavlog}
        tools={<>
          <RouteRecommendations catalog={catalog} airportStations={airportStations} tokens={plan.tokens} pins={routeEntryPins(plan.entries)} onUseRoute={update}
            {...(onRecommendationPreview ? { onPreviewChange: onRecommendationPreview } : {})} />
          <button
            type="button"
            className="ui-button ui-button--compact route-fit"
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
            <RouteTotals flight={flight} />
            <RouteSummary plan={plan} status={status} />
          </div>
        </>}
      />
      <RouteNavLog id={navlogId} open={navlogOpen} onToggle={toggleNavlog} bundles={bundles}
        plan={plan} status={status} pending={pending} onEditDraft={update} terrain={terrain} notams={notams} flight={flight} model={navlogOpen ? model : null} onProfileFocus={onProfileFocus} />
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

function RouteTotals({ flight }: { flight: RouteFlightState }) {
  const { steps, destination, arrival, incomplete, landingIndex } = flight.trip;
  if (steps.length < 2 || !destination) return null;
  const total = destination.totalConsumption;
  const endpoint = [landingIndex >= 0 && `To ${destination.waypoint.ident}`,
    arrival === 'overhead' ? 'Overhead' : arrival && 'Check arrival'].filter(Boolean).join(' · ');
  return <div id="route-totals" className="route-totals" role="status" aria-label="Route totals" title={`${flight.windStatus}${incomplete ? ' · known legs only' : ''}`}>
    <span>{endpoint && <span className={arrival ? 'navlog-warning' : ''} style={{ display: 'block' }}>{endpoint}</span>}
      <strong>{destination.totalNm.toFixed(1)}</strong> NM{incomplete ? '*' : ''}</span>
    <span><strong>{elapsedTime(total.minutes)}</strong> <small>h:mm</small></span>
    <span><strong>{total.gallons === null ? '—' : total.gallons.toFixed(1)}</strong> G</span>
  </div>;
}
