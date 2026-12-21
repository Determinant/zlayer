import { useEffect, useId, useState } from 'react';
import { formatTimestampPair } from '../../core/format/time';
import { useModalDialog } from '../../core/ui/use-modal-dialog';
import '../../core/ui/confirmation-dialog.css';
import type { DepartureSelection } from './use-route-flight';

type Clock = 'Local' | 'UTC';

export function formatPlanMinute(instant: number, clock: Clock = 'UTC') {
  const offset = clock === 'Local' ? new Date(instant).getTimezoneOffset() : 0;
  return new Date(instant - offset * 60_000).toISOString().slice(0, 16).replace('T', ' ');
}

function departureFields(instant: number, clock: Clock) {
  const value = formatPlanMinute(instant, clock);
  return { clock, date: value.slice(0, 10), time: value.slice(11), offset: new Date(instant).getTimezoneOffset() };
}

function departureInstant({ clock, date, time, offset }: ReturnType<typeof departureFields>) {
  const iso = `${date}T${time}:00`;
  const utc = Date.parse(iso + 'Z');
  if (!Number.isFinite(utc) || formatPlanMinute(utc) !== `${date} ${time}`) return NaN;
  if (clock === 'UTC') return utc;
  // Retain the selected occurrence of a repeated hour when switching clocks or editing minutes.
  const candidate = utc + offset * 60_000;
  if (new Date(candidate).getTimezoneOffset() === offset) return candidate;
  // The chosen date may use a different offset. Reject times skipped by a clock change.
  const local = Date.parse(iso);
  return Number.isFinite(local) && formatPlanMinute(local, 'Local') === `${date} ${time}` ? local : NaN;
}

export function NavLogDeparture({ selection, active }: { selection: DepartureSelection | undefined; active: boolean }) {
  const help = useId(), selected = selection?.time ?? null;
  const [now, setNow] = useState(Date.now);
  const [picker, setPicker] = useState<number>();
  useEffect(() => { if (!active || !selection) setPicker(undefined); }, [active, !!selection]);
  useEffect(() => {
    if (!active || !selection || selected !== null) return;
    let timer: ReturnType<typeof setTimeout>;
    const update = () => {
      clearTimeout(timer);
      if (document.visibilityState === 'hidden') return;
      const now = Date.now(); setNow(now);
      timer = setTimeout(update, 60000 - now % 60000);
    };
    document.addEventListener('visibilitychange', update); window.addEventListener('focus', update); update();
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', update); window.removeEventListener('focus', update); };
  }, [active, selected, !!selection]);
  const value = formatPlanMinute(selected ?? now);
  return <>
    <div className="profile-departure">
      <span>ETD</span>
      <button type="button" className="ui-button ui-button--compact" disabled={!selection}
        aria-label={`Estimated departure time UTC ${value}`} aria-describedby={help} aria-haspopup="dialog"
        onClick={() => setPicker(selected ?? Date.now())}>{value}</button>
      <small id={help}>{!selection ? 'Enable AWC Weather' : selection.weatherHistory ? 'UTC · Weather history · ETD Now' : 'UTC · Synced with Weather'}</small>
    </div>
    {picker !== undefined && active && selection && <DeparturePicker initial={picker} live={selected === null}
      onClose={() => setPicker(undefined)} onSelect={time => {
        if (time === null) setNow(Date.now());
        selection.select(time);
        setPicker(undefined);
      }} />}
  </>;
}

function DeparturePicker({ initial, live, onSelect, onClose }: {
  initial: number; live: boolean; onSelect(time: number | null): void; onClose(): void;
}) {
  const dialog = useModalDialog(true), title = useId();
  const [draft, setDraft] = useState(() => departureFields(initial, 'Local'));
  const [error, setError] = useState('');
  const instant = departureInstant(draft);
  const changeClock = (clock: Clock) => {
    if (clock === draft.clock) return;
    setDraft(Number.isFinite(instant) ? departureFields(instant, clock) : { ...draft, clock });
    setError('');
  };
  return <dialog ref={dialog} className="confirmation-dialog route-profile-dialog" aria-labelledby={title}
    onPointerDown={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <form noValidate onChange={() => setError('')} onSubmit={event => {
      event.preventDefault(); event.stopPropagation();
      if (!Number.isFinite(instant)) {
        setError(draft.date && draft.time && draft.clock === 'Local'
          ? 'This local time does not exist. Choose another time.' : 'Choose a valid date and time.');
      } else if (instant < Date.now()) {
        setError('ETD cannot be in the past. Use Now or a future time.');
      } else onSelect(instant);
    }}>
      <div className="profile-dialog-heading">
        <h2 id={title} className="ui-panel-title">Departure</h2>
        <div role="group" aria-label="Departure time zone" className="ui-tabs">
          {(['Local', 'UTC'] as const).map(clock => <button key={clock} type="button"
            className="ui-button ui-button--compact" aria-pressed={draft.clock === clock}
            onClick={() => changeClock(clock)}>{clock}</button>)}
        </div>
      </div>
      <div key={draft.clock} className="profile-dialog-body panel-scroll">
        <label>Date<input type="date" className="ui-input ui-input--compact" required
          min={formatPlanMinute(Date.now(), draft.clock).slice(0, 10)} defaultValue={draft.date}
          onChange={event => setDraft({ ...draft, date: event.target.value })} /></label>
        <label>Time<input type="time" className="ui-input ui-input--compact" required
          defaultValue={draft.time} onChange={event => setDraft({ ...draft, time: event.target.value })} /></label>
        <output className="ui-meta">{formatTimestampPair(instant, { primary: draft.clock === 'Local' ? 'local' : 'zulu' })}</output>
      </div>
      {error && <p className="route-profile-error" role="alert">{error}</p>}
      <div className="profile-dialog-actions">
        <button type="button" className="ui-button ui-button--compact profile-reset" aria-label="Set departure to Now"
          aria-pressed={live} onClick={() => onSelect(null)}>Now</button>
        <button type="button" className="ui-button ui-button--compact" onClick={onClose}>Cancel</button>
        <button type="submit" className="ui-button ui-button--compact ui-button--primary">Apply</button>
      </div>
    </form>
  </dialog>;
}
