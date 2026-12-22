import type { ExpressionSpecification } from 'maplibre-gl';
import type { FeatureCollectionResponse, GeoPointFeature } from '@zlayer/contracts';
import { featureKey } from '@zlayer/domain';
import { AIRPORT_MIN_ZOOM } from '../definitions';
import priorityTable from './airport-priorities.json';

const FULL_DETAIL_ZOOM = 10;
export const AIRPORT_DISPLAY_FILTER: ExpressionSpecification =
  ['>=', ['zoom'], ['coalesce', ['get', 'mapAirportMinZoom'], FULL_DETAIL_ZOOM]];
const displays = new WeakMap<FeatureCollectionResponse, FeatureCollectionResponse>();
const priorities: Readonly<Record<string, number>> = priorityTable;
export const AIRPORT_PRIORITY_ATTRIBUTION = 'Airport priority: FAA, CAAC, '
  + '<a href="https://ec.europa.eu/eurostat/databrowser/view/avia_tf_apal/default/table">Eurostat</a>, '
  + '<a href="https://www.caa.co.uk/data-and-analysis/uk-aviation-market/airports/">UK CAA</a>, '
  + '<a href="https://www.airportthai.co.th/">AOT</a>, <a href="https://www.gru.com.br/">GRU Airport</a>, '
  + '<a href="https://www.airport.kr/">Incheon Airport</a>, '
  + '<a href="https://www.changiairport.com/en/corporate/about-us/traffic-statistics.html">Changi Airport Group</a>, '
  + '<a href="https://www.torontopearson.com/">GTAA</a>, '
  + '<a href="https://ourairports.com/data/">OurAirports</a>; urban population/GDP adapted from '
  + '<a href="https://data.jrc.ec.europa.eu/dataset/1a338be6-7eaf-480c-9664-3a8ade88cbcd">European Commission JRC, GHS-UCDB</a> '
  + '(<a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>)';

function priorityScore(feature: GeoPointFeature): number {
  const { icaoId, faaId } = feature.properties;
  const value = priorities[icaoId ?? ''] ?? priorities[`faa:${faaId ?? ''}`];
  return typeof value === 'number' ? value : 0;
}

/** One world-anchored density hierarchy for every country. Nested 64 CSS-pixel
 * cells retain their highest-ranked airport as zoom increases, independent of
 * camera position, weather availability, device density and source order.
 * Only the map projection changes; details/search retain the original records. */
export function airportDisplayData(collection: FeatureCollectionResponse): FeatureCollectionResponse {
  const cached = displays.get(collection);
  if (cached) return cached;
  // Bundled points combine traffic, US airspace, urban population and GDP.
  // Scores pick local cell winners, never a worldwide top-N or country quota.
  // Equal scores leave runway length as the last fallback.
  const ranked = collection.features.map((feature, index) => ({ feature, index, score: priorityScore(feature), key: featureKey(feature) }));
  ranked.sort((a, b) => b.score - a.score ||
    (b.feature.properties.longestRunwayFt ?? 0) - (a.feature.properties.longestRunwayFt ?? 0) || a.key.localeCompare(b.key));
  const occupied = Array.from({ length: FULL_DETAIL_ZOOM }, () => new Set<number>());
  const features = new Array<GeoPointFeature>(collection.features.length);
  // MapLibre label order is ascending; the generated importance score is descending.
  for (const [order, entry] of ranked.entries()) {
    const [longitude, latitude] = entry.feature.geometry.coordinates;
    let minimum = FULL_DETAIL_ZOOM;
    const { facilityType, referenceSource } = entry.feature.properties;
    const airport = referenceSource === 'awc-station' || !facilityType || facilityType === 'A';
    if (airport && Number.isFinite(longitude) && Number.isFinite(latitude) && Math.abs(latitude) <= 90) {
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
      mapAirportMinZoom: minimum, mapAirportPriority: order } };
  }
  const result = { ...collection, features };
  displays.set(collection, result);
  return result;
}
