import type { BrowserContext } from '@playwright/test';
import { AIRPORT_STATIONS_SOURCE, type AirportStations } from '@zlayer/contracts';

export type Station = { id: string; coordinates: number[]; metar?: boolean; taf?: boolean };
export const reportStations: Station[] = [
  { id: 'KSBA', coordinates: [-119.84, 34.43] },
  { id: 'KLAX', coordinates: [-118.40, 33.94] },
  { id: 'KBUR', coordinates: [-118.36, 34.20] },
  { id: 'KTOA', coordinates: [-118.34, 33.80] },
];

export function weatherStationCatalog(stations: Station[], now = Date.parse('2026-09-17T18:00:00Z')): AirportStations {
  return { schemaVersion: 1, source: AIRPORT_STATIONS_SOURCE, sourceHash: 'a'.repeat(64), publishedAt: now, checkedAt: now,
    stations: [], unlocated: [], usStations: stations.map(s => ({ id: s.id, name: s.id, country: 'US',
      coordinates: s.coordinates as [number, number], metar: s.metar ?? true, taf: s.taf ?? true })) };
}

export async function mockWeatherStations(context: BrowserContext, stations = reportStations) {
  await context.route('**/api/weather/airport-stations.json', route => route.fulfill({ json: weatherStationCatalog(stations) }));
}
