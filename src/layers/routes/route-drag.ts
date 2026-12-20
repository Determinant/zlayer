import type { Map as MapLibreMap, MapGeoJSONFeature, MapMouseEvent, MapTouchEvent } from 'maplibre-gl';
import type { GeoPointFeature } from '@zlayer/contracts';
import { sameFeature, routeCoordinateFeature, type RouteEditTarget, type RoutePlan } from '@zlayer/domain';
import { MAP_DRAG_THRESHOLD_PX, isPointFeature, type MapPointFeature } from '../../core/map/selection';
import { ROUTE_LEG_HIT_LAYER_ID, ROUTE_WAYPOINT_HIT_LAYER_ID, ROUTE_SOURCE_ID } from './map-contract';
import type { RouteEditingActions, RouteMapEditing } from './public';
import { routeEditTarget } from './editing';
import { routeMarkerFeature } from './selection';
import { unwrapRouteCoordinates } from './geometry';
import { routeSnapFeature, ROUTE_SNAP_RADIUS_PX, type RouteSnap } from './snapping';
import { renderedSnapBounds } from './snap-bounds';

export type RouteDragOptions = {
  route: () => RoutePlan;
  canEditRoute: () => boolean;
  preview: RouteMapEditing;
  actions: RouteEditingActions;
};

type DragContext = RouteDragOptions & {
  interactiveLayerIds: () => string[];
  resolveFeature: ((feature: GeoPointFeature) => GeoPointFeature) | undefined;
  toPointFeature(feature: MapPointFeature): GeoPointFeature;
  cancelLongPress(): void;
  suppressClick(): void;
};

type RouteDragState = {
  target: RouteEditTarget;
  revision: number;
  pointer: 'mouse' | 'touch';
  excludedFeatures: GeoPointFeature[];
  snap: RouteSnap | undefined;
  coordinate: GeoPointFeature | undefined;
  allowCoordinateDrop: boolean;
  dragPanWasEnabled: boolean;
  touchZoomWasEnabled: boolean;
  startPoint: [number, number];
  lastPoint: [number, number];
  distancePx: number;
  active: boolean;
};

const REMOVE_DISTANCE_PX = 28;

export class RouteDrag {
  #drag: RouteDragState | undefined;

  constructor(private readonly map: MapLibreMap, private readonly options: DragContext) {}

