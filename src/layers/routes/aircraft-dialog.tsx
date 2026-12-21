import { useEffect, useId, useRef, useState } from 'react';
import { isAircraftPerformance, MAX_FUEL_FLOW_GPH, type AircraftPerformance } from '@zlayer/domain';
import { SpeedUnitSelect, verticalFields, verticalPerformance, type SpeedUnit } from './airspeed';
import { useModalDialog } from '../../core/ui/use-modal-dialog';
import { AIRCRAFT_CHANGED, AIRCRAFT_KEY, readAircraft, saveAircraft } from './aircraft-storage';
import '../../core/ui/confirmation-dialog.css';

const fieldsFor = (p?: AircraftPerformance) => ({
  name: p?.name ?? '', cruise: String(p?.cruiseTasKt ?? p?.cruiseIasKt ?? ''),
  cruiseUnit: (p?.cruiseIasKt === undefined ? 'KTAS' : 'KIAS') as SpeedUnit, fuel: String(p?.cruiseFuelGph ?? ''),
  climb: verticalFields(p?.climb.cruise), descent: verticalFields(p?.descent), vy: verticalFields(p?.climb.vy), vx: verticalFields(p?.climb.vx),
});
const entered = ({ speed, rate, fuel }: ReturnType<typeof verticalFields>) => !!(speed || rate || fuel);

