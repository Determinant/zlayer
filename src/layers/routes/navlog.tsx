import { Fragment, memo, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { DEFAULT_ROUTE_PROFILE, profilePointKey, routePointLabel, type ProfileConsumption, type RoutePlan, type RouteWaypoint } from '@zlayer/domain';
import { formatWaypointLabel } from '../../core/format/coordinates';
import { useMagneticModel } from '../../core/geo/use-magnetic-model';
import { useBackDismiss } from '../../core/ui/pwa-back';
import { fetchMagneticModel } from '../../workspace/catalog/catalog';
import { navLogRows } from './navlog-rows';
import { NavLogWind, NavLogWindDetails } from './navlog-wind';
import { routeWaypointClass } from './waypoint-style';
import type { RouteLoadStatus } from './use-plan';
import { NavLogProfile, useNavLogProfile, type ProfileEdit } from './navlog-profile';
import { ProfileAirspaceSource } from './profile-airspace-view';
import { AltitudeDialog } from './altitude-dialog';
import type { LayerStore } from '../../core/layers/store';
import type { TerrainApi } from '../terrain/public';
import type { NotamsApi } from '../notams/public';
import type { RouteFlightState } from './use-route-flight';
import type { ProfileFocus } from './profile-inspection';
import './navlog.css';

export const RouteNavLog = memo(function RouteNavLog({ id, open, onToggle, plan, status, revision, onEditDraft, terrain, notams, flight, onProfileFocus }: {
  id: string; open: boolean; onToggle: () => void; plan: RoutePlan; status: RouteLoadStatus; revision: string;
  flight: RouteFlightState;
  onProfileFocus?: ProfileFocus | undefined;
  onEditDraft: ProfileEdit; terrain?: LayerStore<TerrainApi | undefined> | undefined;
  notams?: LayerStore<NotamsApi | undefined> | undefined;
}) {
  const root = useRef<HTMLDivElement>(null), returnFocus = useRef<HTMLElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const model = useMagneticModel(revision, open, fetchMagneticModel);
  const { profile } = flight;
  const { rows, incomplete, metricsStyle } = useMemo(() => {
    const log = navLogRows(plan, model, flight.departureTime ?? Date.now(), profile, flight.legs);
    const rows = log.rows.map(row => ({ ...row, legValues: metricValues(row.distanceNm, row.legConsumption),
      totalValues: metricValues(row.totalNm, row.totalConsumption) }));
    const leg = metricLayout(rows.map(row => row.legValues), 124), total = metricLayout(rows.map(row => row.totalValues), 136);
    return { rows, incomplete: log.incomplete, metricsStyle: {
      '--navlog-leg-tracks': leg.tracks, '--navlog-total-tracks': total.tracks,
      '--navlog-leg-width': leg.width, '--navlog-total-width': total.width,
    } as CSSProperties };
  }, [plan, model, flight.departureTime, profile, flight.legs]);
  const profileView = useNavLogProfile(profile, open && rows.length > 0, terrain, notams);
  const intent = plan.profile ?? DEFAULT_ROUTE_PROFILE;
  const [selected, setSelected] = useState<RouteWaypoint>();
  useEffect(() => setSelected(undefined), [plan, open]);
  const selectedLeg = profile.legs.find(leg => leg.to === selected && !leg.hold);
  const pointKey = selected ? profilePointKey(selected) : '';
  const crossing = intent.crossings.find(c => c.point === pointKey);
  const override = selectedLeg ? intent.legs.find(l => l.from === profilePointKey(selectedLeg.from) && l.to === pointKey) : undefined;
  const partial = incomplete || status === 'partial' || status === 'error' || status === 'loading';
  const close = () => { onToggle(); returnFocus.current?.focus({ preventScroll: true }); };
  useBackDismiss(open, root, close, 0);
  useEffect(() => {
    if (!open) return;
    // Keep the opener when StrictMode replays this focus effect.
    const active = document.activeElement;
    if (active instanceof HTMLElement && !scroll.current?.contains(active)) returnFocus.current = active;
    scroll.current?.focus({ preventScroll: true });
  }, [open]);
  return <div ref={root} className={`route-navlog${open ? ' is-open' : ''}`}
    onKeyDown={event => {
      if (event.key !== 'Escape' || !open) return;
      event.preventDefault(); event.stopPropagation(); close();
    }}>
    <div className="route-navlog-reveal">
      <section id={id} className="route-navlog-panel" aria-label="NavLog" inert={!open} aria-hidden={!open}>
        <div className="route-navlog-heading">
          <h3 className="ui-panel-title">NavLog</h3>
          <span className={`ui-note${flight.windError ? ' navlog-warning' : ''}`} role="status" title={`${flight.windStatus}${flight.departureTime === undefined ? '' : ` · Departure ${new Date(flight.departureTime).toISOString().slice(0, 16).replace('T', ' ')}Z`}${flight.forecast ? ` · HRRR run ${new Date(flight.forecast.runTime).toISOString().slice(0, 16).replace('T', ' ')}Z` : ''}`}>{status === 'loading' ? 'Resolving route…' : rows.length ? flight.windStatus : ''}</span>
          {flight.retryWinds && <button type="button" className="ui-button ui-button--quiet ui-button--slim" onClick={flight.retryWinds}>Retry winds</button>}
        </div>
        <div ref={scroll} className="route-navlog-scroll panel-scroll" tabIndex={0} aria-label="NavLog rows">
          {rows.length > 0 && <NavLogProfile plan={plan} profile={profile} active={open} view={profileView} onEdit={onEditDraft} onPoint={setSelected} onProfileFocus={onProfileFocus} departure={flight.departureSelection} />}
          {rows.length > 0 ? <table aria-label="Route navigation log" style={metricsStyle}>
            <colgroup><col /><col className="navlog-altitude-column" /><col className="navlog-course-column" /><col className="navlog-speed-column" /><col className="navlog-leg-column" /><col className="navlog-total-column" /></colgroup>
            <thead><tr>
              <th scope="col">Waypoint</th>
              <th scope="col" title="Planned crossing altitude in feet MSL. Click a value to edit this fix and its incoming leg.">Alt <small>MSL</small></th>
              <th scope="col" title="Wind-corrected magnetic heading / original true course. Heading is explicitly true when the magnetic reference is unavailable. Curved paths vary.">MH/TC</th>
              <th scope="col" className="navlog-speed-cell" title="Average groundspeed and headwind/tailwind component, in knots.">GS/Wind</th>
              <th scope="col" title="Incoming leg: time (hours:minutes), nautical miles, US gallons.">Leg (Time/NM/G)</th>
              <th scope="col" title="Cumulative time (hours:minutes), nautical miles, US gallons. Unknown time or fuel remains a dash after a gap.">{partial ? 'Known' : 'Total'} (Time/NM/G)</th>
            </tr></thead>
            <tbody>{rows.map((row, index) => <Fragment key={`${row.waypoint.source.entryId}:${index}`}>
              {row.section && <tr className="route-navlog-section"><td colSpan={6}>{row.section}</td></tr>}
              {row.gap && <tr className="route-navlog-gap"><td colSpan={6}><span aria-hidden="true">⋯</span> {row.gap}</td></tr>}
              <tr className={`route-navlog-row${row.waypoint.approachPhase === 'missed' ? ' is-missed' : ''}`}>
                <th scope="row" title={[row.waypoint.ident, row.waypoint.procedureConstraint].filter(Boolean).join(' · ')}>
                  <span className={`route-navlog-waypoint ${routeWaypointClass(row.waypoint)}`}><strong>{formatWaypointLabel(routePointLabel(row.waypoint))}</strong>
                    {row.waypoint.procedureConstraint && <small className="navlog-procedure-constraint" title={row.waypoint.procedureConstraint}>{row.waypoint.procedureConstraint}</small>}
                    {(row.waypoint.approachHold || row.waypoint.approachRole) && <small>
                      {row.waypoint.approachHold ? `HOLD ${row.waypoint.approachHold.turn === 'unknown' ? '?' : row.waypoint.approachHold.turn}` : row.waypoint.approachRole}
                    </small>}
                  </span>
                </th>
                <td className="navlog-altitude-cell">{(() => {
                  const constraint = intent.crossings.find(c => c.point === profilePointKey(row.waypoint));
                  const calculated = profile.points.find(p => p.point === row.waypoint)?.altitudeFt;
                  const leg = profile.legs.find(l => l.to === row.waypoint && !l.hold);
                  const hasTarget = leg && intent.legs.some(l => l.from === profilePointKey(leg.from) && l.to === profilePointKey(leg.to));
                  return <button type="button" className={`ui-button ui-button--quiet ui-button--slim navlog-altitude-button${constraint ? ' is-authored' : ''}`}
                    aria-label={`Edit altitude at ${row.waypoint.ident}`} title={`${constraint ? 'Crossing constraint' : 'Estimated crossing altitude'}${leg ? ` · ${leg.from.ident} → ${leg.to.ident} cruise ${leg.targetFt.toLocaleString('en-US')} ft${leg.minimumAltitudeFt === undefined ? '' : ` · leg minimum ${leg.minimumAltitudeFt.toLocaleString('en-US')} ft`}${leg.issue ? ` · ${leg.issue}` : ''}` : ''}`}
                    onClick={() => setSelected(row.waypoint)}>
                    {constraint ? `${constraint.relation === 'above' ? '≥' : constraint.relation === 'below' ? '≤' : ''}${constraint.altitudeFt.toLocaleString('en-US')}`
                      : calculated === undefined ? '—' : (Math.round(calculated / 10) * 10).toLocaleString('en-US')}
                    {hasTarget && <span className="navlog-leg-override" aria-label="Leg override">·</span>}
                  </button>;
                })()}</td>
                <td className="navlog-course-cell" title={`True course ${row.course} · leg-average wind-corrected heading${row.performance?.blocked ? ' · wind exceeds aircraft capability' : ''}`}>
                  <span>{row.heading}</span><span className="navlog-course-separator"> / </span>
                  <span>{row.course}</span>
                </td>
                <td className="navlog-speed-cell"><div className="navlog-speed-values">
                  <span>{row.groundspeedKt === null ? '—' : Math.round(row.groundspeedKt)}</span>
                  <NavLogWind performance={row.performance} />
                </div></td>
                <td className="navlog-metrics navlog-leg"><NavLogMetrics values={row.legValues} /></td>
                <td className="navlog-metrics navlog-total"><NavLogMetrics values={row.totalValues} /></td>
              </tr>
            </Fragment>)}</tbody>
          </table> : <p className="route-navlog-empty ui-note" role="status">{!plan.entries.length ? 'Add waypoints to build a NavLog.'
            : status === 'loading' ? 'Resolving route waypoints…' : 'No resolved waypoints.'}</p>}
          <div className="route-navlog-notes ui-panel-content">
            {rows.length > 0 && <p className="ui-meta">Time h:mm · Fuel US gal · GS/Wind kt · ↑ tailwind / ↓ headwind</p>}
            {(status === 'error' || status === 'partial') && <p className="ui-note navlog-warning" role="status">Some route data is unavailable. Only known legs are counted.</p>}
            {plan.unresolved.length > 0 && status !== 'loading' && <details className="ui-disclosure ui-disclosure--slim navlog-route-issues">
              <summary>Route issues: {plan.unresolved.join(' · ')}</summary>
              <ul className="ui-note">{plan.issues.map((issue, index) => <li key={index}>{issue.message}</li>)}</ul>
            </details>}
            {(!!plan.approachDepictions?.length || plan.procedures.length > 0) && <p className="ui-meta">
              Table distances count resolved connections. The profile also estimates schematic paths and one circuit per displayed hold.
            </p>}
            {rows.length > 0 && (profileView.airspaceSource || profileView.tfrs.state) &&
              <ProfileAirspaceSource data={profileView.airspaceSource} tfrs={profileView.tfrs.state} />}
            {rows.length > 0 && intent.aircraft && <NavLogWindDetails flight={flight} />}
          </div>
        </div>
      </section>
      {selected && open && <AltitudeDialog point={selected} leg={selectedLeg} crossing={crossing} legOverride={override}
        aircraft={intent.aircraft} defaultCruiseAltitudeFt={intent.cruiseAltitudeFt}
        onClose={() => setSelected(undefined)} onSave={(nextCrossing, nextLeg) => onEditDraft(draft => {
          if (draft.entries !== plan.entries) return draft;
          const previous = draft.profile ?? DEFAULT_ROUTE_PROFILE;
          return { ...draft, profile: { ...previous,
            crossings: [...previous.crossings.filter(c => c.point !== pointKey), ...(nextCrossing ? [{ point: pointKey, ...nextCrossing }] : [])],
            legs: selectedLeg ? [...previous.legs.filter(l => l.from !== profilePointKey(selectedLeg.from) || l.to !== pointKey),
              ...(nextLeg === undefined ? [] : [{ from: profilePointKey(selectedLeg.from), to: pointKey, ...nextLeg }])] : previous.legs,
          } };
        })} />}
      <button type="button" className="route-navlog-bezel" aria-label={open ? 'Hide NavLog' : 'Show NavLog'} title={open ? 'Hide NavLog' : 'Show NavLog'}
        aria-expanded={open} aria-controls={id} onClick={open ? close : onToggle}>
        <svg viewBox="0 0 24 16" aria-hidden="true"><path d={open ? 'M7 3h10m-10 9 5-5 5 5' : 'M7 3h10m-10 4 5 5 5-5'} /></svg>
      </button>
    </div>
  </div>;
// Retain the closing animation and scroll position, but freeze hidden rows.
// Opening always renders the latest plan, callbacks and source revision.
}, (previous, next) => !previous.open && !next.open);

type MetricValues = readonly [string, string, string];
function metricValues(distanceNm: number | null, consumption: ProfileConsumption): MetricValues {
  const minutes = consumption.minutes === null ? null : Math.round(consumption.minutes);
  return [minutes === null ? '—' : `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`,
    distanceNm === null ? '—' : distanceNm.toFixed(1), consumption.gallons === null ? '—' : consumption.gallons.toFixed(1)];
}

/** Tabular digits let every row share compact tracks without measuring the DOM. */
function metricLayout(values: readonly MetricValues[], minimumWidth: number) {
  const widths = [2, 2, 2]; // Leave room for an em dash when a field is unavailable.
  for (const row of values) row.forEach((value, index) => { widths[index] = Math.max(widths[index]!, value.length); });
  return { tracks: widths.map(width => `${width}ch`).join(' max-content '),
    width: `max(${minimumWidth}px, calc(${widths.reduce((sum, width) => sum + width, 0)}ch + 8px + 2 * var(--navlog-inset)))` };
}

function NavLogMetrics({ values }: { values: MetricValues }) {
  return <div className="navlog-metric-values">
    <span className="navlog-time" title="Time · hours:minutes">{values[0]}</span>
    <span className="navlog-metric-separator" aria-hidden="true">/</span>
    <span className="navlog-nm" title="Distance · nautical miles">{values[1]}</span>
    <span className="navlog-metric-separator" aria-hidden="true">/</span>
    <span className="navlog-gallons" title="Fuel used · US gallons">{values[2]}</span>
  </div>;
}
