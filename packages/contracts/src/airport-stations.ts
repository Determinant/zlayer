import { isRecord, isSha256 } from './validation.js';

export const AIRPORT_STATIONS_SOURCE = 'https://aviationweather.gov/data/cache/stations.cache.json.gz';
export const AIRPORT_STATIONS_MAX_BYTES = 2 * 1024 * 1024;
export const AIRPORT_STATIONS_MAX_COUNT = 15000;
export const AIRPORT_STATIONS_REFRESH_MS = 6 * 3600_000;
export type AirportStation = {
  id: string; name: string; country: string; state?: string;
  coordinates: [number, number]; elevationM?: number;
  metar: boolean; taf: boolean;
};
export type AirportStations = {
  schemaVersion: 1; source: typeof AIRPORT_STATIONS_SOURCE; sourceHash: string;
  publishedAt: number; checkedAt: number; stations: AirportStation[];
  /** US service references for weather selection; older readers keep the international map list. */
  usStations?: AirportStation[];
  /** Reporting stations without usable coordinates cannot become map points. */
  unlocated: string[];
};
const id = (v: unknown): v is string => typeof v === 'string' && /^[A-Z]{4}$/.test(v);
const instant = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0 && v < 8.64e15;
export function isAirportStations(v: unknown): v is AirportStations {
  if (!isRecord(v) || v.schemaVersion !== 1 || v.source !== AIRPORT_STATIONS_SOURCE || !isSha256(v.sourceHash) ||
    !instant(v.publishedAt) || !instant(v.checkedAt) || v.publishedAt > v.checkedAt + 60_000 ||
    !Array.isArray(v.stations) ||
    v.usStations !== undefined && !Array.isArray(v.usStations) ||
    !Array.isArray(v.unlocated) || v.unlocated.length > 200 || !v.unlocated.every(id)) return false;
  const seen = new Set<string>(v.unlocated);
  if (seen.size !== v.unlocated.length) return false;
  const usStations = v.usStations as unknown[] | undefined;
  if (v.stations.length + (usStations?.length ?? 0) > AIRPORT_STATIONS_MAX_COUNT) return false;
  const validStation = (s: unknown, us: boolean) => {
    if (!isRecord(s) || !id(s.id) || seen.has(s.id) || typeof s.name !== 'string' || !s.name.trim() || s.name.length > 200 ||
      typeof s.country !== 'string' || !/^[A-Z]{2}$/.test(s.country) || (s.country === 'US') !== us ||
      s.state !== undefined && (typeof s.state !== 'string' || s.state.length > 40) ||
      !Array.isArray(s.coordinates) || s.coordinates.length !== 2 ||
      !s.coordinates.every(n => typeof n === 'number' && Number.isFinite(n)) ||
      Math.abs(s.coordinates[0] as number) > 180 || Math.abs(s.coordinates[1] as number) > 90 ||
      s.elevationM !== undefined && (typeof s.elevationM !== 'number' || !Number.isFinite(s.elevationM) || s.elevationM < -500 || s.elevationM > 9000) ||
      typeof s.metar !== 'boolean' || typeof s.taf !== 'boolean' || !s.metar && !s.taf) return false;
    seen.add(s.id); return true;
  };
  return v.stations.every(s => validStation(s, false)) && (usStations?.every(s => validStation(s, true)) ?? true);
}
