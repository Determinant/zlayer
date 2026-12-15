import { useEffect, useId, useRef, useState } from 'react';
import { isAircraftPerformance, MAX_FUEL_FLOW_GPH, type AircraftPerformance, type VerticalPerformance } from '@zlayer/domain';
import { useModalDialog } from '../../core/ui/use-modal-dialog';
import { AIRCRAFT_CHANGED, AIRCRAFT_KEY, readAircraft, saveAircraft } from './aircraft-storage';
import '../../core/ui/confirmation-dialog.css';

type PhaseFields = [string, string, string];
type Fields = { name: string; cruise: string; fuel: string; climb: PhaseFields; descent: PhaseFields; vy: PhaseFields; vx: PhaseFields };
const phaseFields = (p?: VerticalPerformance): PhaseFields => [p ? String(p.iasKt) : '', p ? String(p.rateFpm) : '', p?.fuelGph === undefined ? '' : String(p.fuelGph)];
const fieldsFor = (p?: AircraftPerformance): Fields => ({ name: p?.name ?? '', cruise: p ? String(p.cruiseTasKt) : '',
  fuel: p?.cruiseFuelGph === undefined ? '' : String(p.cruiseFuelGph),
  climb: phaseFields(p?.climb.cruise), descent: phaseFields(p?.descent), vy: phaseFields(p?.climb.vy), vx: phaseFields(p?.climb.vx) });

