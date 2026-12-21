import { Fragment, memo, useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { DEFAULT_ROUTE_PROFILE, isRouteProfileIntent, routePointLabel, tripProfile, type ProfileConsumption, type RoutePlan, type RouteWaypoint } from '@zlayer/domain';
import { formatWaypointLabel } from '../../core/format/coordinates';
import { useBackDismiss } from '../../core/ui/pwa-back';
import { elapsedTime } from '../../core/format/time';
import { formatPlanMinute } from './navlog-departure';
import { NavLogWind, NavLogWindDetails } from './navlog-wind';
import { routeWaypointClass } from './waypoint-style';
import type { RouteLoadStatus } from './use-plan';
import { NavLogProfile, useNavLogProfile, type ProfileEdit } from './navlog-profile';
import { ProfileAirspaceSource } from './profile-airspace-view';
import { AltitudeDialog } from './altitude-dialog';
import { altitudeEditKey, altitudeRows, crossingLabel, editAltitudes, type AltitudeRow } from './altitude-edit';
import type { LayerStore } from '../../core/layers/store';
import type { TerrainApi } from '../terrain/public';
import type { NotamsApi } from '../notams/public';
import type { MagneticModel } from '../../core/geo/magnetic-model';
import { navLogRows } from './navlog-rows';
import type { RouteFlightState } from './use-route-flight';
import type { ProfileFocus } from './profile-inspection';
import type { SavedBundle } from '../../offline/bundle-repository';
import './navlog.css';

function AltitudeButton({ point, row, onSelect }: { point: RouteWaypoint; row: AltitudeRow; onSelect(point: RouteWaypoint): void }) {
  const { crossing, leg, override, planned, position } = row;
  const required = crossing && crossingLabel(crossing);
  const feet = (ft: number) => Math.round(ft).toLocaleString('en-US');
  const both = crossing && crossing.relation !== 'at' && crossing.relation !== 'level' && planned !== undefined &&
    (crossing.relation === 'between' || Math.abs(planned - crossing.altitudeFt) > 1e-6);
  const description = [required && `Required ${required} ft`,
    position.reachableFt !== undefined ? `Reachable ${feet(position.reachableFt)} ft` :
      planned !== undefined ? `Planned ${feet(planned)} ft` : 'Crossing unresolved',
    crossing?.relation === 'level' && !position.ground && 'Maintain after crossing',
    override?.altitudeFt !== undefined && `Saved leg cruise ${feet(override.altitudeFt)} ft`,
    leg?.minimumAltitudeFt !== undefined && `leg minimum ${leg.minimumAltitudeFt.toLocaleString('en-US')} ft`,
    leg?.maximumAltitudeFt !== undefined && `leg maximum ${leg.maximumAltitudeFt.toLocaleString('en-US')} ft`, leg?.issue].filter(Boolean).join(' · ');
  const altitude = position.altitudeFt;
  const label = required && !both ? required : altitude === undefined ? '—' : feet(altitude);
  return <button type="button" className={`ui-button ui-button--quiet ui-button--compact navlog-altitude-button${crossing ? ' is-authored' : ''}`}
    aria-label={`Edit altitude at ${point.ident}`} title={description} aria-description={description} onClick={() => onSelect(point)}>
    <span>{label}{override && <span className="navlog-leg-override" aria-label="Leg override">·</span>}</span>
    {both && <small>{required}</small>}
  </button>;
}

type NavLogProps = {
  bundles?: readonly SavedBundle[] | undefined;
  id: string; open: boolean; onToggle: () => void; plan: RoutePlan; status: RouteLoadStatus; pending: boolean;
  flight: RouteFlightState;
  model: MagneticModel | null;
  onProfileFocus?: ProfileFocus | undefined;
  onEditDraft: ProfileEdit; terrain?: LayerStore<TerrainApi | undefined> | undefined;
  notams?: LayerStore<NotamsApi | undefined> | undefined;
};

export const RouteNavLog = memo(function RouteNavLog(props: NavLogProps) {
  const { id, open, onToggle } = props;
  const [visited, setVisited] = useState(open);
  const root = useRef<HTMLDivElement>(null), returnFocus = useRef<HTMLElement>(null);
  const panel = useRef<HTMLElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const close = () => { onToggle(); returnFocus.current?.focus({ preventScroll: true }); };
  useBackDismiss(open, root, close, 0);
  useEffect(() => {
    if (!open) return;
    setVisited(true);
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
      <section ref={panel} id={id} className="route-navlog-panel" aria-label="NavLog" inert={!open} aria-hidden={!open}>
        {(open || visited) && <NavLogContent {...props} scroll={scroll} />}
      </section>
      <NavLogBezel id={id} panel={panel} open={open} onToggle={open ? close : onToggle} />
    </div>
  </div>;
// Retain the closing animation and scroll position, but freeze hidden rows.
// Opening always renders the latest plan, callbacks and source revision.
}, (previous, next) => !previous.open && !next.open);

function NavLogContent({ open, plan, status, pending, onEditDraft, terrain, notams, bundles, flight, model, onProfileFocus, scroll }:
  NavLogProps & { scroll: RefObject<HTMLDivElement | null> }) {
  const { profile, trip, departureTime } = flight;
  const log = useMemo(() => navLogRows(trip, model, departureTime), [trip, model, departureTime]);
  const { rows, incomplete, landing, metricsStyle } = useMemo(() => {
    const rows = log.rows.map(row => ({ ...row, legValues: metricValues(row.distanceNm, row.legConsumption),
      totalValues: metricValues(row.totalNm, row.totalConsumption) }));
    const leg = metricLayout(rows.map(row => row.legValues), 124), total = metricLayout(rows.map(row => row.totalValues), 136);
    return { rows, incomplete: log.incomplete, landing: rows[log.landingIndex]?.waypoint, metricsStyle: {
      '--navlog-leg-tracks': leg.tracks, '--navlog-total-tracks': total.tracks,
      '--navlog-leg-width': leg.width, '--navlog-total-width': total.width,
    } as CSSProperties };
  }, [log]);
  const plot = useMemo(() => tripProfile(profile, trip.landingIndex), [profile, trip.landingIndex]);
  const profileView = useNavLogProfile(plot, open && rows.length > 0, terrain, notams, bundles);
  const intent = plan.profile ?? DEFAULT_ROUTE_PROFILE;
  const altitudes = useMemo(() => altitudeRows(profile, intent), [profile, intent]);
  const [selected, setSelected] = useState<{ row: AltitudeRow; key: string }>();
  useEffect(() => { if (!open) setSelected(undefined); }, [open]);
  const selectPoint = (point: RouteWaypoint) => {
    const row = altitudes.get(point)!;
    setSelected({ row, key: altitudeEditKey(row, intent) });
  };
  const edit = selected && [...altitudes.values()].find(row => row.key === selected.row.key && altitudeEditKey(row, intent) === selected.key);
  const windTitle = [flight.windStatus,
    flight.departureTime !== undefined && `Departure ${formatPlanMinute(flight.departureTime)}Z`,
    flight.forecast && `HRRR run ${formatPlanMinute(flight.forecast.runTime)}Z`].filter(Boolean).join(' · ');
  return <>
    <div className="route-navlog-heading">
      <h3 className="ui-panel-title">NavLog</h3>
      <span className={`ui-note${flight.windError ? ' navlog-warning' : ''}`} role="status" title={windTitle}>
        {status === 'loading' ? 'Resolving route…' : rows.length ? flight.windStatus : ''}
      </span>
      {flight.windError && flight.retryWinds && <button type="button" className="ui-button ui-button--quiet ui-button--compact" onClick={flight.retryWinds}>Retry winds</button>}
    </div>
    <div ref={scroll} className="route-navlog-scroll panel-scroll" tabIndex={0} aria-label="NavLog rows">
      <NavLogProfile plan={plan} canClearUnmatched={!pending && status === 'ready' && !plan.unresolved.length}
        flight={flight} active={open} view={profileView} onEdit={onEditDraft} onPoint={selectPoint} onProfileFocus={onProfileFocus} />
      {rows.length > 0 ? <table aria-label="Route navigation log" style={metricsStyle}>
        <colgroup><col /><col className={intent.crossings.some(c => c.relation === 'between') ? 'navlog-altitude-column is-window' : 'navlog-altitude-column'} /><col className="navlog-course-column" /><col className="navlog-speed-column" /><col className="navlog-leg-column" /><col className="navlog-total-column" /></colgroup>
        <thead><tr>
          <th scope="col">Waypoint</th>
          <th scope="col" title="Planned crossing altitude in feet MSL. Click a value to edit this fix and its incoming leg.">Alt <small>MSL</small></th>
          <th scope="col" title="Wind-corrected magnetic heading / original true course. Heading is explicitly true when the magnetic reference is unavailable. Curved paths vary.">MH/TC</th>
          <th scope="col" className="navlog-speed-cell" title="Average groundspeed and headwind/tailwind component, in knots.">GS/Wind</th>
          <th scope="col" title="Incoming leg: time (hours:minutes), nautical miles, US gallons.">Leg (Time/NM/G)</th>
          <th scope="col" title="Cumulative time (hours:minutes), nautical miles, US gallons. Unknown time or fuel remains a dash after a gap.">{incomplete ? 'Known' : 'Total'} (Time/NM/G)</th>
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
            <td className="navlog-altitude-cell">
              <AltitudeButton point={row.waypoint} row={altitudes.get(row.waypoint)!} onSelect={selectPoint} />
            </td>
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
        {rows.length > 0 && <p className="ui-meta">Altitude in ft MSL · Muted values are automatic · Dot marks an incoming leg edit</p>}
        {landing && <p className="ui-meta">Route totals and profile end at {landing.ident}. The log continues through the missed approach.</p>}
        {rows.length > 0 && <p className="ui-meta">Time h:mm · Fuel US gal · GS/Wind kt · ↑ tailwind / ↓ headwind</p>}
        {(status === 'error' || status === 'partial') && <p className="ui-note navlog-warning" role="status">Some route data is unavailable. Only known legs are counted.</p>}
        {plan.unresolved.length > 0 && status !== 'loading' && <details className="ui-disclosure ui-disclosure--compact navlog-route-issues">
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
      {selected && open && <AltitudeDialog row={edit ?? selected.row} conflict={!edit} aircraft={intent.aircraft}
        onClose={() => setSelected(undefined)} onSave={(nextCrossing, climb, reset) => {
          if (!edit) return false;
          const profile = editAltitudes(intent, edit, nextCrossing, climb, reset);
          if (!isRouteProfileIntent(profile)) return false;
          onEditDraft(draft => draft.entries === plan.entries ? { ...draft, profile } : draft);
          return true;
        }} />}
  </>;
}

function NavLogBezel({ id, panel, open, onToggle }: {
  id: string; panel: RefObject<HTMLElement | null>; open: boolean; onToggle(): void;
}) {
  const drag = useRef({ x: 0, y: 0, height: 0, moved: false });
  // Size only the mounted drawer. Dragging doesn't rerender the table or profile.
  const resize = (height: number) => panel.current!.style.setProperty('--navlog-height', `${height}px`);
  const hint = 'Drag or use ↑/↓ to resize. Home restores the default height.';
  return <button type="button" className="route-navlog-bezel" aria-label={open ? 'Hide NavLog' : 'Show NavLog'}
    title={open ? `Hide NavLog · ${hint}` : 'Show NavLog'} aria-description={open ? hint : undefined}
    aria-expanded={open} aria-controls={id}
    onPointerDown={event => {
      if (!event.isPrimary) { drag.current.moved = true; return; }
      if (event.button !== 0) return;
      drag.current = { x: event.clientX, y: event.clientY, height: panel.current!.offsetHeight, moved: false };
      if (open) event.currentTarget.setPointerCapture(event.pointerId);
    }}
    onPointerMove={event => {
      if (!open || !event.isPrimary || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
      const delta = event.clientY - drag.current.y;
      if (!drag.current.moved && Math.hypot(event.clientX - drag.current.x, delta) < 4) return;
      drag.current.moved = true;
      resize(drag.current.height + delta);
    }}
    onTouchEnd={event => {
      // A quick drag can consume the next synthesized click. Handle a tap once.
      if (!open || !event.cancelable) return;
      event.preventDefault();
      if (!drag.current.moved && !event.touches.length) onToggle();
    }}
    onClick={event => { if (!drag.current.moved || event.detail === 0) onToggle(); }}
    onKeyDown={event => {
      if (!open) return;
      if (event.key === 'Home') panel.current!.style.removeProperty('--navlog-height');
      else if (event.key === 'ArrowDown') resize(panel.current!.offsetHeight + 32);
      else if (event.key === 'ArrowUp') resize(panel.current!.offsetHeight - 32);
      else return;
      event.preventDefault(); event.stopPropagation();
    }}>
    <svg viewBox="0 0 24 16" aria-hidden="true"><path d={open ? 'M7 3h10m-10 9 5-5 5 5' : 'M7 3h10m-10 4 5 5 5-5'} /></svg>
  </button>;
}

type MetricValues = readonly [string, string, string];
function metricValues(distanceNm: number | null, consumption: ProfileConsumption): MetricValues {
  return [elapsedTime(consumption.minutes),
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
