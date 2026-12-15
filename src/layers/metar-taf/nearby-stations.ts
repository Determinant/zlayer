import type { AirportStation, MetarFeature, PointGeometry, TafReport } from '@zlayer/contracts';
import { distanceNm, metarObservationTime } from '@zlayer/domain';
import { compassDirection } from '../../core/geo/proximity';

export const NEARBY_STATION_RADIUS_NM = 50;
export const NEARBY_STATION_LIMIT = 5;
const METAR_MAX_AGE_MS = 2 * 60 * 60_000;
export type WeatherReport = MetarFeature | TafReport;
export type NearbyStation = { stationId: string; distanceNm: number; direction: string };
type Point = PointGeometry['coordinates'];
const isMetar = (report: WeatherReport): report is MetarFeature => 'type' in report && report.type === 'Feature';

export function hasCurrentReport(report: WeatherReport | undefined, now: number): boolean {
  if (!report) return false;
  if (isMetar(report)) {
    if (/\bNIL\b/i.test(report.properties.rawOb ?? '')) return false;
    const observedAt = metarObservationTime(report);
    return observedAt > 0 && observedAt <= now && now - observedAt <= METAR_MAX_AGE_MS;
  }
  return !/\b(?:CNL|NIL)\b/i.test(report.rawTAF) && report.validTimeTo * 1000 > now;
}

export function stationReportLabel(report: WeatherReport | undefined, now: number): string {
  if (!report) return '';
  const metar = isMetar(report), raw = metar ? report.properties.rawOb ?? '' : report.rawTAF;
  if (/\bNIL\b/i.test(raw)) return ' · NIL';
  if (!metar && /\bCNL\b/i.test(raw)) return ' · Cancelled';
  return hasCurrentReport(report, now) ? '' : metar ? ' · Stale' : ' · Expired';
}

/** Static service references determine membership and priority, never report availability. */
export function nearbyStations(point: Point, stations: readonly AirportStation[], product: 'METAR' | 'TAF', ownStationId?: string): NearbyStation[] {
  if (!point.every(Number.isFinite) || Math.abs(point[1]) > 90) return [];
  return stations.flatMap((station): NearbyStation[] => {
    if (!(product === 'METAR' ? station.metar : station.taf)) return [];
    const own = station.id === ownStationId;
    const distance = own ? 0 : distanceNm(point, station.coordinates);
    // Include the boundary despite floating-point great-circle rounding.
    if (!Number.isFinite(distance) || distance > NEARBY_STATION_RADIUS_NM + 1e-9) return [];
    return [{ stationId: station.id, distanceNm: distance, direction: own ? '' : compassDirection(point, station.coordinates) }];
  }).sort((a, b) => a.distanceNm - b.distanceNm || a.stationId.localeCompare(b.stationId)).slice(0, NEARBY_STATION_LIMIT);
}