export function AircraftDialog({ aircraft, onUse, onClose }: {
  aircraft: AircraftPerformance | undefined; onUse(aircraft: AircraftPerformance): void; onClose(): void;
}) {
  const name = useRef<HTMLInputElement>(null), dialog = useModalDialog(true, name), id = useId();
  const [library, setLibrary] = useState<AircraftPerformance[]>([]), [error, setError] = useState('');
  const [expected, setExpected] = useState(aircraft), [fields, setFields] = useState(() => fieldsFor(aircraft));
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const refresh = () => { try { setLibrary(readAircraft()); } catch (error) { setError(String(error instanceof Error ? error.message : error)); } };
    refresh();
    const storage = (event: StorageEvent) => { if (event.key === AIRCRAFT_KEY || event.key === null) refresh(); };
    window.addEventListener('storage', storage); window.addEventListener(AIRCRAFT_CHANGED, refresh);
    return () => { window.removeEventListener('storage', storage); window.removeEventListener(AIRCRAFT_CHANGED, refresh); };
  }, []);
  const choose = (value?: AircraftPerformance) => { setExpected(value); setFields(fieldsFor(value)); setError(''); };
  const mutate = async (next: AircraftPerformance | undefined) => {
    setBusy(true); setError('');
    try {
      // A route retains a snapshot even after its library entry has been deleted.
      const saved = library.find(item => item.id === expected?.id);
      await saveAircraft(next, saved ? expected : undefined);
      if (next) { onUse(next); onClose(); } else choose();
    } catch (error) { setError(error instanceof Error ? error.message : 'Could not save aircraft.'); }
    finally { setBusy(false); }
  };
  const submit = () => {
    const performance = (values: PhaseFields): VerticalPerformance => ({ iasKt: Number(values[0]), rateFpm: Number(values[1]),
      ...(values[2] === '' ? {} : { fuelGph: Number(values[2]) }) });
    const next: AircraftPerformance = { id: expected?.id ?? crypto.randomUUID(), name: fields.name.trim(), cruiseTasKt: Number(fields.cruise),
      ...(fields.fuel === '' ? {} : { cruiseFuelGph: Number(fields.fuel) }),
      climb: { cruise: performance(fields.climb), ...(fields.vy.some(Boolean) ? { vy: performance(fields.vy) } : {}),
        ...(fields.vx.some(Boolean) ? { vx: performance(fields.vx) } : {}) }, descent: performance(fields.descent) };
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
          <select className="ui-input ui-input--slim" aria-label="Saved aircraft" disabled={busy}
            value={library.some(item => item.id === expected?.id) ? expected!.id : ''}
            onChange={event => choose(library.find(item => item.id === event.target.value))}>
            <option value="">{expected ? 'Route aircraft snapshot' : 'New aircraft'}</option>
            {library.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
          <button type="button" className="ui-button ui-button--slim" disabled={busy} onClick={() => choose()}>New</button>
          <button type="button" className="ui-button ui-button--slim" disabled={busy || !expected}
            onClick={() => { setExpected(undefined); setFields({ ...fields, name: `${fields.name} copy`.slice(0, 80) }); setError(''); }}>Duplicate</button>
        </div>
        <label>Profile Name<input ref={name} className="ui-input ui-input--slim" required maxLength={80} value={fields.name}
          disabled={busy} onChange={event => setFields({ ...fields, name: event.target.value })} placeholder="Name or registration" /></label>
        <div className="aircraft-performance-grid">
          <span>Phase</span><span>Speed</span><span>Rate <small>ft/min</small></span><span>Fuel <small>GPH</small></span>
          <div className="aircraft-performance-row">
            <span>Cruise speed <small>KTAS</small></span>
            <input className="ui-input ui-input--slim" aria-label="Cruise speed KTAS" type="number" min={20} max={500} step="any" required
              value={fields.cruise} disabled={busy} onChange={event => setFields({ ...fields, cruise: event.target.value })} />
            <span className="aircraft-no-rate" aria-label="Cruise has no vertical rate">—</span>
            <input className="ui-input ui-input--slim" aria-label="Cruise fuel flow GPH" type="number" min={0} max={MAX_FUEL_FLOW_GPH} step="any"
              value={fields.fuel} disabled={busy} onChange={event => setFields({ ...fields, fuel: event.target.value })} />
          </div>
          {(['climb', 'descent', 'vy', 'vx'] as const).map(key => {
            const label = { climb: 'Cruise climb', descent: 'Descent', vy: 'Vy · optional', vx: 'Vx · optional' }[key];
            return <div className="aircraft-performance-row" key={key}>
              <span>{label} <small>KIAS</small></span>{fields[key].slice(0, 2).map((value, index) => <input key={index} className="ui-input ui-input--slim"
                type="number" min={index ? 50 : 20} max={index ? 6000 : 400} step="any" required={key === 'climb' || key === 'descent' || fields[key].some(Boolean)}
                aria-label={`${label.split(' ·')[0]} ${index ? 'rate ft/min' : 'speed KIAS'}`} disabled={busy} value={value}
                onChange={event => setFields({ ...fields, [key]: fields[key].map((v, i) => i === index ? event.target.value : v) })} />)}
              <input className="ui-input ui-input--slim" aria-label={`${label.split(' ·')[0]} fuel flow GPH`} type="number" min={0} max={MAX_FUEL_FLOW_GPH} step="any"
                placeholder={fields.fuel === '' ? '—' : fields.fuel} title="Blank uses cruise fuel flow" disabled={busy} value={fields[key][2]}
                onChange={event => setFields({ ...fields, [key]: [fields[key][0], fields[key][1], event.target.value] })} />
            </div>;
          })}
        </div>
        <p className="route-profile-help">Fuel is US gal/h. Cruise is the default; blank phase fuel fields use cruise fuel flow. All fuel fields are optional.</p>
        <details className="ui-disclosure ui-disclosure--slim"><summary>Performance assumptions</summary>
          <p className="route-profile-help">Enter representative rates for your planned conditions. The profile uses constant rates and an ISA airspeed estimate at each altitude. Available forecast winds adjust the path, time and fuel; missing winds use still air.</p>
        </details>
      </div>
      {error && <p role="alert" className="route-profile-error">{error}</p>}
      <div className="profile-dialog-actions">
        {library.some(item => item.id === expected?.id) && <button type="button" className="ui-button ui-button--slim ui-button--danger aircraft-delete"
          aria-label="Delete saved aircraft" disabled={busy} onClick={() => void mutate(undefined)}>Delete</button>}
        <button className="ui-button ui-button--slim" type="button" disabled={busy} onClick={onClose}>Cancel</button>
        <button className="ui-button ui-button--slim ui-button--primary" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save & use'}</button>
      </div>
    </form>
  </dialog>;
}
