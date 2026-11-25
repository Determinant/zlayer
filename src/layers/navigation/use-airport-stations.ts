import { useEffect, useMemo, useState } from 'react';
import { AIRPORT_STATIONS_REFRESH_MS, type AirportStations } from '@zlayer/contracts';
import { OnDemandRefresh } from '../../core/layers/on-demand-refresh';
import { AirportStationClient, stationAirports } from './airport-stations';

export type AirportStationState = { snapshot?: AirportStations; loading: boolean; error?: string };
const empty: AirportStationState = { loading: false };

/** Independent reference discovery must never hold up FAA data or map startup.
 * One catalog serves map/search; observation demand remains viewport-driven. */
export function useAirportStations(enabled: boolean) {
  const [state, setState] = useState<AirportStationState>(empty);
  useEffect(() => {
    if (!enabled) { setState(empty); return; }
    const client = new AirportStationClient(), saved = client.restore();
    setState(saved ? { snapshot: saved, loading: false } : empty);
    const refresh = new OnDemandRefresh({ intervalMs: AIRPORT_STATIONS_REFRESH_MS, retryIntervalMs: 60_000, debounceMs: 0,
      async refresh(_ids, signal) {
        const snapshot = await client.refresh(signal);
        signal.throwIfAborted();
        setState({ snapshot, loading: false });
        return Math.max(60_000, Math.min(AIRPORT_STATIONS_REFRESH_MS, snapshot.checkedAt + AIRPORT_STATIONS_REFRESH_MS - Date.now()));
      },
      onState: loading => setState(current => current.loading === loading ? current : { ...current, loading }),
      onError: error => setState(current => ({ ...current, error: error instanceof Error ? error.message : 'Global airport stations unavailable' })),
    });
    const demand = () => refresh.setDemand(['stations'], navigator.onLine !== false && document.visibilityState !== 'hidden');
    demand();
    document.addEventListener('visibilitychange', demand);
    window.addEventListener('online', demand); window.addEventListener('offline', demand);
    return () => {
      refresh.destroy(); document.removeEventListener('visibilitychange', demand);
      window.removeEventListener('online', demand); window.removeEventListener('offline', demand);
    };
  }, [enabled]);
  const collection = useMemo(() => enabled && state.snapshot ? stationAirports(state.snapshot) : undefined, [enabled, state.snapshot]);
  return useMemo(() => ({ ...state, collection }), [state, collection]);
}
