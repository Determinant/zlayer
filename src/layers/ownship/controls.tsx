import { useMemo } from 'react';
import { selectLayerStore } from '../../core/layers/store';
import { useLayerSnapshot } from '../../core/layers/use-snapshot';
import type { OwnshipLayer, OwnshipSnapshot } from './layer';
import { GPS_MOTION_ACCURACY_METERS } from '../../core/gps/position';
import { xplaneStatus } from '../../core/format/xplane';
import './styles.css';

export function ownshipSummary({ state, fix, source }: OwnshipSnapshot): string {
  if (source === 'xplane' && state !== 'tracking') return xplaneStatus(state);
  switch (state) {
    case 'off': return 'Current position, ground track & 1 min track vector';
    case 'waiting': return xplaneStatus(state);
    case 'acquiring': return 'Waiting for device location…';
    case 'paused': return 'GPS paused while app is hidden';
    case 'denied': return 'Location denied · Allow location in device / site settings';
    case 'unsupported': return 'Device location is unavailable in this browser';
    case 'insecure': return 'Device location requires HTTPS';
    case 'unavailable': return 'GPS unavailable · Waiting for a fix';
    case 'stale': return 'GPS fix stale · Last position only';
    case 'tracking': {
      if (!fix) return 'Waiting for device location…';
      const accuracy = `±${Math.round(fix.accuracy)} m`;
      if (fix.accuracy > GPS_MOTION_ACCURACY_METERS) return `Low accuracy · ${accuracy} · Track unavailable`;
      const track = fix.track === null ? 'Track unavailable' : `${String(Math.round(fix.track) % 360).padStart(3, '0')}°T`;
      const speed = fix.speed === null ? 'GS unavailable' : `${Math.round(fix.speed * 3600 / 1852)} kt`;
      if (fix.simulatedMslMeters !== undefined) return `${track} · ${speed} · ${Math.round(fix.simulatedMslMeters / .3048)} ft MSL`;
      return `${fix.estimated ? 'Est. ' : ''}${track} · ${speed} · ${accuracy}`;
    }
  }
}

export function OwnshipStatus({ layer, enabled, onToggle }: {
  layer: OwnshipLayer; enabled: boolean; onToggle: () => void;
}) {
  const status = useMemo(() => selectLayerStore(layer, snapshot => ({
    state: snapshot.state, simulated: snapshot.source === 'xplane', summary: ownshipSummary(snapshot),
    canCenter: !!snapshot.fix && snapshot.fix.accuracy <= GPS_MOTION_ACCURACY_METERS,
  })), [layer]);
  const snapshot = useLayerSnapshot(status);
  const live = enabled && snapshot.state === 'tracking';
  const retry = enabled && ['denied', 'unavailable', 'stale'].includes(snapshot.state);
  return <div className={`ui-toolbox ownship-status ${!enabled ? 'is-off' : live ? 'is-live' : ''}`} aria-label="GPS aircraft status">
    <div className="ownship-heading">
      <strong className="ui-toolbox-title" title="Aircraft marks the current GPS position. The blue line shows the 1-minute ground-track trend, curving with turns (up to 90°).">GPS{enabled && snapshot.simulated && ' · SIM'}</strong>
      <button type="button" className="ui-switch ui-switch--compact" role="switch" aria-label="GPS aircraft"
        aria-checked={enabled} onClick={onToggle}>
        <span className="switch" aria-hidden="true"><i /></span>
      </button>
    </div>
    {enabled && <span className="ownship-summary" role="status">{snapshot.summary}</span>}
    {live && <button className="ui-button ui-button--compact" type="button"
      disabled={!snapshot.canCenter} onClick={layer.center}>Center aircraft</button>}
    {retry && <button className="ui-button ui-button--compact" type="button" onClick={layer.retry}>Retry GPS</button>}
  </div>;
}
