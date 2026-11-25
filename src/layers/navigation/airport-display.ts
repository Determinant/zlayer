import type { ExpressionSpecification } from 'maplibre-gl';
import type { FeatureCollectionResponse, GeoPointFeature } from '@zlayer/contracts';
import { featureKey } from '@zlayer/domain';
import { AIRPORT_MIN_ZOOM } from './definitions';

const FULL_DETAIL_ZOOM = 10;
export const AIRPORT_DISPLAY_FILTER: ExpressionSpecification =
  ['>=', ['zoom'], ['coalesce', ['get', 'mapAirportMinZoom'], FULL_DETAIL_ZOOM]];
const displays = new WeakMap<FeatureCollectionResponse, FeatureCollectionResponse>();

function rank(feature: GeoPointFeature): number {
  const p = feature.properties;
  // Service availability ranks weather references; it does not assert airport size.
  if (p.referenceSource === 'awc-station') return p.mapStationTaf === true ? 0 : 1;
  if (p.facilityType && p.facilityType !== 'A') return 3;
  if (p.use === 'PU') return p.towered === true ? 0 : 1;
  return 2;
}

/** One world-anchored density hierarchy for every country. Nested 64 CSS-pixel
 * cells retain their highest-ranked airport as zoom increases, independent of
 * camera position, weather availability, device density and source order.
 * Only the map projection changes; details/search retain the original records. */
export function airportDisplayData(collection: FeatureCollectionResponse): FeatureCollectionResponse {
  const cached = displays.get(collection);
  if (cached) return cached;
  const ranked = collection.features.map((feature, index) => ({ feature, index, rank: rank(feature), key: featureKey(feature) }));
  ranked.sort((a, b) => a.rank - b.rank ||
    (b.feature.properties.longestRunwayFt ?? 0) - (a.feature.properties.longestRunwayFt ?? 0) || a.key.localeCompare(b.key));
  const occupied = Array.from({ length: FULL_DETAIL_ZOOM }, () => new Set<number>());
  const features = new Array<GeoPointFeature>(collection.features.length);
  for (const [priority, entry] of ranked.entries()) {
    const [longitude, latitude] = entry.feature.geometry.coordinates;
    let minimum = FULL_DETAIL_ZOOM;
    if (entry.rank < 3 && Number.isFinite(longitude) && Number.isFinite(latitude) && Math.abs(latitude) <= 90) {
      const x = ((longitude + 180) % 360 + 360) % 360 / 360;
      const sin = Math.sin(Math.max(-85.05112878, Math.min(85.05112878, latitude)) * Math.PI / 180);
      const y = Math.max(0, Math.min(1 - Number.EPSILON, .5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)));
      for (let zoom = AIRPORT_MIN_ZOOM; zoom < FULL_DETAIL_ZOOM; zoom++) {
        const cells = 8 * 2 ** zoom;
        const key = Math.floor(y * cells) * cells + Math.floor(x * cells);
        if (occupied[zoom]!.has(key)) continue;
        occupied[zoom]!.add(key); minimum = Math.min(minimum, zoom);
      }
    }
    features[entry.index] = { ...entry.feature, properties: { ...entry.feature.properties,
      mapAirportMinZoom: minimum, mapAirportPriority: priority } };
  }
  const result = { ...collection, features };
  displays.set(collection, result);
  return result;
}
