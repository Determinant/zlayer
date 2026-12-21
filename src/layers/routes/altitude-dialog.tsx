import { useId, useRef, useState } from 'react';
import { defaultAltitudeTiming, isVerticalPerformance, profileAltitudeRange, profileAltitudeValid, PROFILE_MIN_FT, PROFILE_MAX_FT,
  type AircraftPerformance, type ClimbMode, type ClimbOverride, type CrossingAltitude } from '@zlayer/domain';
import { crossingFields, crossingFromFields, type AltitudeRow } from './altitude-edit';
import { SpeedUnitSelect, verticalFields, verticalPerformance } from './airspeed';
import { useModalDialog } from '../../core/ui/use-modal-dialog';
import '../../core/ui/confirmation-dialog.css';

const feet = (value: number) => value.toLocaleString('en-US');

function crossingHint(crossing: Omit<CrossingAltitude, 'point'> | undefined, ground: boolean) {
  if (!crossing) return 'Automatic';
  const ft = feet(crossing.altitudeFt);
  switch (crossing.relation) {
    case 'level': return ground ? `Cross at ${ft} ft` : `Maintain ${ft} ft after crossing`;
    case 'at': return `Cross at ${ft} ft only · saved setting`;
    case 'above': return `Cross at or above ${ft} ft`;
    case 'below': return `Cross at or below ${ft} ft`;
    case 'between': return crossing.maximumAltitudeFt! < crossing.altitudeFt ? 'Max must be at least Min'
      : `Cross between ${ft} and ${feet(crossing.maximumAltitudeFt!)} ft`;
  }
}

