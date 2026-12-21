import type { GpsState } from '../gps/service';

export function xplaneStatus(state: GpsState): string {
  switch (state) {
    case 'off': return 'Turn on GPS aircraft or open AHRS to connect';
    case 'acquiring': return 'Connecting to local bridge…';
    case 'waiting': return 'Bridge connected · Waiting for X-Plane';
    case 'tracking': return 'Receiving X-Plane position';
    case 'paused': return 'X-Plane paused while app is hidden';
    case 'stale': return 'X-Plane position stale · Last position only';
    case 'insecure': return 'Use HTTPS or localhost to connect';
    case 'unsupported': return 'WebSocket unavailable in this browser';
    case 'denied':
    case 'unavailable': return 'Bridge unavailable · Retrying…';
  }
}
