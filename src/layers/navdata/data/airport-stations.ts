import { AIRPORT_STATIONS_MAX_BYTES, AIRPORT_STATIONS_REFRESH_MS, isAirportStations,
  type AirportStations, type FeatureCollectionResponse } from '@zlayer/contracts';
import { requestJson } from '../../../core/data/request-json';
import { pluginStorage } from '../storage';

const endpoint = '/info-server/api/weather/airport-stations.json';
export class AirportStationClient {
  private snapshot: AirportStations | undefined;
  constructor(readonly storage = pluginStorage.slot('airport-stations'), readonly url = endpoint, readonly now = Date.now) {}
  restore(): AirportStations | undefined {
    try {
      const text = this.storage.read();
      if (!text || text.length > AIRPORT_STATIONS_MAX_BYTES) return undefined;
      const saved: unknown = JSON.parse(text);
      if (isAirportStations(saved) && saved.checkedAt <= this.now() + 60_000 && saved.publishedAt <= this.now() + 60_000) this.snapshot = saved;
    } catch { /* Optional reference storage. */ }
    return this.snapshot;
  }
  async refresh(signal: AbortSignal): Promise<AirportStations> {
    signal.throwIfAborted();
    const age = this.snapshot && this.now() - this.snapshot.checkedAt;
    if (this.snapshot?.usStations !== undefined && age !== undefined && age >= 0 && age < AIRPORT_STATIONS_REFRESH_MS) return this.snapshot;
    const next = await requestJson(this.url, isAirportStations, 'AWC', { signal, maxBytes: AIRPORT_STATIONS_MAX_BYTES });
    signal.throwIfAborted();
    if (next.checkedAt > this.now() + 60_000 || next.publishedAt > this.now() + 60_000) throw new Error('Future AWC station catalog');
    if (this.snapshot && this.snapshot.publishedAt <= this.now() && next.publishedAt < this.snapshot.publishedAt)
      throw new Error('AWC returned an older station catalog');
    this.snapshot = next;
    try { this.storage.write(JSON.stringify(next)); } catch { /* Live data remains usable without persistence. */ }
    return next;
  }
}

export function stationAirports(catalog: AirportStations): FeatureCollectionResponse {
  const revision = new Date(catalog.publishedAt).toISOString().slice(0, 10);
  const dataSourceKey = `${catalog.source}#${catalog.sourceHash}`;
  return { type: 'FeatureCollection', meta: { revision, layer: 'airports', returned: catalog.stations.length, truncated: false },
    features: catalog.stations.map(station => ({ type: 'Feature', id: `awc-station:${station.id}`,
      geometry: { type: 'Point', coordinates: station.coordinates },
      properties: { kind: 'airport', ident: station.id, icaoId: station.id, name: station.name, country: station.country,
        ...(station.state ? { state: station.state } : {}),
        ...(station.elevationM !== undefined ? { elevationFt: Math.round(station.elevationM / .3048) } : {}),
        referenceSource: 'awc-station', dataRevision: revision, dataSourceKey, mapStationTaf: station.taf,
      } })) };
}

const mergedAirports = new WeakMap<FeatureCollectionResponse, WeakMap<FeatureCollectionResponse, FeatureCollectionResponse>>();

/** Immutable input pairs share a collection across map, route and stash views.
 * FAA references win exact ICAO matches, with their original feature objects,
 * coordinates, identities and edition ownership. Global entries are not clipped
 * to US chart coverage and never supply missing FAA airport metadata. */
export function withStationAirports(airports: FeatureCollectionResponse | undefined,
  stations: FeatureCollectionResponse | undefined): FeatureCollectionResponse | undefined {
  if (!stations?.features.length) return airports;
  if (!airports) return stations;
  let byStation = mergedAirports.get(airports);
  const cached = byStation?.get(stations);
  if (cached) return cached;
  const ids = new Set(airports.features.map(f => f.properties.icaoId).filter(Boolean));
  const extra = stations.features.filter(f => !ids.has(f.properties.icaoId));
  const merged = extra.length ? { ...airports, features: [...airports.features, ...extra],
    meta: { ...airports.meta, returned: airports.features.length + extra.length } } : airports;
  if (!byStation) mergedAirports.set(airports, byStation = new WeakMap());
  byStation.set(stations, merged);
  return merged;
}