export function AltitudeDialog({ row, conflict, aircraft, onSave, onClose }: {
  row: AltitudeRow; conflict: boolean; aircraft: AircraftPerformance | undefined;
  onSave(crossing: Omit<CrossingAltitude, 'point'> | undefined, climb: ClimbOverride | undefined, reset?: boolean): boolean;
  onClose(): void;
}) {
  const { leg, crossing, override: legOverride, planned, position } = row;
  const { point, changeFrom, reachableFt } = position;
  const range = leg && profileAltitudeRange(leg.path);
  const legacy = [legOverride?.altitudeFt, legOverride?.minimumAltitudeFt, legOverride?.maximumAltitudeFt]
    .flatMap((ft, i) => ft === undefined ? [] : [`${['cruise', 'min', 'max'][i]} ${feet(ft)} ft`]);
  const [failed, setFailed] = useState(false);
  const save: typeof onSave = (...edit) => {
    const ok = onSave(...edit);
    if (ok) onClose();
    else setFailed(true);
    return ok;
  };
  const focus = useRef<HTMLInputElement>(null), dialog = useModalDialog(true, focus), id = useId();
  const initialFields = crossingFields(crossing);
  const [min, setMin] = useState(initialFields.min), [max, setMax] = useState(initialFields.max);
  const [linked, setLinked] = useState(min === max);
  const [edited, setEdited] = useState(false);
  const [climbEdited, setClimbEdited] = useState(false);
  const [timing, setTiming] = useState(crossing?.timing);
  const exact = min !== '' && max !== '' && Number(min) === Number(max);
  const origin = exact && changeFrom?.altitudeFt !== Number(min) ? changeFrom : undefined;
  const selectedTiming = timing ?? (origin && defaultAltitudeTiming(origin.altitudeFt, Number(min)));
  const next = edited ? crossingFromFields(min, max, origin ? timing : undefined) : crossing;
  const effective = leg?.climb;
  const [mode, setMode] = useState<Exclude<ClimbMode, 'cruise'> | 'default' | 'custom'>(
    effective?.mode === 'cruise' ? 'default' : effective?.mode ?? 'default');
  const [custom, setCustom] = useState(() => verticalFields(effective?.mode === 'custom' ? effective.performance : undefined));
  const performance = mode === 'custom' ? verticalPerformance(custom) : aircraft?.climb[mode === 'default' ? 'cruise' : mode];
  return <dialog ref={dialog} className="confirmation-dialog route-profile-dialog" aria-labelledby={`${id}-title`}
    onPointerDown={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <form onSubmit={event => {
      event.preventDefault(); event.stopPropagation();
      if ([min, max].some(value => value !== '' && !profileAltitudeValid(Number(value)))) return;
      if (mode === 'custom' && !isVerticalPerformance(performance)) return;
      const climb: ClimbOverride | undefined = !climbEdited ? legOverride?.climb
        : mode === 'custom' ? { mode, performance: performance! } : { mode: mode === 'default' ? 'cruise' : mode };
      save(next, climb);
    }}>
      <div className="profile-dialog-heading"><h2 id={`${id}-title`}>{point.ident} altitude</h2><small>ft MSL</small></div>
      <div className="profile-dialog-body panel-scroll">
        <div className="crossing-fields">
          <label>Min<input ref={focus} className="ui-input ui-input--compact" aria-label="Crossing minimum ft MSL" type="number"
            min={PROFILE_MIN_FT} max={PROFILE_MAX_FT} step="any" placeholder="Auto" value={min} onChange={event => {
              const value = event.target.value;
              setEdited(true); setMin(value);
              if (linked && value) setMax(value);
              if (!value && !max) setLinked(true);
            }} /></label>
          <label>Max<input className="ui-input ui-input--compact" aria-label="Crossing maximum ft MSL" type="number"
            min={min || PROFILE_MIN_FT} max={PROFILE_MAX_FT} step="any" placeholder="Auto" value={max} onChange={event => {
              setEdited(true); setMax(event.target.value); setLinked(!min && !event.target.value);
            }} /></label>
        </div>
        <p className="route-profile-help">{crossingHint(next, !!position.ground)}</p>
        {origin && next?.relation === 'level' && <div className="profile-timing" role="group" aria-label="Altitude change timing">
          {(['start', 'finish'] as const).map(choice => <button key={choice} type="button" aria-pressed={selectedTiming === choice}
            className="ui-button ui-button--compact"
            onClick={() => { setEdited(true); setTiming(choice); }}>
            {choice === 'start' ? 'Start at' : 'Finish at'} <span>{choice === 'start' ? origin.ident : point.ident}</span>
          </button>)}
        </div>}
        {leg && <div className="profile-leg-climb" onChange={() => setClimbEdited(true)}>
          <label><span>Climb · {leg.from.ident} → {leg.to.ident}</span><select className="ui-input ui-input--compact" aria-label="Incoming leg climb performance" value={mode}
            onChange={event => {
              const next = event.target.value as typeof mode;
              if (next === 'custom' && performance) setCustom({ ...verticalFields(performance), fuel: custom.fuel });
              setMode(next);
            }}>
            <option value="default">Cruise</option>
            <option value="vy" disabled={!aircraft?.climb.vy}>Vy{!aircraft?.climb.vy ? ' · not configured' : ''}</option>
            <option value="vx" disabled={!aircraft?.climb.vx}>Vx{!aircraft?.climb.vx ? ' · not configured' : ''}</option>
            <option value="custom">Custom</option>
          </select></label>
          {mode === 'custom' ? <div className="crossing-fields profile-climb-fields">
            <label>Speed<input className="ui-input ui-input--compact" type="number" min={20} max={400} step="any" required
              aria-label={`Leg climb speed ${custom.unit}`} value={custom.speed} onChange={event => setCustom({ ...custom, speed: event.target.value })} /></label>
            <label>Unit<SpeedUnitSelect phase="Leg climb" unit={custom.unit} onChange={unit => setCustom({ ...custom, unit })} /></label>
            <label>Rate · ft/min<input className="ui-input ui-input--compact" type="number" min={50} max={6000} step="any" required
              aria-label="Leg climb rate ft/min" value={custom.rate} onChange={event => setCustom({ ...custom, rate: event.target.value })} /></label>
          </div> : performance && <small>{performance.tasKt ?? performance.iasKt} {performance.tasKt === undefined ? 'KIAS' : 'KTAS'} · {performance.rateFpm} ft/min</small>}
        </div>}
        {legacy.length > 0 && <p className="route-profile-help navlog-warning">Saved leg {legacy.join(' · ')}. Reset clears these settings.</p>}
        {edited || climbEdited ? <p className="route-profile-help">
          {planned === undefined ? 'Apply to recalculate' : `Before edit · ${feet(Math.round(planned))} ft at this fix`}
        </p> : reachableFt !== undefined && leg?.performanceGap ?
          <p className="route-profile-help navlog-warning" role="status">
            Reachable {feet(Math.round(reachableFt))} ft · {feet(Math.round(Math.abs(leg.performanceGap.end.altitudeFt - reachableFt)))} ft {reachableFt < leg.performanceGap.end.altitudeFt ? 'short' : 'high'}
          </p> : <p className="route-profile-help">
            {!aircraft ? 'Select an aircraft to calculate the path.' : planned === undefined ? 'Planned crossing unavailable' :
              <strong>Planned crossing {feet(Math.round(planned))} ft</strong>}
            {range && <> · Leg {feet(Math.round(range.low))}{range.high - range.low >= 1 ? `–${feet(Math.round(range.high))}` : ''} ft</>}
          </p>}
        {!edited && !climbEdited && leg?.issue && reachableFt === undefined &&
          <p className="route-profile-help navlog-warning" role="status">{leg.issue}</p>}
      </div>
      {conflict && <p className="route-profile-error" role="alert">This waypoint or its incoming leg changed. Reopen the altitude editor to review it.</p>}
      {failed && <p className="route-profile-error" role="alert">Cannot save these settings. Check the limits or clear unmatched settings.</p>}
      <div className="profile-dialog-actions">
        <button type="button" className="ui-button ui-button--compact ui-button--quiet profile-reset" disabled={conflict} onClick={() => save(undefined, undefined, true)}>Reset</button>
        <button type="button" className="ui-button ui-button--compact" onClick={onClose}>Cancel</button>
        <button type="submit" disabled={conflict} className="ui-button ui-button--compact ui-button--primary">Apply</button>
      </div>
    </form>
  </dialog>;
}
