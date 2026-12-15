import { useId, useRef, useState } from 'react';
import { isVerticalPerformance, profileAltitudeValid, type AircraftPerformance, type ClimbMode, type ClimbOverride,
  type CrossingAltitude, type LegProfileOverride, type ProfileLeg, type RouteWaypoint } from '@zlayer/domain';
import { useModalDialog } from '../../core/ui/use-modal-dialog';
import '../../core/ui/confirmation-dialog.css';

export function AltitudeDialog({ point, leg, crossing, legOverride, aircraft, defaultCruiseAltitudeFt, onSave, onClose }: {
  point: RouteWaypoint; leg: ProfileLeg | undefined; crossing: CrossingAltitude | undefined; legOverride: LegProfileOverride | undefined;
  aircraft: AircraftPerformance | undefined; defaultCruiseAltitudeFt: number;
  onSave(crossing: Omit<CrossingAltitude, 'point'> | undefined, leg: Omit<LegProfileOverride, 'from' | 'to'> | undefined): void; onClose(): void;
}) {
  const focus = useRef<HTMLInputElement>(null), dialog = useModalDialog(true, focus), id = useId();
  const [altitude, setAltitude] = useState(crossing ? String(crossing.altitudeFt) : '');
  const [relation, setRelation] = useState<CrossingAltitude['relation']>(crossing?.relation ?? 'at');
  const [cruise, setCruise] = useState(legOverride?.altitudeFt === undefined ? '' : String(legOverride.altitudeFt));
  const [minimum, setMinimum] = useState(legOverride?.minimumAltitudeFt === undefined ? '' : String(legOverride.minimumAltitudeFt));
  const [mode, setMode] = useState<Exclude<ClimbMode, 'cruise'> | 'default' | 'custom'>(
    legOverride?.climb?.mode === 'cruise' ? 'default' : legOverride?.climb?.mode ?? 'default');
  const initial = legOverride?.climb?.mode === 'custom' ? legOverride.climb.performance : aircraft?.climb[legOverride?.climb?.mode ?? 'cruise'];
  const [speed, setSpeed] = useState(initial ? String(initial.iasKt) : ''), [rate, setRate] = useState(initial ? String(initial.rateFpm) : '');
  const performance = mode === 'custom' ? {
    ...(legOverride?.climb?.mode === 'custom' ? legOverride.climb.performance : {}),
    iasKt: Number(speed), rateFpm: Number(rate),
  } : aircraft?.climb[mode === 'default' ? 'cruise' : mode];
  return <dialog ref={dialog} className="confirmation-dialog route-profile-dialog" aria-labelledby={`${id}-title`}
    onPointerDown={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <form onSubmit={event => {
      event.preventDefault(); event.stopPropagation();
      if ([altitude, cruise, minimum].some(value => value !== '' && !profileAltitudeValid(Number(value)))) return;
      if (mode === 'custom' && !isVerticalPerformance(performance)) return;
      const climb: ClimbOverride | undefined = mode === 'default' ? undefined : mode === 'custom' ? { mode, performance: performance! } : { mode };
      onSave(altitude === '' ? undefined : { relation, altitudeFt: Number(altitude) }, cruise === '' && minimum === '' && !climb ? undefined
        : { ...(cruise === '' ? {} : { altitudeFt: Number(cruise) }),
          ...(minimum === '' ? {} : { minimumAltitudeFt: Number(minimum) }), ...(climb ? { climb } : {}) }); onClose();
    }}>
      <div className="profile-dialog-heading"><h2 id={`${id}-title`}>{point.ident} altitude</h2><small>ft MSL</small></div>
      <div className="profile-dialog-body panel-scroll">
        <label>Cross {point.ident}<div className="crossing-fields">
          <select className="ui-input ui-input--slim" aria-label="Crossing condition" value={relation}
            onChange={event => setRelation(event.target.value as CrossingAltitude['relation'])}>
            <option value="at">At</option><option value="above">At or above</option><option value="below">At or below</option>
          </select>
          <input ref={focus} className="ui-input ui-input--slim" aria-label="Crossing altitude ft MSL" type="number" min={-1500} max={18000}
            step="any" placeholder="Automatic" value={altitude} onChange={event => setAltitude(event.target.value)} />
        </div></label>
        {leg && <label>{leg.from.ident} → {leg.to.ident} cruise target
          <input className="ui-input ui-input--slim" type="number" min={-1500} max={18000} step="any"
            aria-label="Incoming leg cruise altitude ft MSL" placeholder={`Default · ${defaultCruiseAltitudeFt.toLocaleString('en-US')}`}
            value={cruise} onChange={event => setCruise(event.target.value)} />
        </label>}
        {leg && <label>{leg.from.ident} → {leg.to.ident} minimum altitude
          <input className="ui-input ui-input--slim" type="number" min={-1500} max={18000} step="any"
            aria-label="Incoming leg minimum altitude ft MSL" placeholder="No minimum"
            value={minimum} onChange={event => setMinimum(event.target.value)} />
        </label>}
        {leg && <div className="profile-leg-climb">
          <label>Leg climb<select className="ui-input ui-input--slim" aria-label="Incoming leg climb performance" value={mode}
            onChange={event => {
              const next = event.target.value as typeof mode;
              if (next === 'custom' && performance) { setSpeed(String(performance.iasKt)); setRate(String(performance.rateFpm)); }
              setMode(next);
            }}>
            <option value="default">Default · Cruise climb</option>
            <option value="vy" disabled={!aircraft?.climb.vy}>Vy{!aircraft?.climb.vy ? ' · not configured' : ''}</option>
            <option value="vx" disabled={!aircraft?.climb.vx}>Vx{!aircraft?.climb.vx ? ' · not configured' : ''}</option>
            <option value="custom">Custom</option>
          </select></label>
          {mode === 'custom' ? <div className="crossing-fields">
            <label>Speed · KIAS<input className="ui-input ui-input--slim" type="number" min={20} max={400} step="any" required
              aria-label="Leg climb speed KIAS" value={speed} onChange={event => setSpeed(event.target.value)} /></label>
            <label>Rate · ft/min<input className="ui-input ui-input--slim" type="number" min={50} max={6000} step="any" required
              aria-label="Leg climb rate ft/min" value={rate} onChange={event => setRate(event.target.value)} /></label>
          </div> : performance && <small>{performance.iasKt} KIAS · {performance.rateFpm} ft/min</small>}
        </div>}
        <p className="route-profile-help">Blank = automatic. Crossing applies at this fix. The cruise target guides the incoming leg; its minimum applies throughout, including both endpoints. Custom performance stays with this route.</p>
        {leg?.issue && <p className="route-profile-help navlog-warning" role="status">{leg.issue}</p>}
      </div>
      <div className="profile-dialog-actions">
        <button type="button" className="ui-button ui-button--slim ui-button--quiet profile-reset" onClick={() => { onSave(undefined, undefined); onClose(); }}>Reset</button>
        <button type="button" className="ui-button ui-button--slim" onClick={onClose}>Cancel</button>
        <button type="submit" className="ui-button ui-button--slim ui-button--primary">Apply</button>
      </div>
    </form>
  </dialog>;
}
