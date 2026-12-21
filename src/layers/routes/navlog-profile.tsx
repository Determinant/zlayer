import { useEffect, useMemo, useState } from 'react';
import { DEFAULT_ROUTE_PROFILE, profileAltitudeValid, profilePointKey, profileLegKey, PROFILE_MIN_FT, PROFILE_MAX_FT,
  type FlightProfile, type RouteDraft, type RoutePlan, type RouteProfileIntent, type RouteWaypoint } from '@zlayer/domain';
import type { LayerStore } from '../../core/layers/store';
import type { TerrainApi } from '../terrain/public';
import type { NotamsApi } from '../notams/public';
import { usePluginState } from '../../core/ui/use-persistent-state';
import { SettingsIcon } from '../../core/ui/settings-icon';
import { pluginStorage } from './storage';
import { AircraftDialog } from './aircraft-dialog';
import { NavLogDeparture } from './navlog-departure';
import type { RouteFlightState } from './use-route-flight';
import { CruiseComparison } from './cruise-comparison';
import { ProfileChart } from './profile-chart';
import { ProfileAirspaceStatus, ProfileTfrStatus } from './profile-airspace-view';
import { useTerrainProfile } from './use-terrain-profile';
import { useProfileAirspace, useProfileTfrs } from './use-profile-airspace';
import type { ProfileFocus } from './profile-inspection';
import type { SavedBundle } from '../../offline/bundle-repository';
import './profile.css';

export type ProfileEdit = (edit: (draft: RouteDraft) => RouteDraft) => void;
/** One owner supplies both the graph and the NavLog's source footer. */
export function useNavLogProfile(profile: FlightProfile, active: boolean, terrain?: LayerStore<TerrainApi | undefined>,
  notams?: LayerStore<NotamsApi | undefined>, bundles?: readonly SavedBundle[]) {
  const [expanded, setExpanded] = usePluginState(pluginStorage, 'profile-open', true, (v): v is boolean => typeof v === 'boolean');
  const [halfWidth, setHalfWidth] = usePluginState(pluginStorage, 'profile-half-width', 4,
    (v): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 8);
  const [showAirspace, setShowAirspace] = usePluginState(pluginStorage, 'profile-airspace', true, (v): v is boolean => typeof v === 'boolean');
  // Keep the last plot mounted during the closing animation and while stowed.
  const visible = active && expanded;
  const [visited, setVisited] = useState(visible);
  useEffect(() => { if (visible) setVisited(true); }, [visible]);
  const mounted = expanded && (visible || visited);
  const geometry = useMemo(() => {
    if (!mounted) return { paths: [], key: '' };
    const paths = profile.legs.map((leg, index) => ({
      id: JSON.stringify([profilePointKey(leg.from), profilePointKey(leg.to), index]), startNm: leg.startNm,
      distanceNm: leg.endNm - leg.startNm, coordinates: leg.coordinates,
    })).filter(path => path.distanceNm > 0);
    return { paths, key: JSON.stringify(paths) };
  }, [mounted, profile]);
  // Wind and altitude revisions can leave the horizontal geometry unchanged.
  const pathKey = geometry.key;
  const paths = useMemo(() => geometry.paths, [pathKey]);
  const ground = useTerrainProfile(terrain, paths, pathKey, halfWidth, visible);
  const airspace = useProfileAirspace(paths, visible && showAirspace, pathKey, bundles);
  const tfrs = useProfileTfrs(paths, visible && showAirspace, notams, pathKey);
  const crossings = useMemo(() => [...airspace.crossings, ...tfrs.crossings], [airspace.crossings, tfrs.crossings]);
  return { plot: profile, expanded, setExpanded, halfWidth, setHalfWidth, pathKey, ground, showAirspace, setShowAirspace, airspace, tfrs, crossings,
    airspaceSource: expanded && showAirspace ? airspace.data : undefined };
}

