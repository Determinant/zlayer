import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { profilePointKey, type FlightProfile, type RouteWaypoint } from '@zlayer/domain';
import type { TerrainProfile } from '../terrain/public';
import { clearanceColor } from '../terrain/data';
import { useProfileView } from './use-profile-view';
import { createProfileInspector, profileTransitions, type ProfileFocus } from './profile-inspection';
import { profileAirspaceAt, profileAirspacePrecedence, profileAirspaceSlices, type AirspaceCrossing } from './profile-airspace';
import { ProfileAirspaceDetails, ProfileAirspaceShapes } from './profile-airspace-view';

export function ProfileChart({ profile, terrain, airspace = [], cruiseFt, onPoint, onInspect, active = true }: {
  profile: FlightProfile; terrain: TerrainProfile | undefined; cruiseFt: number; onPoint(point: RouteWaypoint): void;
  airspace?: AirspaceCrossing[];
  active?: boolean; onInspect?: ProfileFocus | undefined;
}) {
  const root = useRef<HTMLDivElement>(null), [width, setWidth] = useState(600), id = useId();
  const [selectedAirspace, setSelectedAirspace] = useState<string[]>([]);
  const [inspectedNm, setInspectedNm] = useState<number>();
  const inspectionMode = useRef<'hover' | 'pinned'>('hover');
  const clearInspection = useCallback(() => setInspectedNm(undefined), []);
  useEffect(() => { if (!active) clearInspection(); }, [active, clearInspection]);
  useLayoutEffect(() => {
    const element = root.current!;
    // Measure before the first paint; a guessed width visibly shifts the climb
    // and fix positions when this chart mounts or route geometry replaces it.
    setWidth(Math.max(240, Math.round(element.getBoundingClientRect().width)));
    const observer = new ResizeObserver(entries => setWidth(Math.max(240, Math.round(entries[0]!.contentRect.width))));
    observer.observe(element); return () => observer.disconnect();
  }, []);
  const left = 44, right = width - 10, top = 18, bottom = 126;
  const navigation = useProfileView(width, left, right, clearInspection), { view } = navigation;
  const total = Math.max(profile.points.at(-1)?.distanceNm ?? 0, profile.legs.at(-1)?.endNm ?? 0);
  const startNm = view.start * total, endNm = view.end * total;
  const { low, high } = useMemo(() => {
    let min = 0, max = cruiseFt;
    const include = (ft: number) => { min = Math.min(min, ft); max = Math.max(max, ft); };
    for (const leg of profile.legs) {
      include(leg.targetFt);
      for (const p of leg.reachablePath ?? leg.path) include(p.altitudeFt);
    }
    for (const p of profile.points) if (p.altitudeFt !== undefined) include(p.altitudeFt);
    for (const bin of terrain?.bins ?? []) if (bin.elevationFt !== null) include(bin.elevationFt);
    return { low: Math.floor(min / 1000) * 1000, high: Math.max(2000, Math.ceil(max * 1.12 / 1000) * 1000) };
  }, [profile, terrain, cruiseFt]);
  const sections = useMemo(() => {
    const resolved = profileAirspaceSlices(airspace, terrain, low);
    return { ...resolved, slices: profileAirspacePrecedence(resolved.slices) };
  }, [airspace, terrain, low]);
  const x = (nm: number) => left + (nm - startNm) / Math.max(.01, endNm - startNm) * (right - left);
  const y = (ft: number) => bottom - (ft - low) / (high - low) * (bottom - top);
  const transitions = useMemo(() => profileTransitions(profile), [profile]);
  let labelEnd = left;
  const inspect = useMemo(() => createProfileInspector(profile), [profile]);
  const inspection = useMemo(() => active && inspectedNm !== undefined ? inspect(inspectedNm, terrain) : undefined, [active, inspect, inspectedNm, terrain]);
  useLayoutEffect(() => { onInspect?.(inspection?.coordinate); }, [onInspect, inspection]);
  useLayoutEffect(() => () => onInspect?.(undefined), [onInspect]);
  const plotPosition = (event: { clientX: number; clientY: number }) => {
    const box = navigation.svg.current!.getBoundingClientRect();
    const px = (event.clientX - box.left) / box.width * width, py = (event.clientY - box.top) / box.height * 158;
    if (px < left || px > right || py < top || py > bottom) return;
    return { distanceNm: startNm + (px - left) / (right - left) * (endNm - startNm),
      altitudeFt: low + (bottom - py) / (bottom - top) * (high - low) };
  };
  const label = (ident: string) => ident.length > 9 ? `${ident.slice(0, 7)}…` : ident;
  const labelRange = (index: number) => {
    const point = profile.points[index]!, size = label(point.point.ident).length * 6.5;
    const start = x(point.distanceNm) - (index === 0 ? 0 : index === profile.points.length - 1 ? size : size / 2);
    return [start - 6, start + size + 6] as const;
  };
  const labels = new Set<number>();
  // Distance, not row count, determines spacing. Prefer runway/hold landmarks
  // when procedure fixes cluster near an endpoint.
  const candidates = profile.points.map((p, index) => ({ index, priority: index === 0 || index === profile.points.length - 1 ? -1 :
    p.point.approachLandingEnd ? 0 : p.point.approachHold ? 1 : 2 }));
  for (const { index } of candidates.sort((a, b) => a.priority - b.priority || a.index - b.index)) {
    const position = x(profile.points[index]!.distanceNm);
    if (position < left - .01 || position > right + .01) continue;
    const [start, end] = labelRange(index);
    if (start >= left - 7 && end <= right + 7 &&
      [...labels].every(other => { const [a, b] = labelRange(other); return end <= a || start >= b; })) labels.add(index);
  }
  const terrainLine = (band: 'inner25' | 'inner50') => {
    let path = '', previousEnd = -Infinity;
    for (const bin of terrain?.bins ?? []) {
      const sample = bin[band];
      if (!sample.complete || sample.elevationFt === null) { previousEnd = -Infinity; continue; }
      path += `${Math.abs(bin.startNm - previousEnd) < 1e-7 ? 'L' : 'M'}${x(bin.startNm)},${y(sample.elevationFt)} L${x(bin.endNm)},${y(sample.elevationFt)} `;
      previousEnd = bin.endNm;
    }
    return path;
  };
  return <div ref={root} className="route-profile-chart" data-start-nm={startNm} data-end-nm={endNm}>
    <svg ref={navigation.svg} {...navigation.handlers} viewBox={`0 0 ${width} 158`} role="group" tabIndex={0}
      onPointerDown={event => {
        inspectionMode.current = event.pointerType === 'touch' ? 'pinned' : 'hover';
        clearInspection(); navigation.handlers.onPointerDown(event);
      }}
      onPointerMove={event => {
        navigation.handlers.onPointerMove(event);
        if (event.pointerType !== 'touch' && !event.buttons) {
          inspectionMode.current = 'hover'; setInspectedNm(plotPosition(event)?.distanceNm);
        }
      }}
      // A delayed compatibility mouseleave must not erase a touch/keyboard pin.
      onPointerLeave={event => { if (event.pointerType !== 'touch' && inspectionMode.current === 'hover') clearInspection(); }}
      onKeyDown={event => {
        if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ' || event.key === 'Escape' && inspection)) {
          event.preventDefault(); event.stopPropagation();
          inspectionMode.current = 'pinned';
          setInspectedNm(event.key === 'Escape' ? undefined : (startNm + endNm) / 2);
        } else navigation.handlers.onKeyDown(event);
      }}
      onClick={event => {
        if ((event.target as Element).closest('[role="button"]:not([data-profile-airspace])')) return;
        const position = plotPosition(event);
        if (!position) return;
        setInspectedNm(position.distanceNm);
        setSelectedAirspace(profileAirspaceAt(sections.slices, position.distanceNm, position.altitudeFt));
      }}
      aria-label="Route altitude profile. Hover or tap to inspect terrain clearance and its map position. Distance in nautical miles and altitude in feet MSL. Swipe up or down to scroll NavLog. Drag sideways to pan. Use the mouse wheel or pinch to zoom. Arrow keys pan, plus and minus zoom, Home fits the route. Enter inspects the center. Escape clears inspection.">
      <defs>
        <pattern id={`${id}-unknown`} patternUnits="userSpaceOnUse" width="6" height="6"><path d="M0 6 6 0" className="profile-unknown-line" /></pattern>
        <clipPath id={`${id}-plot`}><rect x={left} y={top} width={right - left} height={bottom - top} /></clipPath>
      </defs>
      <text x={left - 6} y="8" textAnchor="end" className="profile-axis">ft MSL</text>
      {[low, (high + low) / 2, high].map(ft => <g key={ft}>
        <line x1={left} x2={right} y1={y(ft)} y2={y(ft)} className="profile-grid" />
        <text x={left - 6} y={y(ft) + 3} textAnchor="end" className="profile-axis">{Math.round(ft).toLocaleString('en-US')}</text>
      </g>)}
      <g clipPath={`url(#${id}-plot)`}>
        <ProfileAirspaceShapes slices={sections.slices} startNm={startNm} endNm={endNm} low={low} high={high} x={x} y={y} onSelect={setSelectedAirspace} />
        {terrain?.bins.map((bin, i) => <g key={i}>
          {bin.elevationFt !== null && <rect x={x(bin.startNm)} y={y(bin.elevationFt)} width={Math.max(.5, x(bin.endNm) - x(bin.startNm))}
            height={Math.max(0, bottom - y(bin.elevationFt))} className="profile-terrain"><title>Sampled terrain: {Math.ceil(bin.elevationFt).toLocaleString('en-US')} ft MSL{bin.complete ? '' : ' · incomplete coverage'}</title></rect>}
          {!bin.complete && <rect x={x(bin.startNm)} y={top} width={Math.max(.5, x(bin.endNm) - x(bin.startNm))} height={bottom - top} fill={`url(#${id}-unknown)`} />}
        </g>)}
        {terrain && (['inner50', 'inner25'] as const).map(band => <path key={band} d={terrainLine(band)} className={`profile-terrain-line ${band}`}>
          <title>Terrain maxima within ±{terrain.halfWidthNm * (band === 'inner25' ? .25 : .5)} NM ({band === 'inner25' ? '25' : '50'}% corridor)</title>
        </path>)}
        {profile.legs.map((leg, i) => <g key={i}>
          <line x1={x(leg.startNm)} x2={x(leg.endNm)} y1={y(leg.targetFt)} y2={y(leg.targetFt)} className="profile-target" />
          {leg.reachablePath && <path className="profile-reachable"
            d={leg.reachablePath.map((p, j) => `${j ? 'L' : 'M'}${x(p.distanceNm)},${y(p.altitudeFt)}`).join(' ')}>
            <title>{leg.issue}</title>
          </path>}
          {leg.path.length > 0 && <path d={leg.path.map((p, j) => `${j ? 'L' : 'M'}${x(p.distanceNm)},${y(p.altitudeFt)}`).join(' ')}
            className="profile-flight" strokeDasharray={leg.estimated ? '5 3' : undefined}>
            <title>{leg.hold ? `${leg.from.ident}: one hold circuit` : `${leg.from.ident} → ${leg.to.ident}`}{leg.estimated ? ' · estimated routing' : ''}{leg.to.approachPhase === 'missed' ? ' · missed approach' : ''}</title>
          </path>}
        </g>)}
        {profile.points.map((p, i) => {
          const labelled = labels.has(i);
          return <g key={profilePointKey(p.point)}>
            {labelled && <line x1={x(p.distanceNm)} x2={x(p.distanceNm)} y1={top} y2={bottom} className="profile-fix-line" />}
            {p.altitudeFt !== undefined && <circle cx={x(p.distanceNm)} cy={y(p.altitudeFt)} r="2.8" className="profile-fix" />}
          </g>;
        })}
        {transitions.map(({ distanceNm, altitudeFt, label }) => {
          const cx = x(distanceNm), cy = y(altitudeFt), half = label.length * 3.5;
          if (cx < left || cx > right) return null;
          const tx = Math.min(right - half, Math.max(left + half, cx));
          const fits = tx - half >= labelEnd;
          if (fits) labelEnd = tx + half + 4;
          return <g key={distanceNm} className="profile-transition">
            <title>{label} · {distanceNm.toFixed(1)} NM · {Math.round(altitudeFt).toLocaleString('en-US')} ft MSL</title>
            <circle cx={cx} cy={cy} r="2" />
            {fits && <text x={tx} y={Math.max(top + 10, cy - 6)} textAnchor="middle">{label}</text>}
          </g>;
        })}
        {inspection && (() => {
          const cx = x(inspection.distanceNm), flightY = inspection.altitudeFt === null ? null : y(inspection.altitudeFt);
          const terrainY = inspection.terrainFt === null ? null : y(inspection.terrainFt);
          // Round down so a small positive separation never becomes a larger claim.
          const format = (ft: number | null) => ft === null ? '—' : String(Math.floor(ft / 10) * 10).replace('-', '−');
          const values = inspection.bands.map(band => `${format(band.clearanceFt)}${band.clearanceFt !== null && !band.complete ? '?' : ''}`);
          const value = `${inspection.estimated ? '≈' : ''}${values.join(' / ')} ft`;
          const labelWidth = value.length * 6.7, labelHeight = 20;
          let labelX = Math.max(left + 3, Math.min(right - labelWidth - 3, cx - labelWidth / 2));
          const labelY = Math.max(top + 3, Math.min(bottom - labelHeight - 3, (terrainY ?? bottom) + 6));
          if (flightY !== null && terrainY !== null && labelY < Math.max(flightY, terrainY) && labelY + labelHeight > Math.min(flightY, terrainY)) {
            if (cx + 7 + labelWidth < right - 3) labelX = cx + 7;
            else if (cx - 7 - labelWidth > left + 3) labelX = cx - 7 - labelWidth;
          }
          const bands = inspection.bands.map(band => `${band.percent}%: ${band.clearanceFt === null ? 'unavailable' : `${format(band.clearanceFt)} ft${band.complete ? '' : ' (incomplete terrain)'}`}`).join('; ');
          const description = `Terrain clearance at ${inspection.distanceNm.toFixed(1)} NM along the route. ${bands}.${inspection.altitudeFt === null ? ' Flight altitude unavailable.' : ''}${inspection.estimated ? ' Estimated routing at this point.' : ''}`;
          const clearanceFt = inspection.bands[2]!.clearanceFt;
          const bar = flightY !== null && terrainY !== null ? `M${cx} ${flightY} V${terrainY} M${cx - 4} ${flightY} h8 M${cx - 4} ${terrainY} h8` : undefined;
          return <g className={`profile-clearance${clearanceFt !== null && clearanceFt <= 0 ? ' is-conflict' : ''}`} role="img" aria-label={description}
            data-distance-nm={inspection.distanceNm} data-clearance-ft={clearanceFt ?? undefined}>
            <title>{description}</title>
            <line x1={cx} x2={cx} y1={top} y2={bottom} className="profile-inspection-guide" />
            {bar && <><path d={bar} className="profile-clearance-halo" /><path d={bar} className="profile-clearance-bar" /></>}
            {flightY !== null && <circle cx={cx} cy={flightY} r="3.5" className="profile-inspection-point" />}
            <text x={labelX} y={labelY + 11} className="profile-clearance-value">
              {inspection.estimated ? '≈' : ''}{inspection.bands.map((band, index) => <Fragment key={band.percent}>
                {index > 0 ? ' / ' : ''}<tspan fill={band.clearanceFt === null ? undefined : clearanceColor(band.clearanceFt, 'var(--fixed-ffffff)')}>{values[index]}</tspan>
              </Fragment>)} ft
            </text>
          </g>;
        })()}
      </g>
      {profile.points.map((p, i) => labels.has(i) && <g key={profilePointKey(p.point)} role="button" tabIndex={0} aria-label={`Edit ${p.point.ident} altitude`}
            onClick={() => onPoint(p.point)} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onPoint(p.point); } }}>
            <rect x={Math.max(0, Math.min(width - 46, x(p.distanceNm) - 23))} y={bottom - 5} width="46" height="32" fill="transparent" />
            <text x={x(p.distanceNm)} y={bottom + 15} textAnchor={i === 0 ? 'start' : i === profile.points.length - 1 ? 'end' : 'middle'} className="profile-fix-label">{label(p.point.ident)}</text>
          </g>)}
      {terrain && <g className="profile-terrain-legend" aria-label="Terrain corridor width legend: shade 100%, solid line 50%, dotted line 25%">
        <title>Terrain maxima: 100% within ±{terrain.halfWidthNm} NM, 50% within ±{terrain.halfWidthNm * .5} NM, 25% within ±{terrain.halfWidthNm * .25} NM. The inspection bar ends at the 25% terrain line.</title>
        <text x="0" y="155">Width</text>
        <g className="profile-terrain-legend-items">
          <rect x="0" y="149" width="9" height="6" className="profile-terrain" /><text x="13" y="155">100%</text>
          <path d="M52 152 h9" className="profile-terrain-line" /><text x="65" y="155">50%</text>
          <path d="M98 152 h9" className="profile-terrain-line inner25" /><text x="111" y="155">25%</text>
        </g>
      </g>}
      <text x={right} y="155" textAnchor="end" className="profile-axis">{profile.legs.some(leg => leg.estimated) ? '≈' : ''}{navigation.level > 1.001 ? `${startNm.toFixed(1)}–${endNm.toFixed(1)}` : total.toFixed(1)} NM</text>
    </svg>
    <ProfileAirspaceDetails ids={selectedAirspace} crossings={airspace} onClose={() => setSelectedAirspace([])} />
    {sections.unresolved > 0 && <div className="profile-airspace-warning ui-note" role="status" aria-label="Airspace coverage">
      <strong>Incomplete airspace display</strong>
      <p>{sections.unresolved} airspace {sections.unresolved === 1 ? 'area cannot' : 'areas cannot'} be fully drawn. Altitude limits are missing or inconsistent, or terrain is unavailable.</p>
    </div>}
    <div className="profile-view-controls" aria-label="Profile view controls">
      <label>Zoom <input type="range" min="0" max="100" step="1" aria-label="Profile horizontal zoom"
        aria-valuetext={`${navigation.level.toFixed(1)} times zoom`} value={Math.log2(navigation.level) * 20}
        onChange={event => navigation.zoom(2 ** (Number(event.target.value) / 20) / navigation.level)} /></label>
      <button type="button" className="ui-button ui-button--quiet ui-button--compact" aria-label="Zoom profile out" disabled={navigation.level <= 1.001} onClick={() => navigation.zoom(.5)}>−</button>
      <button type="button" className="ui-button ui-button--quiet ui-button--compact" aria-label="Zoom profile in" disabled={navigation.level >= 31.99} onClick={() => navigation.zoom(2)}>+</button>
      <button type="button" className="ui-button ui-button--quiet ui-button--compact" aria-label="Fit entire route profile" disabled={navigation.level <= 1.001} onClick={navigation.fit}>Fit</button>
      <span title="Drag sideways to pan. Use the mouse wheel or pinch to zoom.">{navigation.level.toFixed(1)}×</span>
    </div>
  </div>;
}
