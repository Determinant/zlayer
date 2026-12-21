import { useEffect, useEffectEvent, useState, type ComponentType, type ReactNode } from 'react';
import type { GeoPointFeature } from '@zlayer/contracts';
import { featureIdent, preferredWeatherStationId } from '@zlayer/domain';
import { HistoryLink } from './history/dialog';
import { OnDemandRefresh } from '../../core/layers/on-demand-refresh';
import { stationReportLabel, NEARBY_STATION_RADIUS_NM, type NearbyStation, type WeatherReport } from './nearby-stations';

type CachedReport<Report> = { report?: Report; checkedAt?: number; missing?: boolean; error?: string };
export type ReportViewProps<Report> = {
  entry: CachedReport<Report> | undefined; loading: boolean; online: boolean; now: number;
  revision?: string | undefined; active?: boolean;
  historyLink?: ReactNode; source?: ReactNode; emptyMessage?: string | undefined;
};
type StationClient<Report extends WeatherReport> = {
  get(stationId: string): CachedReport<Report> | undefined;
  subscribe?: (listener: () => void) => () => void;
};

/** Each mounted report owns its selection, refresh cadence and cleanup. */
export function StationWeather<Report extends WeatherReport>({ feature, client, active = true, revision, name, stations, stationsLoading = false, stationsError, intervalMs, refreshStations, View }: {
  feature: GeoPointFeature;
  client: StationClient<Report> | undefined;
  active?: boolean;
  revision?: string | undefined;
  name: 'METAR' | 'TAF';
  stations: readonly NearbyStation[];
  stationsLoading?: boolean;
  stationsError?: string | undefined;
  intervalMs: number;
  refreshStations: (stationIds: readonly string[], signal: AbortSignal) => Promise<void> | undefined;
  View: ComponentType<ReportViewProps<Report>>;
}) {
  const id = preferredWeatherStationId(feature);
  const stationId = id && /^[A-Z0-9]{4}$/.test(id) ? id : undefined;
  const [selectedId, setSelectedId] = useState<string>();
  const read = () => new Map(stations.map(station => [station.stationId, client?.get(station.stationId)]));
  const [data, setData] = useState(read);
  // Offline or hidden cards may never start a request. The scheduler owns loading.
  const [loading, setLoading] = useState(false);
  const [online, setOnline] = useState(() => typeof navigator === 'undefined' || navigator.onLine);
  const [now, setNow] = useState(Date.now);
  const update = useEffectEvent(() => {
    if (document.visibilityState !== 'hidden') { setData(read()); setNow(Date.now()); }
  });
  // Manual selection does not restart demand for the fixed station list.
  const onRefresh = useEffectEvent(async (signal: AbortSignal) => {
    if (!client) return;
    await refreshStations(stations.map(station => station.stationId), signal);
    signal.throwIfAborted();
    update();
  });
  useEffect(() => {
    if (!client || !active) return;
    // Reopening offline must also pick up cache changes made while stowed.
    update();
    const unsubscribe = client.subscribe?.(update);
    const refresh = new OnDemandRefresh({
      intervalMs, debounceMs: 0,
      refresh: (_ids, signal) => onRefresh(signal),
      onState(value) { setLoading(value); update(); },
      onError: update,
    });
    let timer: number | undefined;
    const demand = () => {
      window.clearInterval(timer); timer = undefined;
      if (document.visibilityState !== 'hidden') {
        update(); timer = window.setInterval(update, 30_000);
      }
      setOnline(navigator.onLine);
      refresh.setDemand(stations.map(station => station.stationId), navigator.onLine && document.visibilityState !== 'hidden');
    };
    demand();
    document.addEventListener('visibilitychange', demand);
    window.addEventListener('online', demand);
    window.addEventListener('offline', demand);
    return () => {
      unsubscribe?.();
      refresh.destroy();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', demand);
      window.removeEventListener('online', demand);
      window.removeEventListener('offline', demand);
    };
  }, [client, active, intervalMs, stations]);
  const selected = stations.find(station => station.stationId === selectedId) ?? stations[0];
  const nearby = selected && selected.stationId !== stationId;
  const entry = selected ? data.get(selected.stationId) : undefined;
  const busy = loading || stationsLoading;
  const emptyMessage = selected ? !online ? `No saved ${name} for ${selected.stationId} · Offline`
    : entry?.error ? `${name} unavailable for ${selected.stationId} · Refresh failed`
    : `No ${name} available for ${selected.stationId}.`
    : stationsLoading ? `Loading nearby ${name} stations…`
    : stationsError ? `Nearby ${name} stations unavailable · ${stationsError}`
    : `No ${name} stations within ${NEARBY_STATION_RADIUS_NM} NM.`;
  const description = name === 'METAR' ? 'Observation' : 'Forecast';
  const source = selected && (stations.length > 1 || nearby) && <div className="weather-source">
    <label className="ui-field">{nearby ? `Nearby ${name}` : `${name} station`}
      <select className="ui-input ui-input--compact" aria-label={`${name} station`} value={selected.stationId} onChange={event => setSelectedId(event.target.value)}>
        {stations.map(station => <option key={station.stationId} value={station.stationId}>
          {station.stationId} · {station.distanceNm.toFixed(1)} NM {station.direction}
          {stationReportLabel(data.get(station.stationId)?.report, now)}
        </option>)}
      </select>
    </label>
    <p className="ui-meta">{nearby ? <>{description} for {selected.stationId} · {selected.distanceNm.toFixed(1)} NM {selected.direction} of {featureIdent(feature)}.</>
      : <>{description} for {selected.stationId}.</>}</p>
  </div>;
  return <View entry={entry} loading={busy} online={online} now={now}
    historyLink={active && selected && <HistoryLink key={selected.stationId} station={selected.stationId} product={name}/>}
    source={source} emptyMessage={emptyMessage} revision={revision} active={active} />;
}
