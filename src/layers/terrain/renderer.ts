import type { Map as MapLibreMap, GeoJSONSource, ExpressionSpecification } from 'maplibre-gl';
import type { FeatureCollection } from 'geojson';
import type { TerrainLabel } from './contours';
import type { TerrainIsoline } from './isolines';
import { terrainColor, TERRAIN_FILL_OPACITY, TERRAIN_LINE_COLOR, TERRAIN_LINE_OPACITY } from './palette';
import { BAND_OFFSET, BAND_UNIT, CLEARANCE_BANDS, CLEARANCE_COLORS, CLEARANCE_CUTOFF, clearanceColor, displayElevation } from './clearance';
import { MIN_TERRAIN_ZOOM } from './detail';
import { TERRAIN_ATTRIBUTION } from './elevation';
import { foregroundLayerAnchor, TERRAIN_LAYER_ANCHOR } from '../../core/map/layer';
import type { TerrainCoverage } from './types';
import { VIEWPORT_ELEVATION_OFFSET, VIEWPORT_MIN_ZOOM, viewportPalette } from './viewport';
import type { TerrainCorridor } from './corridor';

export const TERRAIN_SOURCE = 'route-terrain';
export const TERRAIN_LABEL_SOURCE = 'route-terrain-labels';
export const TERRAIN_CONTOUR_SOURCE = 'route-terrain-contours';
export const TERRAIN_CORRIDOR_SOURCE = 'route-terrain-corridor';
export const TERRAIN_SOURCES = [TERRAIN_SOURCE, TERRAIN_LABEL_SOURCE, TERRAIN_CONTOUR_SOURCE, TERRAIN_CORRIDOR_SOURCE];
export const TERRAIN_LAYERS = ['route-terrain-fill', 'route-terrain-outlines', 'route-terrain-contour-labels',
  'route-terrain-corridor-halo', 'route-terrain-corridor-line'];

export function installRouteFill(map: MapLibreMap, url: string, before: string | undefined, profiled: boolean) {
  map.addSource(TERRAIN_SOURCE, { type: 'raster-dem', tiles: [url], tileSize: 512,
    encoding: 'custom', redFactor: 256, greenFactor: 1, blueFactor: 1 / 256, baseShift: 0,
    minzoom: MIN_TERRAIN_ZOOM, maxzoom: 13, attribution: TERRAIN_ATTRIBUTION });
  map.addLayer({ id: TERRAIN_LAYERS[0]!, type: 'color-relief', source: TERRAIN_SOURCE,
    minzoom: MIN_TERRAIN_ZOOM, paint: { 'color-relief-opacity': 1, 'resampling': 'nearest',
      'color-relief-color': terrainFillPalette(null, 1000, profiled) } }, before);
}

export function installTerrain(map: MapLibreMap, url: string, coverage: TerrainCoverage = 'route',
  corridor: TerrainCorridor = { type: 'FeatureCollection', features: [] }, profiled = false): void {
  const before = map.getLayer(TERRAIN_LAYER_ANCHOR) ? TERRAIN_LAYER_ANCHOR : undefined;
  const foreground = foregroundLayerAnchor('terrain');
  if (coverage === 'viewport') {
    map.addSource(TERRAIN_SOURCE, { type: 'raster-dem', tiles: [url], tileSize: 512,
      encoding: 'custom', redFactor: 65536, greenFactor: 256, blueFactor: 1, baseShift: VIEWPORT_ELEVATION_OFFSET,
      minzoom: VIEWPORT_MIN_ZOOM, maxzoom: 13, attribution: TERRAIN_ATTRIBUTION });
    map.addLayer({ id: TERRAIN_LAYERS[0]!, type: 'color-relief', source: TERRAIN_SOURCE,
      paint: { 'color-relief-opacity': 1, 'resampling': 'nearest', 'color-relief-color': viewportPalette(null, 1000) } }, before);
    return;
  }
  const major: ExpressionSpecification = ['==', ['%', ['get', 'elevation'], 1000], 0];
  installRouteFill(map, url, before, profiled);
  map.addSource(TERRAIN_LABEL_SOURCE, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addSource(TERRAIN_CONTOUR_SOURCE, { type: 'geojson', tolerance: 0.2,
    data: { type: 'FeatureCollection', features: [] } });
  map.addSource(TERRAIN_CORRIDOR_SOURCE, { type: 'geojson', tolerance: 0.1, data: corridor });
  map.addLayer({ id: TERRAIN_LAYERS[1]!, type: 'line', source: TERRAIN_CONTOUR_SOURCE,
    minzoom: MIN_TERRAIN_ZOOM, layout: { 'line-join': 'round', 'line-cap': 'butt' },
    paint: { 'line-color': `rgb(${TERRAIN_LINE_COLOR.join(',')})`,
      'line-width': ['interpolate', ['linear'], ['zoom'],
        8, ['case', major, 1, 0.65], 10, ['case', major, 1.4, 0.9],
        12, ['case', major, 2, 1.25], 13, ['case', major, 2.4, 1.5]],
      'line-opacity': ['*', ['get', 'opacity'], TERRAIN_LINE_OPACITY] },
  }, before);
  // Match the dash lengths in pixels for both widths to keep the halo confined
  // to each dash. A constant screen width stays crisp at fractional/retina zooms.
  map.addLayer({ id: 'route-terrain-corridor-halo', type: 'line', source: TERRAIN_CORRIDOR_SOURCE,
    minzoom: MIN_TERRAIN_ZOOM, layout: { 'line-join': 'round', 'line-cap': 'butt' },
    paint: { 'line-color': '#000000', 'line-width': 3.5, 'line-dasharray': [6 / 3.5, 4.5 / 3.5] },
  }, before);
  map.addLayer({ id: 'route-terrain-corridor-line', type: 'line', source: TERRAIN_CORRIDOR_SOURCE,
    minzoom: MIN_TERRAIN_ZOOM, layout: { 'line-join': 'round', 'line-cap': 'butt' },
    paint: { 'line-color': '#ffffff', 'line-width': 1.5, 'line-dasharray': [4, 3] },
  }, before);
  map.addLayer({ id: TERRAIN_LAYERS[2]!, type: 'symbol', source: TERRAIN_LABEL_SOURCE,
    minzoom: MIN_TERRAIN_ZOOM,
    layout: { 'text-field': ['get', 'label'], 'text-font': ['Noto Sans Bold'], 'text-size': 15,
      'text-padding': 26, 'symbol-sort-key': ['-', ['get', 'elevation']], 'text-allow-overlap': false },
    paint: { 'text-color': '#4b3428', 'text-halo-color': 'rgba(255, 250, 231, 0.92)', 'text-halo-width': 1.5,
      'text-opacity': ['get', 'opacity'] },
  }, map.getLayer(foreground) ? foreground : undefined);
}

/** A small GPU palette recolors already loaded tiles. Each band has a transparent
 * and opaque stop; intermediate values encode only the existing corridor fade. */
export function terrainFillPalette(altitude: number | null, interval: number, profiled = false): ExpressionSpecification {
  const ramp: ExpressionSpecification = ['interpolate', ['linear'], ['elevation'], 0, 'rgba(0,0,0,0)', 255, 'rgba(0,0,0,0)'];
  for (let band = 1; band < (profiled ? CLEARANCE_BANDS.length : 256); band++) {
    const top = (band - BAND_OFFSET) * BAND_UNIT;
    const unshaded = altitude === null ? top <= interval : altitude - top >= CLEARANCE_CUTOFF;
    const alpha = !profiled && unshaded ? 0 : TERRAIN_FILL_OPACITY;
    const color = profiled ? CLEARANCE_BANDS[band]! : clearanceColor(altitude === null ? 0 : altitude - top);
    const rgb = !profiled && altitude === null ? terrainColor(top - interval)
      : [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16));
    ramp.push(band * 256, 'rgba(0,0,0,0)', band * 256 + 255, `rgba(${rgb.join(',')},${alpha})`);
  }
  return ramp;
}

