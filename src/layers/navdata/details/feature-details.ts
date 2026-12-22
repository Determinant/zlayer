import type { FeatureCollectionResponse, GeoPointFeature, NavigationData } from '@zlayer/contracts';
import { isAirportFeature, routeCoordinateFeature } from '@zlayer/domain';
import { navaidMorse, type NavaidMorse } from './navaid-morse';
import { airportFrequencyRows, type AirportFrequencyDisplay } from './airport-frequencies';

export type FeatureDetailRow = {
  label: string;
  value: string;
  wide?: boolean;
  frequency?: AirportFrequencyDisplay;
  morse?: NavaidMorse;
};

export function featureDetailRows(feature: GeoPointFeature): FeatureDetailRow[] {
  const properties = feature.properties;
  const airport = isAirportFeature(feature);
  return compactRows([
    !airport ? row('Type', properties.type ?? properties.facilityType ?? properties.kind) : undefined,
    row(properties.referenceSource === 'awc-station' ? 'Station elevation' : 'Elevation', formatNumber(properties.elevationFt, ' ft')),
    !airport ? frequencyRow(feature) : undefined,
    row('Longest runway', formatNumber(properties.longestRunwayFt, ' ft')),
    ...(airport ? airportFrequencyRows([...(properties.frequencies ?? []), ...(properties.terminalFrequencies ?? []),
      ...(properties.centerFrequencies ?? [])]) : []),
    !airport ? row('ARTCC', properties.lowArtcc) : undefined,
    coordinateRow(feature),
  ]);
}

function coordinateRow(feature: GeoPointFeature): FeatureDetailRow | undefined {
  if (feature.properties.referenceSource !== 'awc-station' && !['navaid', 'fix', 'vfr-waypoint', 'coordinate'].includes(feature.properties.kind ?? '')) return undefined;
  const [longitude, latitude] = feature.geometry.coordinates;
  if (!Number.isFinite(longitude) || !Number.isFinite(latitude) || Math.abs(latitude) > 90) return undefined;
  // GPS identifiers retain the exact saved seconds even after map geometry is rounded.
  const ident = feature.properties.kind === 'coordinate' ? feature.properties.ident
    : routeCoordinateFeature(feature.geometry.coordinates).properties.ident;
  const coordinate = ident?.replace(
    /^(\d{2})(\d{2})(\d{2})([NS])(\d{3})(\d{2})(\d{2})([EW])$/, '$1°$2′$3″$4 $5°$6′$7″$8',
  );
  return row('Coordinates', coordinate, true);
}

function frequencyRow(feature: GeoPointFeature): FeatureDetailRow | undefined {
  const frequency = row('Frequency', feature.properties.frequency);
  if (!frequency) return undefined;
  const morse = navaidMorse(feature);
  return morse ? { ...frequency, morse } : frequency;
}

function row(
  label: string,
  value: string | number | undefined,
  wide = false,
): FeatureDetailRow | undefined {
  if (value === undefined || value === '') return undefined;
  return { label, value: String(value), ...(wide ? { wide: true } : {}) };
}

function compactRows(
  rows: Array<FeatureDetailRow | undefined>,
): FeatureDetailRow[] {
  return rows.filter((item): item is FeatureDetailRow => item !== undefined);
}

function formatNumber(value: number | undefined, suffix: string): string | undefined {
  return typeof value === 'number' && Number.isFinite(value)
    ? `${value.toLocaleString()}${suffix}`
    : undefined;
}

// Key by the immutable collection so retiring an edition also drops its index.
// Most IDs have one record. Preserve source order if several editions share it.
const indexes = new WeakMap<FeatureCollectionResponse, Map<string, GeoPointFeature | GeoPointFeature[]>>();
function byId(collection: FeatureCollectionResponse, id: string) {
  let index = indexes.get(collection);
  if (!index) {
    index = new Map();
    for (const point of collection.features) {
      if (point.id === undefined) continue;
      const previous = index.get(point.id);
      if (Array.isArray(previous)) previous.push(point);
      else index.set(point.id, previous ? [previous, point] : point);
    }
    indexes.set(collection, index);
  }
  return index.get(id);
}

/** Restore nested detail data after MapLibre serializes properties for rendering. */
export function resolveNavigationFeature(feature: GeoPointFeature, data: NavigationData): GeoPointFeature {
  if (feature.id === undefined) return feature;
  const { dataSourceKey, dataRevision } = feature.properties;
  const matches = (point: GeoPointFeature) => point.properties.dataSourceKey === dataSourceKey &&
    point.properties.dataRevision === dataRevision;
  for (const collection of Object.values(data)) {
    if (!collection) continue;
    const hit = byId(collection, feature.id);
    if (!hit) continue;
    const original = Array.isArray(hit) ? hit.find(matches) : matches(hit) ? hit : undefined;
    if (original) return original;
  }
  return feature;
}
