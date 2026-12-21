import { SURFACE_PRODUCTS, type SurfaceBoundary, type SurfaceFeature } from '@zlayer/contracts';
import { useLayerSnapshot } from '../../../core/layers/use-snapshot';
import { formatAge, formatTimestamp } from '../../../core/format/time';
import type { WeatherController } from '../controller';
import { surfaceStatus } from './time';
import { isSurfacePressureLabel, SURFACE_COLORS, SURFACE_LABELS } from './palette';

function BoundaryLegend({ kind }: { kind: SurfaceBoundary }) {
  const color = SURFACE_COLORS[kind];
  return <svg viewBox="0 0 54 24" aria-hidden="true">
    <path d={kind === 'STNRY' ? 'M0 12H27' : 'M0 12H54'} fill="none" stroke={color} strokeWidth="2" strokeDasharray={kind === 'TROF' || kind === 'SQUALL' ? '6 4' : undefined} />
    {kind === 'STNRY' && <path d="M27 12H54" stroke={SURFACE_COLORS.WARM} strokeWidth="2" />}
    {(kind === 'COLD' || kind === 'OCFNT' || kind === 'STNRY') && <path d="M9 12L14 5L19 12Z" fill={color} />}
    {kind === 'COLD' && <path d="M35 12L40 5L45 12Z" fill={color} />}
    {kind === 'WARM' && <path d="M9 12A5 5 0 0 1 19 12Z" fill={color} />}
    {(kind === 'WARM' || kind === 'OCFNT') && <path d="M35 12A5 5 0 0 1 45 12Z" fill={color} />}
    {kind === 'DRYLINE' && <path d="M9 12A5 5 0 0 1 19 12M35 12A5 5 0 0 1 45 12" fill="none" stroke={color} strokeWidth="2" />}
    {kind === 'SQUALL' && <><circle cx="14" cy="12" r="3" fill={color} /><circle cx="40" cy="12" r="3" fill={color} /></>}
    {kind === 'STNRY' && <path d="M35 12A5 5 0 0 0 45 12Z" fill={SURFACE_COLORS.WARM} />}
  </svg>;
}

