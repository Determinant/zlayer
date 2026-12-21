import type { ExpressionSpecification, LineLayerSpecification, Map as MapLibreMap } from 'maplibre-gl';
import { ROUTE_LINE_ANCHOR } from '../../core/map/layer';
import { selectionLabelOpacity, selectionMatch } from '../../core/map/label';
import { addFocusableLayer, focusedLayerId } from '../../core/map/focus';
import { ROUTE_LEG_HIT_LAYER_ID, ROUTE_WAYPOINT_HIT_LAYER_ID, ROUTE_SOURCE_ID } from './map-contract';
import { holdArrowImage } from './hold-arrow';
import { routeData } from './map-features';

const ROUTE_COLOR = '#33c6ff';
const APPROACH_RGB = [237, 98, 217] as const;
const ROUTE_HALO_RGB = [4, 20, 34] as const;
const APPROACH_COLOR = `rgb(${APPROACH_RGB.join(',')})`;
const APPROACH_LINE_SCALE = 0.6;

export const ROUTE_DRAG_SOURCE_ID = 'route-drag';
export const ROUTE_DRAG_VISIBLE_STATE = 'zlayer-route-drag-visible';
const dragOpacity = (opacity: number): ExpressionSpecification =>
  ['case', ['boolean', ['global-state', ROUTE_DRAG_VISIBLE_STATE], false], opacity, 0];
export const RECOMMENDATION_SOURCE_ID = 'route-alternatives';
export const ROUTE_LABEL_BACKGROUND_ID = 'route-label-background';
export const HOLD_ARROW_IMAGE_ID = 'route-hold-arrow';
const DRAG_LINE_LAYERS = ['route-line-halo', 'route-line', 'route-procedure-line',
  'route-approach-line', 'route-missed-line-background', 'route-missed-line'];
export const ROUTE_FOCUS_LAYER_IDS = ['route-waypoint-halos', 'route-waypoints'].map(focusedLayerId);
// Keep each drag copy beside its original pass: halos below strokes, missed
// approach casing below dashes, and alternatives below the committed route.
export const ROUTE_LINE_LAYER_IDS = [
  'route-alternative-halo', 'route-alternative-line', 'route-alternative-procedure-line',
  'route-line-halo', 'route-planning-connection', 'route-alternative-planning-connection',
  'route-line', 'route-procedure-line', 'route-approach-extension', 'route-approach-line',
  'route-missed-line-background', 'route-missed-line', ROUTE_LEG_HIT_LAYER_ID,
].flatMap(id => DRAG_LINE_LAYERS.includes(id) ? [id, `${id}-drag`] : [id]);
export const ROUTE_LAYER_IDS = [
  ...ROUTE_LINE_LAYER_IDS, 'route-waypoint-halos', 'route-waypoints',
  'route-waypoint-labels', 'route-hold-direction', ROUTE_WAYPOINT_HIT_LAYER_ID, 'route-insert-preview',
  ...ROUTE_FOCUS_LAYER_IDS,
];