export function syncTerrainAltitude(map: MapLibreMap, altitude: number | null, interval: number, coverage: TerrainCoverage = 'route', profiled = false): void {
  if (!map.getLayer(TERRAIN_LAYERS[0]!)) return;
  if (coverage === 'viewport') {
    map.setPaintProperty(TERRAIN_LAYERS[0]!, 'color-relief-color', viewportPalette(altitude, interval));
    return;
  }
  map.setPaintProperty(TERRAIN_LAYERS[0]!, 'color-relief-color', terrainFillPalette(altitude, interval, profiled));
  if (altitude === null) {
    map.setLayoutProperty(TERRAIN_LAYERS[2]!, 'text-field', ['get', 'label']);
    return;
  }
  const difference: ExpressionSpecification = ['-', profiled ? ['get', 'profileFt'] : altitude, ['get', 'displayElevation']];
  const text: ExpressionSpecification = ['concat', ['case', ['<', difference, 0], '−', '+'],
    ['number-format', ['abs', difference], { locale: 'en-US', 'max-fraction-digits': 0 }], ' ft'];
  const color: ExpressionSpecification = ['case', ['<=', difference, 0], CLEARANCE_COLORS.above,
    ['<', difference, 500], CLEARANCE_COLORS.close, ['<', difference, 1000], '#896900', '#245544'];
  const formatted: ExpressionSpecification = ['format', text, { 'text-color': color }, '\n', {}, ['get', 'label'], {}];
  map.setLayoutProperty(TERRAIN_LAYERS[2]!, 'text-field', profiled
    ? ['case', ['has', 'profileFt'], formatted, ['format', ['get', 'label'], {}]] : formatted);
}

const writeSource = (map: MapLibreMap) => (id: string, data: FeatureCollection) => {
  (map.getSource(id) as GeoJSONSource | undefined)?.setData(data);
};

export function syncTerrainContours(map: MapLibreMap, lines: readonly TerrainIsoline[], submit = writeSource(map)): void {
  submit(TERRAIN_CONTOUR_SOURCE, { type: 'FeatureCollection',
    features: lines.map(line => ({ type: 'Feature', geometry: { type: 'MultiLineString', coordinates: line.coordinates },
      properties: { elevation: line.elevation, opacity: line.opacity } })),
  });
}

export function syncTerrainCorridor(map: MapLibreMap, corridor: TerrainCorridor, submit = writeSource(map)): void {
  submit(TERRAIN_CORRIDOR_SOURCE, corridor);
}

export function syncTerrainLabels(map: MapLibreMap, labels: readonly TerrainLabel[], submit = writeSource(map),
  altitudeAt?: (coordinate: TerrainLabel['coordinate']) => number | null): void {
  submit(TERRAIN_LABEL_SOURCE, { type: 'FeatureCollection', features: labels.map(label => {
    const profileFt = altitudeAt?.(label.coordinate);
    const elevation = displayElevation(label.elevation, label.peak);
    return { type: 'Feature', geometry: { type: 'Point', coordinates: label.coordinate },
      properties: { ...label, ...(profileFt == null ? {} : { profileFt }), displayElevation: elevation,
        label: `${label.peak ? '^ ~' : ''}${elevation.toLocaleString('en-US')} ft` } };
  }) });
}