export function ProgsControls({ controller }: { controller: WeatherController }) {
  const state = useLayerSnapshot(controller), { frame, product, nextTime } = controller.surfaceSelection();
  const record = state.progs[product], coverage = controller.coverageSelection();
  const coverageState = state.coverage, display = state.coverageDisplay;
  const global = state.preferences.awcProgsIsobars;
  const pressure = state.pressure, shown = state.pressureDisplay;
  const pressureStale = pressure.restored || !!pressure.error || !pressure.snapshot || state.now < pressure.snapshot.checkedAt ||
    state.now - pressure.snapshot.checkedAt > 10 * 60_000 || state.now - pressure.snapshot.runTime >= 18 * 3600_000;
  const coverageStale = coverageState.restored || !!coverageState.error || !coverageState.snapshot ||
    state.now < coverageState.snapshot.checkedAt || state.now - coverageState.snapshot.checkedAt > 10 * 60_000;
  return <div className="awc-progs-controls">
    <button type="button" role="switch" aria-checked={state.preferences.awcProgs}
      className="ui-button ui-button--quiet ui-button--compact awc-progs-toggle" onClick={() => controller.change({ awcProgs: !state.preferences.awcProgs })}>
      <span>Surface analysis / progs</span><span className="switch" aria-hidden="true"><i /></span>
    </button>
    <small>Now shows the latest WPC analysis and the current GFS forecast. Use the timeline to look ahead.</small>
    {state.preferences.awcProgs && <>
      <button type="button" role="switch" aria-checked={state.preferences.awcProgsIsobars}
        className="ui-button ui-button--quiet ui-button--compact awc-progs-toggle" onClick={() => controller.change({ awcProgsIsobars: !state.preferences.awcProgsIsobars })}>
        <span>Isobars</span><span className="switch" aria-hidden="true"><i /></span>
      </button>
      {global && <div className="awc-coverage-status" role="status" data-product="global-pressure">
        <strong>GFS sea-level pressure · Global</strong>
        <span>{shown.validTime !== undefined ? `Shown · valid ${formatTimestamp(shown.validTime)}`
          : shown.loading || pressure.loading ? 'Loading global pressure…'
          : shown.error || pressure.error ? 'Global pressure unavailable' : 'No global pressure for this time'}</span>
        {(shown.runTime ?? pressure.snapshot?.runTime) !== undefined && <small>Model run {formatTimestamp(shown.runTime ?? pressure.snapshot!.runTime)}</small>}
        {shown.validTime === undefined && frame && <small>WPC regional pressure available</small>}
        {pressure.snapshot && <small>{pressure.loading ? 'Refreshing…' : pressureStale ? 'Cached / unverified' : 'Checked'} · 4 hPa contours · 3-hour forecasts</small>}
        {(shown.error || pressure.error) && <small className="awc-error">{shown.error || pressure.error}</small>}
      </div>}
      <button type="button" role="switch" aria-checked={state.preferences.awcProgsCoverage}
        className="ui-button ui-button--quiet ui-button--compact awc-progs-toggle" onClick={() => controller.change({ awcProgsCoverage: !state.preferences.awcProgsCoverage })}>
        <span>Precipitation / weather</span><span className="switch" aria-hidden="true"><i /></span>
      </button>
      {state.preferences.awcProgsCoverage && <>
        <div className="awc-coverage-status" role="status">
          <strong>NDFD weather · CONUS</strong>
          <span>{display.validTime !== undefined ? `Shown · valid ${formatTimestamp(display.validTime)}`
            : display.loading || coverageState.loading ? 'Loading weather coverage…'
            : display.error || coverageState.error ? 'Weather coverage unavailable'
            : coverage && !coverage.file ? 'Weather coverage not published for this chart'
            : 'No weather coverage for this time'}</span>
          {coverageState.snapshot && <small>{coverageState.loading ? 'Refreshing…' : coverageStale ? 'Cached / unverified' : 'Checked'}</small>}
          {(display.error || coverageState.error) && <small className="awc-error">{display.error || coverageState.error}</small>}
        </div>
        <details className="ui-disclosure ui-disclosure--compact awc-coverage-legend"><summary>Weather coverage legend</summary>
          <table><thead><tr><th>Precipitation</th><th>Chance</th><th>Likely</th></tr></thead><tbody>
            {([['Rain', '#009641', '#065d2c'], ['Snow', '#0570b0', '#081d58'], ['Mix', '#b66dff', '#490092'], ['Ice', '#ff72b9', '#e40072']] as const)
              .map(([name, chance, likely]) => <tr key={name}><th>{name}</th><td><i style={{ backgroundColor: chance }} /></td><td><i style={{ backgroundColor: likely }} /></td></tr>)}
          </tbody></table>
          <div>{([['Severe thunderstorms', '#99000d'], ['Haze', '#cdcbd3'], ['Smoke', '#8e8981'], ['Fog', '#f0e442'], ['Dust', '#924900']] as const)
            .map(([name, color]) => <span key={name}><i style={{ backgroundColor: color }} />{name}</span>)}</div>
          <small>Chance: up to 50%; likely: over 50%. NOAA forecast coverage; transparent areas do not establish clear conditions.</small>
        </details>
      </>}
      <div className="awc-progs-frame" role="status">
        <strong>{product === 'analysis' ? 'WPC surface analysis · N. America' : 'WPC surface forecast · Regional'}</strong>
        <span>{frame ? `Valid ${formatTimestamp(frame.validTime)}` : record.loading ? 'Loading surface weather…'
          : record.error ? 'Surface weather unavailable'
          : product === 'analysis' ? 'No current analysis available' : 'No surface forecast for this time'}</span>
        {frame && nextTime && <small>Next chart {formatTimestamp(nextTime)}</small>}
        {frame && <small>{frame.features.length} features · {surfaceStatus(record, state.now).label}</small>}
      </div>
      {state.progsRenderError && <div className="awc-error" role="status">{state.progsRenderError}</div>}
      {(global && (shown.error || pressure.error) || state.progsRenderError || state.preferences.awcProgsCoverage && (display.error || coverageState.error) || SURFACE_PRODUCTS.some(p => state.progs[p].error)) &&
        <button type="button" className="ui-button ui-button--compact" onClick={() => controller.retryProgs()}>Retry surface weather</button>}
      <div className="awc-surface-legend" aria-label="Surface weather legend">
        {(['COLD', 'WARM', 'STNRY', 'OCFNT', 'TROF', 'DRYLINE', 'SQUALL'] as const).map(kind => <span key={kind}>
          <BoundaryLegend kind={kind} />{SURFACE_LABELS[kind]}
        </span>)}
        <span><b aria-hidden="true"><i className="awc-front-cold">H</i> / <i className="awc-front-warm">L</i></b> Pressure centers</span>
        {state.preferences.awcProgsIsobars && <span><svg viewBox="0 0 54 24" aria-hidden="true"><path d="M0 18Q27 0 54 18" fill="none" stroke={SURFACE_COLORS.ISOBAR} /></svg>Isobars · hPa</span>}
      </div>
      <small>Global GFS pressure and regional WPC fronts appear together automatically. WPC pressure remains available when the global frame cannot be displayed. Each source keeps its own valid time. Dashed fronts indicate formation or weakening.</small>
      <details className="ui-disclosure ui-disclosure--compact awc-source-status"><summary>Progs source status</summary>
        {SURFACE_PRODUCTS.map(p => {
          const value = state.progs[p], status = surfaceStatus(value, state.now);
          return <div key={p} className="awc-product-status" data-product={`progs-${p}`}>
            <strong>{p === 'analysis' ? 'WPC analysis' : 'WPC forecast'}</strong>
            <span>{status.label}{status.age !== undefined && status.age >= 0 ? ` · ${formatAge(status.age)} ago` : ''}</span>
            {value.snapshot && <small>{value.snapshot.frames.length} chart{value.snapshot.frames.length === 1 ? '' : 's'} · through {formatTimestamp(value.snapshot.frames.at(-1)!.validTime)}</small>}
            {value.error && <small className="awc-error">{value.error}</small>}
          </div>;
        })}
        {state.preferences.awcProgsCoverage && coverageState.snapshot && <div className="awc-product-status" data-product="progs-coverage">
          <strong>NDFD weather coverage</strong>
          <span>Source checked {formatTimestamp(coverageState.snapshot.checkedAt)}</span>
          <small>{coverageState.snapshot.frames.filter(frame => frame.file).length} published images · missing images remain gaps</small>
        </div>}
        {global && pressure.snapshot && <div className="awc-product-status">
          <strong>GFS global pressure</strong><span>Source checked {formatTimestamp(pressure.snapshot.checkedAt)}</span>
          <small>Through {formatTimestamp(pressure.snapshot.frames.at(-1)!.validTime)} · only viewed frames are saved for offline use</small>
        </div>}
        <a href="https://www.ncei.noaa.gov/products/weather-climate-models/global-forecast" target="_blank" rel="noreferrer">NOAA Global Forecast System</a>
        <a href="https://aviationweather.gov/gfa/help/" target="_blank" rel="noreferrer">AWC weather coverage guide</a>
        <a href="https://www.wpc.ncep.noaa.gov/html/sfc2.shtml" target="_blank" rel="noreferrer">NOAA / Weather Prediction Center</a>
      </details>
    </>}
  </div>;
}