export function installRouteLayers(map: MapLibreMap): void {
  // Moving legs use exactly the same styling, but update a two-feature source.
  const addDraggableLine = (layer: LineLayerSpecification & { paint: { 'line-opacity'?: number } }, before: string) => {
    const opacity = layer.paint?.['line-opacity'] ?? 1;
    map.addLayer({ ...layer, paint: { ...layer.paint,
      'line-opacity': ['case', ['boolean', ['feature-state', 'dragging'], false], 0, opacity],
      'line-opacity-transition': { duration: 0, delay: 0 },
    } }, before);
    map.addLayer({ ...layer, id: `${layer.id}-drag`, source: ROUTE_DRAG_SOURCE_ID, paint: { ...layer.paint,
      'line-opacity': dragOpacity(opacity),
      'line-opacity-transition': { duration: 0, delay: 0 },
    } }, before);
  };
  map.setGlobalStateProperty(ROUTE_DRAG_VISIBLE_STATE, false);
  map.addSource(ROUTE_DRAG_SOURCE_ID, { type: 'geojson', data: routeData() });
  // Keep the 4px rounded corners fixed while the center stretches to fit each label.
  const size = 24, radius = 8;
  const background = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const dx = Math.max(radius - (x + 0.5), 0, x + 0.5 - (size - radius));
    const dy = Math.max(radius - (y + 0.5), 0, y + 0.5 - (size - radius));
    const alpha = Math.round(255 * Math.min(1, Math.max(0, radius + 0.5 - Math.hypot(dx, dy))));
    background.set([40, 40, 40, alpha], (y * size + x) * 4);
  }
  map.addImage(ROUTE_LABEL_BACKGROUND_ID, {
    width: size, height: size, data: background,
  }, {
    pixelRatio: 2, stretchX: [[radius, size - radius]], stretchY: [[radius, size - radius]],
  });
  map.addImage(HOLD_ARROW_IMAGE_ID, holdArrowImage(APPROACH_RGB, ROUTE_HALO_RGB, APPROACH_LINE_SCALE), { pixelRatio: 2 });
  map.addSource(RECOMMENDATION_SOURCE_ID, { type: 'geojson', data: routeData() });
  map.addLayer({ id: 'route-alternative-halo', type: 'line', source: RECOMMENDATION_SOURCE_ID,
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#0b1927', 'line-opacity': 0.72,
      'line-width': ['interpolate', ['linear'], ['zoom'], 5, 5.5, 11, 9] } }, ROUTE_LINE_ANCHOR);
  map.addLayer({ id: 'route-alternative-line', type: 'line', source: RECOMMENDATION_SOURCE_ID,
    filter: ['all', ['!', ['has', 'procedurePreview']], ['!=', ['get', 'routeKind'], 'planning-connection']],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#bac4ce', 'line-opacity': 0.9,
      'line-width': ['interpolate', ['linear'], ['zoom'], 5, 3, 11, 4.5] } }, ROUTE_LINE_ANCHOR);
  map.addLayer({ id: 'route-alternative-procedure-line', type: 'line', source: RECOMMENDATION_SOURCE_ID,
    filter: ['==', ['get', 'procedurePreview'], true],
    paint: { 'line-color': '#bac4ce', 'line-opacity': 0.9, 'line-dasharray': [3, 2],
      'line-width': ['interpolate', ['linear'], ['zoom'], 5, 3, 11, 4.5] } }, ROUTE_LINE_ANCHOR);
  map.addSource(ROUTE_SOURCE_ID, {
    type: 'geojson',
    // String feature IDs can be lost in tiling. Only legs need feature state;
    // waypoint selection keeps its original identity in mapFeatureId.
    promoteId: 'routeLegId',
    data: routeData(),
  });
  addDraggableLine({
    id: 'route-line-halo',
    type: 'line',
    source: ROUTE_SOURCE_ID,
    filter: ['in', ['get', 'routeKind'], ['literal', ['leg', 'planning-connection', 'approach-hold', 'approach-missed', 'approach-intercept', 'approach-procedure-turn']]],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': `rgba(${ROUTE_HALO_RGB.join(',')},0.72)`,
      'line-width': ['interpolate', ['linear'], ['zoom'],
        5, ['case', ['has', 'approachPhase'], 6 * APPROACH_LINE_SCALE, 6],
        11, ['case', ['has', 'approachPhase'], 10 * APPROACH_LINE_SCALE, 10]],
    },
  }, ROUTE_LINE_ANCHOR);
  for (const [id, source] of [
    ['route-planning-connection', ROUTE_SOURCE_ID], ['route-alternative-planning-connection', RECOMMENDATION_SOURCE_ID],
  ] as const) map.addLayer({ id, type: 'line', source,
    filter: ['==', ['get', 'routeKind'], 'planning-connection'],
    paint: { 'line-color': '#9edcf0', 'line-opacity': 0.75, 'line-dasharray': [1, 2],
      'line-width': ['interpolate', ['linear'], ['zoom'], 5, 2, 11, 3] },
  }, ROUTE_LINE_ANCHOR);
  addDraggableLine({
    id: 'route-line',
    type: 'line',
    source: ROUTE_SOURCE_ID,
    filter: ['all', ['==', ['get', 'routeKind'], 'leg'], ['!', ['has', 'procedurePreview']], ['!', ['has', 'approachPhase']]],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': ROUTE_COLOR,
      'line-opacity': 0.72,
      'line-width': ['interpolate', ['linear'], ['zoom'], 5, 3, 11, 5],
    },
  }, ROUTE_LINE_ANCHOR);
  addDraggableLine({
    id: 'route-procedure-line', type: 'line', source: ROUTE_SOURCE_ID,
    filter: ['==', ['get', 'procedurePreview'], true],
    paint: { 'line-color': ROUTE_COLOR, 'line-opacity': 0.72, 'line-dasharray': [3, 2],
      'line-width': ['interpolate', ['linear'], ['zoom'], 5, 3, 11, 5] },
  }, ROUTE_LINE_ANCHOR);
  map.addLayer({
    id: 'route-approach-extension', type: 'line', source: ROUTE_SOURCE_ID,
    filter: ['==', ['get', 'routeKind'], 'approach-extension'],
    paint: { 'line-color': '#f3afeb', 'line-opacity': 0.7, 'line-width': 2.5 * APPROACH_LINE_SCALE },
  }, ROUTE_LINE_ANCHOR);
  addDraggableLine({
    id: 'route-approach-line', type: 'line', source: ROUTE_SOURCE_ID,
    filter: ['==', ['get', 'approachPhase'], 'approach'],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': APPROACH_COLOR, 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 3 * APPROACH_LINE_SCALE, 11, 5 * APPROACH_LINE_SCALE] },
  }, ROUTE_LINE_ANCHOR);
  addDraggableLine({
    id: 'route-missed-line-background', type: 'line', source: ROUTE_SOURCE_ID,
    filter: ['==', ['get', 'approachPhase'], 'missed'],
    layout: { 'line-join': 'round' },
    paint: { 'line-color': '#ffffff', 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 3 * APPROACH_LINE_SCALE, 11, 4 * APPROACH_LINE_SCALE] },
  }, ROUTE_LINE_ANCHOR);
  addDraggableLine({
    id: 'route-missed-line', type: 'line', source: ROUTE_SOURCE_ID,
    filter: ['==', ['get', 'approachPhase'], 'missed'],
    layout: { 'line-join': 'round' },
    paint: { 'line-color': APPROACH_COLOR, 'line-dasharray': [2.5, 1.5], 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 3 * APPROACH_LINE_SCALE, 11, 4 * APPROACH_LINE_SCALE] },
  }, ROUTE_LINE_ANCHOR);
  addFocusableLayer(map, {
    id: 'route-waypoint-halos',
    type: 'circle',
    source: ROUTE_SOURCE_ID,
    filter: ['==', ['get', 'routeKind'], 'waypoint'],
    paint: {
      'circle-radius': [
        'interpolate', ['linear'], ['zoom'],
        5, ['case', ['get', 'dragging'], 8, 6],
        11, ['case', ['get', 'dragging'], 11, 9],
      ],
      'circle-color': `rgba(${ROUTE_HALO_RGB.join(',')},0.84)`,
    },
  });
  addFocusableLayer(map, {
    id: 'route-waypoints',
    type: 'circle',
    source: ROUTE_SOURCE_ID,
    filter: ['==', ['get', 'routeKind'], 'waypoint'],
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, 3.5, 11, 5.5],
      'circle-color': [
        'case',
        ['get', 'snapped'], '#82e8da',
        ['get', 'dragging'], '#ffd17a',
        '#e9f7ff',
      ],
      'circle-stroke-color': ['case', ['==', ['get', 'approachPoint'], true], APPROACH_COLOR, ROUTE_COLOR],
      'circle-stroke-width': 2,
    },
  });
  map.addLayer({
    id: 'route-waypoint-labels',
    type: 'symbol',
    source: ROUTE_SOURCE_ID,
    minzoom: 3,
    // Remove the whole label/background pair from placement and hit testing.
    // Paint opacity alone leaves an invisible target beside the focus badge.
    filter: ['all', ['==', ['get', 'routeKind'], 'waypoint'], ['!', selectionMatch()]],
    layout: {
      'icon-image': ROUTE_LABEL_BACKGROUND_ID,
      'icon-text-fit': 'both',
      'icon-text-fit-padding': [2, 4, 2, 4],
      'icon-rotation-alignment': 'viewport',
      'icon-pitch-alignment': 'viewport',
      'icon-allow-overlap': false,
      'icon-optional': false,
      'text-field': ['step', ['zoom'], ['get', 'displayIdent'], 10,
        ['case', ['has', 'approachRole'], ['concat', ['get', 'displayIdent'], '\n', ['get', 'approachRole']], ['get', 'displayIdent']]],
      'text-font': ['Noto Sans Bold'],
      'text-size': 13,
      'text-max-width': 20,
      // Put hold names on the side away from the racetrack, with vertical fallbacks.
      // Ordinary waypoint names retain their horizontal placement.
      'text-variable-anchor-offset': ['case', ['has', 'holdLabelOnRight'],
        ['case', ['get', 'holdLabelOnRight'],
          ['literal', ['left', [1.3, 0], 'bottom', [0, -1.3], 'top', [0, 1.3], 'right', [-1.3, 0]]],
          ['literal', ['right', [-1.3, 0], 'bottom', [0, -1.3], 'top', [0, 1.3], 'left', [1.3, 0]]]],
        ['literal', ['left', [1.3, 0], 'right', [-1.3, 0]]]],
      'text-justify': 'auto',
      'text-rotation-alignment': 'viewport',
      'text-pitch-alignment': 'viewport',
      'text-allow-overlap': false,
      'text-optional': false,
    },
    paint: {
      'icon-opacity': selectionLabelOpacity(0.75),
      'icon-opacity-transition': { duration: 0 },
      'text-opacity': selectionLabelOpacity(),
      'text-opacity-transition': { duration: 0 },
      'text-color': '#f4f8fc',
    },
  });
  map.addLayer({
    id: 'route-hold-direction', type: 'symbol', source: ROUTE_SOURCE_ID, minzoom: 8,
    filter: ['==', ['get', 'routeKind'], 'hold-direction'],
    layout: {
      'icon-image': HOLD_ARROW_IMAGE_ID,
      'icon-size': ['interpolate', ['linear'], ['zoom'], 8, 0.85, 11, 1.1],
      'icon-rotate': ['get', 'holdBearing'],
      'icon-rotation-alignment': 'map', 'icon-pitch-alignment': 'map',
      // Reserve this small space before placing labels, so they can move off the arrow.
      'icon-allow-overlap': false, 'icon-ignore-placement': false, 'icon-padding': 2,
    },
    paint: { 'icon-opacity': 1 },
  });
  map.addLayer({
    id: ROUTE_WAYPOINT_HIT_LAYER_ID,
    type: 'circle',
    source: ROUTE_SOURCE_ID,
    filter: [
      'all',
      ['==', ['get', 'routeKind'], 'waypoint'],
      ['==', ['get', 'editKind'], 'waypoint'],
    ],
    paint: {
      'circle-radius': 18,
      'circle-color': 'rgba(59, 174, 255, 0.01)',
    },
  });
  map.addLayer({
    id: ROUTE_LEG_HIT_LAYER_ID,
    type: 'line',
    source: ROUTE_SOURCE_ID,
    filter: ['all', ['==', ['get', 'routeKind'], 'leg'], ['==', ['get', 'editKind'], 'leg']],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-width': 24,
      'line-opacity': 0,
    },
  });
  map.addLayer({
    id: 'route-insert-preview',
    type: 'circle',
    source: ROUTE_DRAG_SOURCE_ID,
    filter: ['==', ['get', 'routeKind'], 'insert-preview'],
    paint: {
      'circle-radius': 6,
      'circle-color': ['case', ['get', 'snapped'], '#82e8da', '#dff3ff'],
      'circle-stroke-color': ROUTE_COLOR,
      'circle-stroke-width': 2,
      'circle-opacity': dragOpacity(1),
      'circle-stroke-opacity': dragOpacity(1),
      'circle-opacity-transition': { duration: 0, delay: 0 },
      'circle-stroke-opacity-transition': { duration: 0, delay: 0 },
    },
  });
}
