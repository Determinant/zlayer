import type { GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import type { FeatureCollection } from 'geojson';
import type { RouteLeg, RoutePlan } from '@zlayer/domain';
import { mapLabelKey, ROUTE_LABEL_IDS_STATE } from '../../core/map/label';
import { ROUTE_SOURCE_ID } from './map-contract';
import { RECOMMENDATION_SOURCE_ID, ROUTE_DRAG_SOURCE_ID, ROUTE_DRAG_VISIBLE_STATE } from './map-layers';
import { dragPreviewKey, legFeature, routeData, routeLegId, routeLines } from './map-features';
import { selectedPreview, type RoutePreview } from './map-preview';
import { routePointKeys } from './selection';
import type { RouteDragPreview } from './public';

export type RouteRenderState = {
  plan: RoutePlan;
  preview: RouteDragPreview | undefined;
  editable: boolean;
  alternatives: RoutePlan[];
  labelIds: string[];
  pointKeys: ReturnType<typeof routePointKeys>;
  dragLeg: RouteLeg | undefined;
  drag: { id: string; visible: boolean; submitted: RouteDragPreview } | undefined;
};

/** Both paint changes take effect in the same frame, without retiling the route.
 * Check after a render: setData completion alone precedes tile replacement. */
export function revealRouteDrag(map: MapLibreMap, state: RouteRenderState): boolean {
  if (!state.drag || state.drag.visible || !map.isSourceLoaded(ROUTE_DRAG_SOURCE_ID)) return false;
  // Failed tiles also count as loaded. Keep the original if the expected
  // preview is absent, including an old tile retained from an earlier gesture.
  if (!map.querySourceFeatures(ROUTE_DRAG_SOURCE_ID, {
    filter: ['==', ['get', 'dragPreviewKey'], dragPreviewKey(state.drag.id, state.drag.submitted)],
  }).length) return false;
  state.drag.visible = true;
  map.setFeatureState({ source: ROUTE_SOURCE_ID, id: state.drag.id }, { dragging: true });
  map.setGlobalStateProperty(ROUTE_DRAG_VISIBLE_STATE, true);
  return true;
}

export function hideRouteDrag(map: MapLibreMap, state?: RouteRenderState): void {
  if (!state?.drag?.visible) return;
  map.setGlobalStateProperty(ROUTE_DRAG_VISIBLE_STATE, false);
  map.removeFeatureState({ source: ROUTE_SOURCE_ID, id: state.drag.id }, 'dragging');
}

export function syncRoute(
  map: MapLibreMap,
  plan: RoutePlan,
  preview?: RouteDragPreview,
  routePreview?: RoutePreview,
  previous?: RouteRenderState,
  submit = (id: string, data: FeatureCollection) => { (map.getSource(id) as GeoJSONSource | undefined)?.setData(data); },
): RouteRenderState {
  const comparison = routePreview?.routes.length ? routePreview : undefined;
  const selected = selectedPreview(comparison);
  const displayed = selected?.plan ?? plan;
  if (comparison || preview?.revision !== displayed.revision) preview = undefined;
  const editable = !comparison;
  const samePlan = previous?.plan === displayed;
  const dragLeg = preview?.target.kind === 'leg'
    ? samePlan && sameTarget(previous.preview, preview) ? previous.dragLeg
      : displayed.legs.find(leg => leg.edit?.afterEntryId === (preview.target.kind === 'leg' ? preview.target.afterEntryId : undefined))
    : undefined;
  const waypointPreview = preview?.target.kind === 'waypoint' ? preview : undefined;
  const previousWaypoint = previous?.preview?.target.kind === 'waypoint' ? previous.preview : undefined;
  const pointKeys = samePlan ? previous.pointKeys : routePointKeys(displayed);
  const labelIds = samePlan ? previous.labelIds : [...new Set(displayed.waypoints.map(waypoint => mapLabelKey(waypoint.feature)))];
  if (!sameItems(previous?.labelIds, labelIds)) map.setGlobalStateProperty(ROUTE_LABEL_IDS_STATE, labelIds);
  const sameDrag = samePlan && previous.dragLeg === dragLeg;
  if (!sameDrag) hideRouteDrag(map, previous);
  const drag = dragLeg && preview
    ? sameDrag ? previous.drag : { id: routeLegId(dragLeg, displayed.revision)!, visible: false, submitted: preview }
    : undefined;
  if (!samePlan || previous.editable !== editable || !samePreview(previousWaypoint, waypointPreview)) {
    submit(ROUTE_SOURCE_ID, routeData(displayed, waypointPreview, editable, pointKeys));
  }
  // Let the first preview finish loading even during continuous pointer motion.
  // Once revealed, submit the latest coordinate and resume ordinary coalescing.
  if (!previous || previous.drag !== drag || drag?.visible && !samePreview(drag.submitted, preview)) {
    submit(ROUTE_DRAG_SOURCE_ID, { type: 'FeatureCollection',
      features: dragLeg && preview && drag ? [legFeature(dragLeg, displayed.revision, preview, false), {
        type: 'Feature', geometry: { type: 'Point', coordinates: preview.coordinate },
        properties: { routeKind: 'insert-preview', snapped: preview.snapped,
          dragPreviewKey: dragPreviewKey(drag.id, preview) },
      }] : [] });
    if (drag && preview) drag.submitted = preview;
  }
  const alternatives = comparison?.routes.filter(route => route !== selected).map(route => route.plan) ?? [];
  if (!sameItems(previous?.alternatives, alternatives)) {
    submit(RECOMMENDATION_SOURCE_ID, { type: 'FeatureCollection',
      features: alternatives.flatMap(route => routeLines(route, undefined, false)) });
  }
  return { plan: displayed, preview, editable, alternatives, labelIds, pointKeys, dragLeg, drag };
}

function sameItems<T>(previous: readonly T[] | undefined, next: readonly T[]): boolean {
  return previous === next || previous?.length === next.length && next.every((item, index) => item === previous[index]);
}

function samePreview(previous: RouteDragPreview | undefined, next: RouteDragPreview | undefined): boolean {
  if (previous === next) return true;
  if (!previous || !next || previous.revision !== next.revision || previous.snapped !== next.snapped ||
    previous.coordinate[0] !== next.coordinate[0] || previous.coordinate[1] !== next.coordinate[1]) return false;
  return sameTarget(previous, next);
}

function sameTarget(previous: RouteDragPreview | undefined, next: RouteDragPreview): boolean {
  return previous?.target.kind === 'waypoint' && next.target.kind === 'waypoint'
    ? previous.target.entryId === next.target.entryId
    : previous?.target.kind === 'leg' && next.target.kind === 'leg' && previous.target.afterEntryId === next.target.afterEntryId;
}