export function SurfaceDetails({ feature, controller }: { feature: SurfaceFeature; controller: WeatherController }) {
  const selection = controller.surfaceSelection();
  const unknown = feature.sourceProperties.type === 15 && feature.sourceProperties.code === 'unk';
  const title = unknown ? 'Unclassified NOAA symbol' : SURFACE_LABELS[feature.kind];
  return <article className="awc-advisory-card" aria-label={title}>
    <h3>{title}</h3>
    {unknown ? <p>NOAA supplies code “unk” at this location without a weather classification.</p>
      : 'text' in feature && <p>{feature.text}{isSurfacePressureLabel(feature) ? ' hPa' : ''}</p>}
    {'phase' in feature && feature.phase !== 'normal' && <p>{feature.phase === 'forming' ? 'Frontogenesis (forming)' : 'Frontolysis (weakening)'}</p>}
    <p>{selection.product === 'analysis' ? 'WPC surface analysis' : 'WPC surface forecast'}</p>
    {selection.frame && <p>Valid {formatTimestamp(selection.frame.validTime)}</p>}
    {selection.frame && <p className="awc-advisory-freshness">Reference cycle {formatTimestamp(selection.frame.referenceTime)}</p>}
    <details className="ui-disclosure ui-disclosure--compact awc-bulletin"><summary>Source properties</summary><pre>{JSON.stringify(feature.sourceProperties, null, 2)}</pre></details>
  </article>;
}