export function NavLogProfile({ plan, canClearUnmatched, flight, active, view, onEdit, onPoint, onProfileFocus }: {
  plan: RoutePlan; canClearUnmatched: boolean; flight: RouteFlightState; active: boolean; view: ReturnType<typeof useNavLogProfile>;
  onProfileFocus?: ProfileFocus | undefined;
  onEdit: ProfileEdit; onPoint(point: RouteWaypoint): void;
}) {
  const intent = plan.profile ?? DEFAULT_ROUTE_PROFILE;
  const { profile, departureSelection } = flight;
  const hasPoints = profile.points.length > 0;
  const { expanded, setExpanded, halfWidth, setHalfWidth, pathKey, ground, showAirspace, setShowAirspace, airspace, tfrs, crossings } = view;
  const [aircraftOpen, setAircraftOpen] = useState(false), [altitude, setAltitude] = useState(String(intent.cruiseAltitudeFt));
  useEffect(() => setAltitude(String(intent.cruiseAltitudeFt)), [intent.cruiseAltitudeFt]);
  useEffect(() => { if (!active) setAircraftOpen(false); }, [active]);
  const change = (patch: Partial<RouteProfileIntent>) => onEdit(draft => ({ ...draft, profile: { ...(draft.profile ?? DEFAULT_ROUTE_PROFILE), ...patch } }));
  const saveAltitude = () => {
    if (altitude.trim() && profileAltitudeValid(Number(altitude))) {
      if (Number(altitude) !== intent.cruiseAltitudeFt) change({ cruiseAltitudeFt: Number(altitude) });
    }
  };
  return <div className="navlog-profile">
    <div className="profile-toolbar">
      <label className="profile-cruise" title="Initial cruise altitude"><span>Cruise</span><input className="ui-input ui-input--compact" type="number" min={PROFILE_MIN_FT} max={PROFILE_MAX_FT}
        step="any" required aria-label="Default cruise altitude ft MSL" value={altitude} onChange={event => setAltitude(event.target.value)} onBlur={saveAltitude}
        onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); } }} /><small>ft</small></label>
      <NavLogDeparture selection={departureSelection} active={active} />
      <button type="button" className="ui-button ui-button--quiet ui-button--compact profile-aircraft" aria-label="Aircraft Performance"
        title={intent.aircraft?.name ?? 'Set aircraft performance'} onClick={() => setAircraftOpen(true)}>
        <SettingsIcon size={17} />
        <span>{intent.aircraft?.name ?? 'Aircraft'}</span>
      </button>
    </div>
    {(!altitude.trim() || !profileAltitudeValid(Number(altitude))) && <p className="ui-note navlog-warning" role="alert">
      Enter a cruise target from −1,500 to 18,000 ft MSL. Still using {intent.cruiseAltitudeFt.toLocaleString('en-US')} ft.
    </p>}
    {!!plan.terminalPaths?.length && <div className="profile-procedures ui-meta" title="Only comparable published fix altitudes are checked for conflicts. Check the procedure chart.">
      Published restrictions are for reference. Procedure VNAV is not modeled.
    </div>}
    {hasPoints && <details className="ui-disclosure ui-disclosure--compact profile-disclosure" open={expanded}
      onToggle={event => { if (expanded !== event.currentTarget.open) setExpanded(event.currentTarget.open); }}>
      <summary>Profile</summary>
      {pathKey && <>
        {view.plot.points.length > 1 && <ProfileChart key={pathKey} profile={view.plot} terrain={ground.data}
          airspace={showAirspace ? crossings : []} cruiseFt={intent.cruiseAltitudeFt} onPoint={onPoint} onInspect={onProfileFocus} active={active} />}
        <div className="profile-options">
          <label className="profile-corridor"><span>Terrain</span><input type="range" min="1" max="8" step="1" value={halfWidth}
            aria-label="Terrain corridor nautical miles each side" aria-valuetext={`${halfWidth} nautical miles each side`}
            onChange={event => setHalfWidth(Number(event.target.value))} /><strong>±{halfWidth} NM</strong></label>
          <label className="profile-airspace-toggle"><input type="checkbox" checked={showAirspace} onChange={event => setShowAirspace(event.target.checked)} />Airspace B/C/D + SUA + TFR</label>
        </div>
        {showAirspace && <ProfileAirspaceStatus loading={airspace.loading} error={airspace.error} data={airspace.data} onRetry={airspace.retry} />}
        {showAirspace && <ProfileTfrStatus {...tfrs} />}
        <ProfileTerrainStatus ground={ground} />
        <div className="profile-caption ui-meta">
          <span>{!intent.aircraft ? 'Set aircraft performance to calculate climb and descent.' : 'Planned path · ISA performance estimate · Gray dashes show cruise targets'}</span>
          {view.plot.legs.some(leg => leg.reachablePath) && <span className="navlog-warning">Amber dashes show reachable limits only</span>}
          {view.plot.legs.some(leg => leg.estimated) && <span title="Unresolved routing uses direct estimates between known fixes, preserving any displayed maneuver. Profile distance includes these estimates and one circuit of each displayed hold; timed hold legs use the map’s 3 NM/min display scale.">
            Cyan dashes: estimated routing{view.plot.legs.some(leg => leg.hold) ? ' · holds: 1 circuit' : ''}
          </span>}
        </div>
        {active && intent.aircraft && profile.legs.length > 0 && <CruiseComparison plan={plan} flight={flight}
          onUse={cruiseAltitudeFt => change({ cruiseAltitudeFt })} />}
      </>}
    </details>}
      {hasPoints && (profile.issues.length > 0 || profile.orphaned > 0) && <div className="profile-issues ui-panel-content" role="region" aria-label="Altitude planning issues">
        <h4 className="ui-section-title navlog-warning">Altitude planning</h4>
        {profile.issues.length > 0 && <ul className="ui-note" role="status">{profile.issues.map(issue => <li key={issue}>{issue}</li>)}</ul>}
        {profile.orphaned > 0 && <div className="profile-status-row"><p className="ui-note" role="status">
          {canClearUnmatched
            ? `${profile.orphaned} altitude ${profile.orphaned === 1 ? 'setting no longer matches' : 'settings no longer match'} this route.`
            : 'Some altitude settings cannot be checked until the route is fully resolved.'}</p>
          {canClearUnmatched && <button type="button" className="ui-button ui-button--quiet ui-button--compact" onClick={() => {
            const points = new Set(profile.points.map(p => profilePointKey(p.point)));
            const legs = new Set(profile.legs.map(l => profileLegKey(profilePointKey(l.from), profilePointKey(l.to))));
            onEdit(draft => draft.entries !== plan.entries || draft.profile !== intent ? draft : { ...draft, profile: { ...intent,
              crossings: intent.crossings.filter(c => points.has(c.point)),
              legs: intent.legs.filter(l => legs.has(profileLegKey(l.from, l.to))),
            } });
          }}>Clear unmatched</button>}</div>}
      </div>}
    {aircraftOpen && <AircraftDialog aircraft={intent.aircraft} onClose={() => setAircraftOpen(false)}
      onUse={aircraft => change({ aircraft })} />}
  </div>;
}

