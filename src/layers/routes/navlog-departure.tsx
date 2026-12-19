import { useEffect, useId, useState } from 'react';
import type { DepartureSelection } from './use-route-flight';

const inputTime = (time: number) => new Date(time).toISOString().slice(0, 16).replace('T', ' ');
function utcTime(value: string): number {
  const normalized = value.trim().replace('T', ' ');
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(normalized)) return NaN;
  const time = Date.parse(`${normalized.replace(' ', 'T')}:00Z`);
  // Reject normalized-overflow dates (for example February 30), never infer a zone.
  return Number.isFinite(time) && inputTime(time) === normalized ? time : NaN;
}

export function NavLogDeparture({ selection, active }: { selection: DepartureSelection | undefined; active: boolean }) {
  const inputId = useId(), help = useId(), selected = selection?.time ?? null;
  const [now, setNow] = useState(Date.now), [draft, setDraft] = useState<string>(), [error, setError] = useState('');
  useEffect(() => { setDraft(undefined); setError(''); setNow(Date.now()); }, [selected, !!selection]);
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
  const reset = () => { setDraft(undefined); setError(''); setNow(Date.now()); selection?.select(null); };
  const commit = (input: HTMLInputElement) => {
    if (draft === undefined || !selection) return;
    const time = utcTime(input.value);
    if (!Number.isFinite(time)) { setError('Enter a valid UTC time as YYYY-MM-DD HH:mm.'); return; }
    if (time < Date.now()) { setError('ETD cannot be in the past. Use Now or a future time.'); return; }
    selection.select(time); setDraft(undefined); setError('');
  };
  return <div className="profile-departure">
    <label htmlFor={inputId}>ETD</label>
    <input id={inputId} type="text" className="ui-input ui-input--slim" aria-label="Estimated departure time UTC"
      aria-describedby={help} aria-invalid={!!error} disabled={!selection} autoComplete="off" spellCheck={false}
      placeholder="YYYY-MM-DD HH:mm" title="UTC date and 24-hour time: YYYY-MM-DD HH:mm"
      value={draft ?? inputTime(selected ?? now)} onChange={event => { setDraft(event.target.value); setError(''); }}
      onFocus={event => event.currentTarget.select()}
      onBlur={event => commit(event.currentTarget)} onKeyDown={event => {
        if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); }
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setDraft(undefined); setError(''); }
      }} />
    <button type="button" className="ui-button ui-button--quiet ui-button--slim" disabled={!selection}
      aria-label="Set departure to Now" aria-pressed={selected === null} onClick={reset}>Now</button>
    <small id={help}>{!selection ? 'Enable AWC Weather' : selection.weatherHistory ? 'UTC · Weather history · ETD Now' : 'UTC · Synced with Weather'}</small>
    {error && <span className="profile-departure-error" role="alert">{error}</span>}
  </div>;
}