  get displayedPlan() { return this.options.route(); }
  get editablePlan() { return this.options.canEditRoute() ? this.displayedPlan : undefined; }
  get pointer() { return this.#drag?.pointer; }

  cancel() {
    if (!this.#drag) return;
    this.#finish(false);
    this.options.cancelLongPress();
  }

  start(event: MapMouseEvent | MapTouchEvent): void {
    // GeoJSON hit features can lag behind comparison state while the worker updates.
    if (!this.options.canEditRoute()) return;
    if ('points' in event && event.points.length !== 1) {
      this.cancel();
      return;
    }
    if (!('points' in event) && event.originalEvent.button !== 0) return;
    const target = this.target(event.point);
    if (target) this.#beginRouteDrag(event, target);
  }

  target(point: MapMouseEvent['point']): RouteEditTarget | undefined {
    if (!this.options.canEditRoute()) return undefined;
    const layers = [ROUTE_WAYPOINT_HIT_LAYER_ID, ROUTE_LEG_HIT_LAYER_ID].filter(id => this.map.getLayer(id));
    if (!layers.length) return undefined;
    const targets = this.map.queryRenderedFeatures(point, { layers });
    const route = this.options.route();
    // Endpoint hit areas overlap the leg. Always move an existing waypoint there.
    const waypoint = targets.find((feature) => feature.layer.id === ROUTE_WAYPOINT_HIT_LAYER_ID);
    if (waypoint) return routeEditTarget(waypoint.properties, route);
    const leg = targets.find(feature => feature.layer.id === ROUTE_LEG_HIT_LAYER_ID);
    return leg ? routeEditTarget(leg.properties, route) : undefined;
  }

  #beginRouteDrag(
    event: MapMouseEvent | MapTouchEvent,
    identity: RouteEditTarget,
  ): void {
    if (this.#drag) return;
    const route = this.options.route();
    const leg = identity.kind === 'leg' ? route.legs.find(leg => leg.edit?.afterEntryId === identity.afterEntryId) : undefined;
    const waypoint = identity.kind === 'waypoint' ? route.waypoints.find(point => point.edit?.entryId === identity.entryId) : undefined;
    event.preventDefault();
    const dragPanWasEnabled = this.map.dragPan.isEnabled();
    const touchZoomWasEnabled = this.map.touchZoomRotate.isEnabled();
    if (dragPanWasEnabled) this.map.dragPan.disable();
    if (touchZoomWasEnabled) this.map.touchZoomRotate.disable();
    this.#drag = {
      target: identity,
      revision: route.revision,
      pointer: 'points' in event ? 'touch' : 'mouse',
      excludedFeatures: leg ? [leg.from.feature, leg.to.feature] : waypoint ? [waypoint.feature] : [],
      snap: undefined,
      coordinate: undefined,
      allowCoordinateDrop: identity.kind === 'leg' || waypoint?.feature.properties.kind === 'coordinate',
      dragPanWasEnabled,
      touchZoomWasEnabled,
      startPoint: [event.point.x, event.point.y],
      lastPoint: [event.point.x, event.point.y],
      distancePx: 0,
      active: false,
    };
    this.map.getCanvas().style.cursor = 'grabbing';
  }

  move(event: MapMouseEvent | MapTouchEvent): void {
    const drag = this.#drag;
    if (!drag || drag.pointer !== ('points' in event ? 'touch' : 'mouse')) return;
    if ('points' in event && event.points.length !== 1) {
      this.cancel();
      return;
    }
    if (!this.options.canEditRoute() || drag.revision !== this.options.route().revision) {
      this.cancel();
      return;
    }
    drag.distancePx = Math.hypot(
      event.point.x - drag.startPoint[0],
      event.point.y - drag.startPoint[1],
    );
    if (!drag.active && drag.distancePx < MAP_DRAG_THRESHOLD_PX) return;
    drag.active = true;
    this.options.cancelLongPress();
    drag.lastPoint = [event.point.x, event.point.y];
    drag.snap = this.#nearestSnapFeature(event, drag);
    const candidate = drag.snap?.feature;
    drag.coordinate = !candidate && drag.allowCoordinateDrop
      ? routeCoordinateFeature([event.lngLat.lng, event.lngLat.lat]) : undefined;
    const coordinate = candidate?.geometry.coordinates ?? [event.lngLat.lng, event.lngLat.lat];
    this.options.preview({ route: this.options.route(), preview: {
      target: drag.target, revision: drag.revision, coordinate, snapped: candidate !== undefined,
    } });
  }

  end(event: MapMouseEvent | MapTouchEvent): void {
    const drag = this.#drag;
    if (!drag || drag.pointer !== ('points' in event ? 'touch' : 'mouse')) return;
    if (!('points' in event) && event.originalEvent.button !== 0) return;
    const canvas = this.map.getCanvas();
    // Touch events stay targeted at the canvas even when the finger leaves it.
    if ('points' in event && (event.originalEvent.touches.length !== 0 || event.points.length !== 1) ||
      event.point.x < 0 || event.point.y < 0 || event.point.x > canvas.clientWidth || event.point.y > canvas.clientHeight) {
      this.cancel();
      return;
    }
    // Preserve the preview at an unchanged pointer position: a source/label
    // refresh must not choose a new drop target only on release. A release can
    // update an active drag's final position, but cannot start an unseen edit.
    if (drag.active && (event.point.x !== drag.lastPoint[0] || event.point.y !== drag.lastPoint[1])) {
      this.move(event);
    }
    this.#finish();
  }

  #finish(commit = true): void {
    const drag = this.#drag;
    if (!drag) return;
    const route = this.editablePlan;
    commit = commit && drag.revision === route?.revision;
    this.#drag = undefined;
    if (drag.dragPanWasEnabled) this.map.dragPan.enable();
    if (drag.touchZoomWasEnabled) this.map.touchZoomRotate.enable();
    this.map.getCanvas().style.cursor = '';
    // A provider or renderer may have revoked its commands before notifying us.
    if (route) this.options.preview({ route });
    // Clearing the preview can fail and synchronously revoke the editing capability.
    commit = commit && this.options.canEditRoute();
    // Tile properties suffice for the drag preview. Restore the full reference
    // only for a committed drop, never once per candidate on every move event.
    const candidate = drag.snap?.feature;
    const dropFeature = commit && drag.active && candidate && route
      ? routeMarkerFeature(route, candidate) ?? this.options.resolveFeature?.(candidate) ?? candidate : drag.coordinate;
    if (commit && drag.active && drag.target.kind === 'leg' && dropFeature) {
      this.options.actions.insert(drag.target.afterEntryId, dropFeature);
    }
    if (commit && drag.active && drag.target.kind === 'waypoint') {
      if (dropFeature) {
        this.options.actions.replace(drag.target.entryId, dropFeature);
      } else if (drag.distancePx >= REMOVE_DISTANCE_PX) {
        this.options.actions.remove(drag.target.entryId);
      }
    }
    if (drag.active) this.options.suppressClick();
  }

  #nearestSnapFeature(event: MapMouseEvent | MapTouchEvent, drag: RouteDragState): RouteSnap | undefined {
    const { x, y } = event.point;
    const layers = this.options.interactiveLayerIds();
    const features = this.map.queryRenderedFeatures(
      [[x - ROUTE_SNAP_RADIUS_PX, y - ROUTE_SNAP_RADIUS_PX], [x + ROUTE_SNAP_RADIUS_PX, y + ROUTE_SNAP_RADIUS_PX]],
      { layers },
    ).filter(isPointFeature);
    const candidates = features
      // A GPS marker has no feature ID, and its preview has already moved away
      // from the original coordinate. Exclude it by entry identity before stripping
      // editing properties, so it cannot snap to its own marker or label.
      .filter(feature => !(drag.target.kind === 'waypoint' && feature.source === ROUTE_SOURCE_ID &&
        feature.properties.editEntryId === drag.target.entryId))
      .map(this.options.toPointFeature)
      .filter(feature => !drag.excludedFeatures.some(excluded => sameFeature(feature, excluded)));
    const coordinate = (feature: GeoPointFeature) =>
      unwrapRouteCoordinates([feature.geometry.coordinates], event.lngLat.lng)[0]!;
    const project = (feature: GeoPointFeature) => this.map.project(coordinate(feature));
    return routeSnapFeature(candidates, drag.snap, feature => {
      const anchor = project(feature);
      return [x - anchor.x, y - anchor.y];
    }, feature => {
      const matches = (candidate: MapGeoJSONFeature) => isPointFeature(candidate) && sameFeature(feature, this.options.toPointFeature(candidate));
      const sources = new Set(features.filter(matches).map(candidate => candidate.source));
      // Include the target's other icon/label layers, without scanning unrelated
      // navigation sources while measuring its captured hit area.
      const targetLayers = layers.filter(id => {
        const source = this.map.getLayer(id)?.source;
        return source !== undefined && sources.has(source);
      });
      return renderedSnapBounds(this.map, feature, targetLayers, coordinate(feature), matches);
    });
  }
}
