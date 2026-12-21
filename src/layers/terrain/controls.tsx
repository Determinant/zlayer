import { pluginStorage } from './storage';
import type { TerrainCoverage, TerrainStatus } from './types';
import { terrainColor, TERRAIN_COLOR_STOPS } from './palette';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { TabList, tabPanelProps } from '../../core/ui/tabs';
import { useBackDismiss } from '../../core/ui/pwa-back';
import { CLEARANCE_COLORS, DEFAULT_TERRAIN_ALTITUDE, MAX_TERRAIN_ALTITUDE, TERRAIN_ALTITUDE_STEP } from './clearance';
import './styles.css';

const TERRAIN_SLIDER_STEP = 500;
const COLOR_TABS = [{ value: 'elevation', label: 'Elevation' }, { value: 'clearance', label: 'Clearance' }] as const;

export function terrainSummary(status: TerrainStatus): string {
  if (status.state === 'idle') return 'Add a route or select Viewport to see terrain';
  if (status.state === 'zoom') return 'Zoom in to see contours';
  if (status.state === 'loading') return status.coverage === 'viewport' ? 'Loading viewport elevation…' : 'Loading route elevation…';
  if (status.state === 'error') return 'Terrain incomplete · elevation unavailable';
  if (status.coverage === 'viewport') return 'Entire viewport · terrain shading';
  return `${status.interval.toLocaleString('en-US')} ft ${status.overview ? 'bands' : 'contours'} · 4 NM core / 8 NM fade`;
}

type CoverageProps = { coverage: TerrainCoverage; onCoverageChange: (coverage: TerrainCoverage) => void };

function TerrainCoverageControl({ coverage, onCoverageChange }: CoverageProps) {
  return <div className="terrain-coverage" role="group" aria-label="Terrain coverage">
    <button className="ui-button ui-button--quiet ui-button--compact" type="button" aria-pressed={coverage === 'route'} onClick={() => onCoverageChange('route')}>Route</button>
    <button className="ui-button ui-button--quiet ui-button--compact" type="button" aria-pressed={coverage === 'viewport'} onClick={() => onCoverageChange('viewport')}>Viewport</button>
  </div>;
}

export function TerrainControls({ enabled, status, onToggle, coverage, onCoverageChange }: {
  enabled: boolean; status: TerrainStatus; onToggle: () => void;
} & CoverageProps) {
  return <section className="layer-section terrain-section">
    <div className="section-title"><h3 className="ui-section-title">{coverage === 'viewport' ? 'Viewport terrain' : 'Route terrain'}</h3>
      <div className="terrain-section-meta"><span>Feet MSL</span><TerrainHelp coverage={coverage} /></div>
    </div>
    <div className="toggle-list">
      <button className={enabled ? 'is-active' : ''} type="button" role="switch" aria-checked={enabled} onClick={onToggle}>
        <span className="terrain-swatch" aria-hidden="true">△</span>
        <span className="ui-item-copy layer-copy"><strong>{coverage === 'viewport' ? 'Terrain shading' : 'Elevation contours'}</strong><small>{enabled ? terrainSummary(status) : 'Off'}</small></span>
        <span className="switch" aria-hidden="true"><i /></span>
      </button>
    </div>
    <TerrainCoverageControl coverage={coverage} onCoverageChange={onCoverageChange} />
  </section>;
}

function TerrainHelp({ coverage }: { coverage: TerrainCoverage }) {
  const id = useId();
  const target = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  useBackDismiss(open, target, () => setOpen(false));
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !target.current?.contains(event.target)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    // Dismiss this help before Escape reaches the enclosing layers menu.
    document.addEventListener('keydown', escape, true);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape, true);
    };
  }, [open]);
  return <div className="terrain-info" ref={target}
    onPointerEnter={event => { if (event.pointerType !== 'touch') setOpen(true); }}
    onPointerLeave={event => {
      if (event.pointerType !== 'touch' && !event.currentTarget.contains(document.activeElement)) setOpen(false);
    }}
    onFocus={() => setOpen(true)} onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    }}>
    <button className="terrain-info-trigger" type="button" aria-label={coverage === 'viewport' ? 'About viewport terrain' : 'About route terrain'}
      aria-expanded={open} aria-controls={id} aria-describedby={open ? id : undefined} onClick={() => setOpen(true)}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" />
        <path d="M12 11v6M12 7v.5" /></svg>
    </button>
    {open && <div className="terrain-help" id={id} role="tooltip">
      {coverage === 'route' ? <>
        <p>1,000 ft contours; zoom in for 500 ft detail. Dashed edges mark 4 NM on each side of the route. Full color inside, fading out by 8 NM.</p>
        <p>^ marks sampled highs, rounded up to 100 ft. Elevation mode leaves terrain below the first contour unshaded.</p>
        <p>Clearance compares the NavLog altitude at the nearest route point with the top of each contour band. Without an aircraft or during previews it uses the cruise target. Unsolved sections have no clearance colors or values.</p>
      </> : <>
        <p>Colors cover the visible map without a route. Zoom in for finer terrain detail.</p>
        <p>Clearance compares your selected MSL altitude with sampled terrain elevations. Contours and peak labels are available in Route mode.</p>
      </>}
      <p>Areas with 2,000 ft+ clearance are unshaded.</p>
    </div>}
  </div>;
}