function ProfileTerrainStatus({ ground }: { ground: ReturnType<typeof useTerrainProfile> }) {
  const partial = ground.data?.bins.some(bin => !bin.complete);
  const label = ground.loading ? ground.data ? 'Refreshing terrain…' : 'Loading terrain…'
    : !ground.available ? 'Terrain unavailable' : ground.error ? ground.data ? 'Terrain refresh failed' : 'Terrain unavailable'
      : partial ? 'Terrain coverage incomplete' : ground.data ? 'Sampled terrain maxima' : '';
  if (!label) return null;
  return <div className="profile-terrain-status ui-panel-content" role="group" aria-label="Terrain status">
    <div className="profile-status-row">
      <span className={`ui-note${!ground.loading && (!ground.available || ground.error || partial) ? ' navlog-warning' : ''}`} role="status">{label}</span>
      {ground.available && (ground.error || partial) && <button type="button" className="ui-button ui-button--quiet ui-button--compact" disabled={ground.loading} onClick={ground.retry}>Retry terrain</button>}
    </div>
    {ground.error && <details className="ui-disclosure ui-disclosure--compact"><summary>Terrain failure details</summary><p className="ui-meta">{ground.error}</p></details>}
    {!ground.available && <p className="ui-meta">Enable Terrain to show elevation along the route.</p>}
  </div>;
}
