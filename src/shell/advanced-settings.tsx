import { useState, useSyncExternalStore } from 'react';
import { xplaneStatus } from '../core/format/xplane';
import type { GpsController } from '../core/gps/service';
import { ResetSettings } from './reset-settings';

function PositionSettings({ gps }: { gps: GpsController }) {
  const source = useSyncExternalStore(gps.subscribe, () => gps.getSnapshot().source);
  const state = useSyncExternalStore(gps.subscribe, () => gps.getSnapshot().state);
  return <fieldset className="settings-appearance position-source">
    <legend>Position source</legend>
    <div className="appearance-options">
      {(['device', 'xplane'] as const).map(value => <label key={value}>
        <input type="radio" name="position-source" value={value} checked={source === value}
          onChange={() => gps.setSource(value)} />
        <span>{value === 'device' ? 'Device GPS' : 'X-Plane (localhost)'}</span>
      </label>)}
    </div>
    {source === 'xplane' && <>
      <p role="status"><strong>{xplaneStatus(state)}</strong></p>
      {state === 'unavailable' && <p>Check the bridge and allow local network access in your browser.</p>}
      <p>Run <code>npm run bridge</code> on this computer and send X-Plane mapping data to <code>127.0.0.1:49002</code>.
        {' '}For broadcast, use <code>npm run bridge -- --broadcast</code>.</p>
      <p>For Loupe Flightdeck, use <code>npm run bridge -- --gdl90</code>. AHRS shows simulator attitude
        without device calibration. A red cross marks missing attitude.</p>
    </>}
  </fieldset>;
}

export function AdvancedSettings({ gps }: { gps: GpsController }) {
  const [open, setOpen] = useState(false);
  return <details className="ui-disclosure reset-settings" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><h3>Advanced</h3></summary>
    {open && <>
      <PositionSettings gps={gps} />
      <ResetSettings />
    </>}
  </details>;
}