export function TerrainLegend({ enabled, onToggle, status, altitude, onAltitudeChange, coverage, onCoverageChange, routeCruise = false,
  profiled = false, profileGaps = false }: {
  enabled: boolean; onToggle: () => void;
  status: TerrainStatus; altitude: number | null; onAltitudeChange: (altitude: number | null) => void;
  routeCruise?: boolean; profiled?: boolean; profileGaps?: boolean;
} & CoverageProps) {
  const sliderId = useId();
  const altitudeRecord = pluginStorage.ui('terrain-last-altitude', altitude ?? DEFAULT_TERRAIN_ALTITUDE,
    (value): value is number => typeof value === 'number' && Number.isFinite(value) &&
      value >= 0 && value <= MAX_TERRAIN_ALTITUDE && value % TERRAIN_ALTITUDE_STEP === 0);
  const [lastAltitude, setLastAltitude] = useState(altitudeRecord.read);
  const pending = useRef<number | undefined>(undefined);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const flushAltitude = useCallback(() => {
    clearTimeout(saveTimer.current); saveTimer.current = undefined;
    if (pending.current === undefined) return;
    altitudeRecord.write(pending.current); pending.current = undefined;
  }, []);
  const rememberAltitude = (value: number) => {
    setLastAltitude(value); pending.current = value;
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(flushAltitude, 200);
  };
  useEffect(() => {
    const visibility = () => { if (document.hidden) flushAltitude(); };
    window.addEventListener('pagehide', flushAltitude);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      window.removeEventListener('pagehide', flushAltitude);
      document.removeEventListener('visibilitychange', visibility);
      flushAltitude();
    };
  }, [flushAltitude]);
  const [altitudeDraft, setAltitudeDraft] = useState<string | null>(null);
  const selected = altitude ?? lastAltitude;
  const minimumAltitude = routeCruise ? -1500 : 0, maximumAltitude = routeCruise ? 18000 : MAX_TERRAIN_ALTITUDE;
  const sliderAltitude = Math.round(selected / TERRAIN_SLIDER_STEP) * TERRAIN_SLIDER_STEP;
  const comparison = altitude !== null;
  const colorMode = comparison ? 'clearance' : 'elevation';
  const changeAltitude = (next: number) => {
    if (!routeCruise) rememberAltitude(next);
    onAltitudeChange(next);
  };
  const selectMode = (clearance: boolean) => {
    if (altitude !== null && !routeCruise) rememberAltitude(altitude);
    flushAltitude();
    onAltitudeChange(clearance ? selected : null);
  };
  const stops = [{ feet: status.interval, color: `rgb(${terrainColor(status.interval).join(', ')})` },
    ...TERRAIN_COLOR_STOPS.filter(stop => stop.feet > status.interval)];
  const position = (feet: number) => (feet - status.interval) / (10000 - status.interval) * 100;
  return <section className="ui-toolbox terrain-legend" aria-label={coverage === 'viewport' ? 'Viewport terrain elevation' : 'Route terrain elevation'}
    onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
    <div className="terrain-legend-heading"><strong className="ui-toolbox-title">Terrain</strong>
      <span>{comparison ? 'Difference in ft' : 'ft MSL'}</span>
      <button className="ui-switch ui-switch--compact" type="button" role="switch" aria-label="Show terrain" aria-checked={enabled}
        onClick={onToggle}><span className="switch" aria-hidden="true"><i /></span></button>
    </div>
    <TerrainCoverageControl coverage={coverage} onCoverageChange={onCoverageChange} />
    {enabled && status.state === 'zoom' && <div className="terrain-zoom-hint" role="status">
      <span aria-hidden="true">＋</span><span>Zoom in to see terrain contours</span>
    </div>}
    <TabList id={sliderId} size="compact" label="Terrain coloring" tabs={COLOR_TABS} value={colorMode}
      onChange={mode => selectMode(mode === 'clearance')} />
    <div className="terrain-legend-panel" {...tabPanelProps(sliderId, 'elevation', colorMode)} tabIndex={0}>
      <span className="terrain-scale" aria-hidden="true" style={{ background: `linear-gradient(to right, ${
        stops.map(stop => `${stop.color} ${position(stop.feet)}%`).join(', ')})` }} />
      <span className="terrain-scale-labels"><span>{status.interval.toLocaleString('en-US')}</span>
        <span style={{ position: 'absolute', left: `${position(5000)}%`, transform: 'translateX(-50%)' }}>5,000</span><span>10,000+</span></span>
      <small>Below {status.interval.toLocaleString('en-US')} ft unshaded</small>
    </div>
    <div className="terrain-legend-panel" {...tabPanelProps(sliderId, 'clearance', colorMode)}>
      <div className="terrain-altitude-heading">
        <label id={`${sliderId}-label`} htmlFor={`${sliderId}-input`}>{routeCruise ? 'Cruise altitude' : 'Selected altitude'}</label>
        <span className="terrain-altitude-value">
          <input id={`${sliderId}-input`} className="ui-input ui-input--compact terrain-altitude-input" type="number" inputMode="numeric"
            min={minimumAltitude} max={maximumAltitude} step={routeCruise ? 'any' : TERRAIN_ALTITUDE_STEP} value={altitudeDraft ?? selected}
            onChange={event => setAltitudeDraft(event.currentTarget.value)}
            onBlur={event => {
              const value = event.currentTarget.value.trim();
              setAltitudeDraft(null);
              if (value === '' || !Number.isFinite(Number(value))) return;
              changeAltitude(Math.max(minimumAltitude, Math.min(maximumAltitude, routeCruise ? Number(value) :
                Math.round(Number(value) / TERRAIN_ALTITUDE_STEP) * TERRAIN_ALTITUDE_STEP)));
            }}
            onKeyDown={event => {
              if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); }
              if (event.key === 'Escape') { event.preventDefault(); setAltitudeDraft(null); }
            }} />
          <span>ft MSL</span>
        </span>
      </div>
      <input id={sliderId} className="terrain-altitude-slider" type="range" min={minimumAltitude} max={maximumAltitude}
        onPointerUp={flushAltitude} onKeyUp={flushAltitude} onBlur={flushAltitude}
        aria-labelledby={`${sliderId}-label`}
        step={TERRAIN_SLIDER_STEP} value={sliderAltitude} aria-valuetext={`${sliderAltitude.toLocaleString('en-US')} feet MSL`}
        onChange={event => {
          setAltitudeDraft(null);
          changeAltitude(Number(event.currentTarget.value));
        }} />
      <div className="terrain-altitude-limits"><span>{minimumAltitude.toLocaleString('en-US')} ft</span><span>{maximumAltitude.toLocaleString('en-US')} ft</span></div>
      <div className="terrain-clearance-key" aria-label="Clearance colors"
        title={coverage === 'viewport' ? 'Colors compare the selected altitude with sampled terrain elevations.'
          : profiled ? 'Colors compare NavLog altitude with the top of each terrain band.'
          : 'Colors compare the selected altitude with the top of each terrain band.'}>
        {[[CLEARANCE_COLORS.above, '≤ 0'], [CLEARANCE_COLORS.close, '0–500'], [CLEARANCE_COLORS.near, '500–1k'],
          [CLEARANCE_COLORS.below, '1–2k']].map(([color, label]) =>
          <span key={label}><i style={{ background: color }} /><span>{label}</span></span>)}
        <span className="terrain-clearance-unshaded"><i /><span>2k+</span></span>
      </div>
      <small>{profiled ? 'NavLog' : routeCruise ? 'Cruise target' : 'Selected altitude'} − terrain · {profileGaps ? '2k+ and gaps' : '2k+'} unshaded</small>
    </div>
    {enabled && coverage === 'route' && status.state !== 'idle' && status.state !== 'zoom' &&
      <div className="terrain-corridor-key">
        <svg viewBox="0 0 32 8" aria-hidden="true"><path d="M1 4h30" /><path d="M1 4h30" /></svg>
        <span>4 NM each side</span>
      </div>}
    {(!enabled || status.state !== 'zoom') && <small role="status">{enabled ? terrainSummary(status) : 'Terrain is off'}</small>}
  </section>;
}