export function AircraftDialog({ aircraft, onUse, onClose }: {
  aircraft: AircraftPerformance | undefined; onUse(aircraft: AircraftPerformance): void; onClose(): void;
}) {
  const name = useRef<HTMLInputElement>(null), dialog = useModalDialog(true, name), id = useId();
  const [library, setLibrary] = useState<AircraftPerformance[]>([]), [error, setError] = useState('');
  const [source, setSource] = useState<'snapshot' | AircraftPerformance | undefined>(aircraft && 'snapshot');
  const [fields, setFields] = useState(() => fieldsFor(aircraft));
  const snapshot = source === 'snapshot', expected = snapshot ? aircraft : source;
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const refresh = () => { try { setLibrary(readAircraft()); } catch (error) { setError(String(error instanceof Error ? error.message : error)); } };
    refresh();
    const storage = (event: StorageEvent) => { if (event.key === AIRCRAFT_KEY || event.key === null) refresh(); };
    window.addEventListener('storage', storage); window.addEventListener(AIRCRAFT_CHANGED, refresh);
    return () => { window.removeEventListener('storage', storage); window.removeEventListener(AIRCRAFT_CHANGED, refresh); };
  }, []);
  const choose = (value?: typeof source) => {
    setSource(value);
    setFields(fieldsFor(value === 'snapshot' ? aircraft : value));
    setError('');
  };
  // A stored route owns its performance snapshot even when a library entry
  // with the same ID has since changed or disappeared.
  const saved = library.find(item => item.id === expected?.id);
  const matches = !!saved && JSON.stringify(saved) === JSON.stringify(expected);
  const copySnapshot = snapshot && !!saved && !matches;
  const selected = !expected ? 'new' : snapshot ? 'snapshot' : matches ? `saved:${expected.id}` : 'changed';
  const mutate = async (next: AircraftPerformance | undefined) => {
    setBusy(true); setError('');
    try {
      await saveAircraft(next, snapshot && !matches ? undefined : expected);
      if (next) { onUse(next); onClose(); } else choose();
    } catch (error) { setError(error instanceof Error ? error.message : 'Could not save aircraft.'); }
    finally { setBusy(false); }
  };
  const submit = () => {
    const next: AircraftPerformance = { id: expected && !copySnapshot ? expected.id : crypto.randomUUID(), name: fields.name.trim(),
      ...(fields.cruiseUnit === 'KTAS' ? { cruiseTasKt: Number(fields.cruise) } : { cruiseIasKt: Number(fields.cruise) }),
      ...(fields.fuel === '' ? {} : { cruiseFuelGph: Number(fields.fuel) }),
      climb: { cruise: verticalPerformance(fields.climb), ...(entered(fields.vy) ? { vy: verticalPerformance(fields.vy) } : {}),
        ...(entered(fields.vx) ? { vx: verticalPerformance(fields.vx) } : {}) }, descent: verticalPerformance(fields.descent) };
    if (!isAircraftPerformance(next)) { setError(`Complete each speed and rate pair, or leave the optional row empty. Fuel flow must be 0–${MAX_FUEL_FLOW_GPH.toLocaleString('en-US')} US gal/h or blank.`); return; }
    void mutate(next);
  };
  return <dialog ref={dialog} className="confirmation-dialog route-profile-dialog aircraft-dialog" aria-labelledby={`${id}-title`}
    onKeyDown={event => event.stopPropagation()} onPointerDown={event => event.stopPropagation()}
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <form onSubmit={event => { event.preventDefault(); event.stopPropagation(); submit(); }}>
      <h2 id={`${id}-title`}>Aircraft Performance</h2>
      <div className="profile-dialog-body panel-scroll">
        <div className="aircraft-library">
          <select className="ui-input ui-input--compact" aria-label="Saved aircraft" disabled={busy}
            value={selected} onChange={event => {
              const value = event.target.value;
              choose(value === 'snapshot' ? value : library.find(item => `saved:${item.id}` === value));
            }}>
            {!expected && <option value="new">New aircraft</option>}
            {aircraft && <option value="snapshot">Route aircraft snapshot</option>}
            {selected === 'changed' && <option value="changed" disabled>Saved aircraft changed</option>}
            {library.map(item => <option key={item.id} value={`saved:${item.id}`}>{item.name}</option>)}
          </select>
          <button type="button" className="ui-button ui-button--compact" disabled={busy} onClick={() => choose()}>New</button>
          <button type="button" className="ui-button ui-button--compact" disabled={busy || !expected}
            onClick={() => { setSource(undefined); setFields({ ...fields, name: `${fields.name} copy`.slice(0, 80) }); setError(''); }}>Duplicate</button>
        </div>
        {copySnapshot && <p className="route-profile-help">The saved aircraft differs from this route. Saving creates a copy.</p>}
        <label>Profile Name<input ref={name} className="ui-input ui-input--compact" required maxLength={80} value={fields.name}
          disabled={busy} onChange={event => setFields({ ...fields, name: event.target.value })} placeholder="Name or registration" /></label>
        <div className="aircraft-performance-grid">
          <span>Phase</span><span>Speed</span><span>Unit</span><span>Rate <small>ft/min</small></span><span>Fuel <small>GPH</small></span>
          <div className="aircraft-performance-row">
            <span>Cruise speed</span>
            <input className="ui-input ui-input--compact" aria-label={`Cruise speed ${fields.cruiseUnit}`} type="number" min={20} max={500} step="any" required
              value={fields.cruise} disabled={busy} onChange={event => setFields({ ...fields, cruise: event.target.value })} />
            <SpeedUnitSelect phase="Cruise" unit={fields.cruiseUnit} disabled={busy} onChange={cruiseUnit => setFields({ ...fields, cruiseUnit })} />
            <span className="aircraft-no-rate" aria-label="Cruise has no vertical rate">—</span>
            <input className="ui-input ui-input--compact" aria-label="Cruise fuel flow GPH" type="number" min={0} max={MAX_FUEL_FLOW_GPH} step="any"
              value={fields.fuel} disabled={busy} onChange={event => setFields({ ...fields, fuel: event.target.value })} />
          </div>
          {(['climb', 'descent', 'vy', 'vx'] as const).map(key => {
            const label = { climb: 'Cruise climb', descent: 'Descent', vy: 'Vy', vx: 'Vx' }[key];
            const phase = fields[key], optional = key === 'vy' || key === 'vx';
            const update = (change: Partial<typeof phase>) => setFields({ ...fields, [key]: { ...phase, ...change } });
            return <div className="aircraft-performance-row" key={key}>
              <span>{label}{optional && <small> · optional</small>}</span>
              <input className="ui-input ui-input--compact" type="number" min={20} max={400} step="any" required={!optional || entered(phase)}
                aria-label={`${label} speed ${phase.unit}`} disabled={busy} value={phase.speed} onChange={event => update({ speed: event.target.value })} />
              <SpeedUnitSelect phase={label} unit={phase.unit} disabled={busy} onChange={unit => update({ unit })} />
              <input className="ui-input ui-input--compact" type="number" min={50} max={6000} step="any" required={!optional || entered(phase)}
                aria-label={`${label} rate ft/min`} disabled={busy} value={phase.rate} onChange={event => update({ rate: event.target.value })} />
              <input className="ui-input ui-input--compact" aria-label={`${label} fuel flow GPH`} type="number" min={0} max={MAX_FUEL_FLOW_GPH} step="any"
                placeholder={fields.fuel === '' ? '—' : fields.fuel} title="Blank uses cruise fuel flow" disabled={busy} value={phase.fuel}
                onChange={event => update({ fuel: event.target.value })} />
            </div>;
          })}
        </div>
        <p className="route-profile-help">Changing the speed unit keeps the number you entered. Blank fuel fields use cruise fuel flow in US gal/h. All fuel fields are optional.</p>
        <details className="ui-disclosure ui-disclosure--compact"><summary>Performance assumptions</summary>
          <p className="route-profile-help">KIAS is indicated airspeed. NavLog estimates true airspeed at each altitude using ISA. KTAS holds true airspeed constant. Enter representative rates for your planned conditions. Rates stay constant. Available forecast winds adjust the path, time and fuel. Missing winds use still air.</p>
        </details>
      </div>
      {error && <p role="alert" className="route-profile-error">{error}</p>}
      <div className="profile-dialog-actions">
        {matches && <button type="button" className="ui-button ui-button--compact ui-button--danger aircraft-delete"
          aria-label="Delete saved aircraft" disabled={busy} onClick={() => void mutate(undefined)}>Delete</button>}
        <button className="ui-button ui-button--compact" type="button" disabled={busy} onClick={onClose}>Cancel</button>
        <button className="ui-button ui-button--compact ui-button--primary" type="submit" disabled={busy}>{busy ? 'Saving…' : copySnapshot ? 'Save copy & use' : 'Save & use'}</button>
      </div>
    </form>
  </dialog>;
}
