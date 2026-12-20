import type { Map as MapLibreMap, MapEventType, MapMouseEvent, MapTouchEvent } from 'maplibre-gl';
import type { GeoPointFeature } from '@zlayer/contracts';
import { featureKey, sameFeature, routeCoordinateFeature, restoreRouteCoordinate } from '@zlayer/domain';
import { MAP_DRAG_THRESHOLD_PX, isPointFeature, type MapPointFeature, type MapContextAction, type NearbyFeature, type SelectFeature } from '../../core/map/selection';
import { ROUTE_SOURCE_ID } from '../../layers/routes/map-contract';
import { RouteDrag, type RouteDragOptions } from '../../layers/routes/route-drag';
import { routeMarkerFeature, routePointKey } from '../../layers/routes/selection';
import { unwrapRouteCoordinates } from '../../layers/routes/geometry';

type GestureOptions = {
  toolActive?: () => boolean;
  interactiveLayerIds: () => string[];
  resolveFeature?: (feature: GeoPointFeature) => GeoPointFeature;
  onSelect: SelectFeature;
  contextActions?: (point: { x: number; y: number }) => MapContextAction[];
  /** Area inspection applies when no point is hit and shares route/tool click suppression. */
  primaryAction?: (point: { x: number; y: number }) => MapContextAction | undefined;
  onChooseNearby?: (features: NearbyFeature[], point: { x: number; y: number }, actions?: MapContextAction[]) => void;
  onCloseNearby?: () => void;
};

const NEARBY_RADIUS_PX = 30;
const LONG_PRESS_MS = 550;

export class MapGestures {
  readonly #map: MapLibreMap;
  #drag: RouteDrag | undefined;
  #suppressClick = false;
  #suppressClickTimer: number | undefined;
  #nearbyLongPress: { point: [number, number]; timer: number } | undefined;
  #contextMenuHandledUntil = 0;
  #longPressHandled = false;
  readonly #unbind: Array<() => void> = [];

  constructor(map: MapLibreMap, private readonly options: GestureOptions) {
    this.#map = map;
    const on = <T extends keyof MapEventType>(type: T, listener: (event: MapEventType[T]) => void) => {
      map.on(type, listener);
      this.#unbind.push(() => { map.off(type, listener); });
    };
    // A new physical press starts a new click sequence. Compatibility mouse
    // events after a touch release do not emit another pointerdown.
    const canvas = map.getCanvas();
    const pointerDown = (event: PointerEvent) => {
      if (event.isPrimary && event.button === 0) this.#clearClickSuppression();
    };
    canvas.addEventListener('pointerdown', pointerDown);
    this.#unbind.push(() => canvas.removeEventListener('pointerdown', pointerDown));
    on('click', (event) => this.#selectFeature(event));
    on('movestart', event => {
      if (!(event as typeof event & { gpsCamera?: boolean }).gpsCamera) this.options.onCloseNearby?.();
    });
    on('contextmenu', (event) => {
      event.preventDefault();
      this.#cancelNearbyLongPress();
      if (Date.now() < this.#contextMenuHandledUntil) return;
      this.#contextAction(event.point);
    });
    on('mousedown', (event) => this.#startDrag(event));
    on('touchstart', (event) => { this.#startDrag(event); this.#startNearbyLongPress(event); });
    on('mousemove', (event) => {
      this.#drag?.move(event);
      this.#setPointerCursor(event);
    });
    on('touchmove', (event) => { this.#drag?.move(event); this.#cancelNearbyLongPressIfMoved(event); });
    on('mouseup', (event) => this.#drag?.end(event));
    // MapLibre's touchend points are changedTouches, not the remaining touches.
    on('touchend', (event) => {
      this.#drag?.end(event);
      this.#cancelNearbyLongPress();
      if (this.#longPressHandled) {
        // The compatibility mouse events from this release would steal focus
        // from the new menu or activate a control underneath the finger.
        if (event.originalEvent.cancelable) event.originalEvent.preventDefault();
        this.#suppressNextClick();
        this.#contextMenuHandledUntil = Date.now() + 400;
        this.#longPressHandled = false;
      }
    });
    on('touchcancel', event => this.#finishDragOutsideMap(event.originalEvent));
    window.addEventListener('mouseup', this.#finishDragOutsideMap);
    window.addEventListener('touchend', this.#finishDragOutsideMap);
    window.addEventListener('touchcancel', this.#finishDragOutsideMap);
    window.addEventListener('blur', this.#cancelGesture);
    window.addEventListener('keydown', this.#cancelOnEscape);
  }

  setRoutes(routes: RouteDragOptions | undefined) {
    this.cancelInteractions();
    this.#drag = routes && new RouteDrag(this.#map, { ...routes, toPointFeature,
      interactiveLayerIds: this.options.interactiveLayerIds, resolveFeature: this.options.resolveFeature,
      cancelLongPress: () => this.#cancelNearbyLongPress(), suppressClick: () => this.#suppressNextClick(),
    });
  }

  get dragging(): boolean { return this.#drag?.pointer !== undefined; }
  cancelInteractions(): void { this.#cancelGesture(); }
  cancelRouteDrag(): void { this.#drag?.cancel(); }

  #startDrag(event: MapMouseEvent | MapTouchEvent) {
    if (!this.options.toolActive?.()) this.#drag?.start(event);
  }

  destroy(): void {
    this.#cancelGesture();
    this.options.onCloseNearby?.();
    for (const unbind of this.#unbind.splice(0)) unbind();
    if (this.#suppressClickTimer !== undefined) window.clearTimeout(this.#suppressClickTimer);
    window.removeEventListener('mouseup', this.#finishDragOutsideMap);
    window.removeEventListener('touchend', this.#finishDragOutsideMap);
    window.removeEventListener('touchcancel', this.#finishDragOutsideMap);
    window.removeEventListener('blur', this.#cancelGesture);
    window.removeEventListener('keydown', this.#cancelOnEscape);
  }

  #selectFeature(event: MapMouseEvent): void {
    if (this.options.toolActive?.()) return;
    if ((event.originalEvent?.button ?? 0) !== 0) return;
    if (this.#suppressClick) {
      this.#clearClickSuppression();
      return;
    }
    const features = this.#map.queryRenderedFeatures(event.point, {
      layers: this.options.interactiveLayerIds(),
    });
    const feature = features.find(isPointFeature);
    const action = !feature ? this.options.primaryAction?.(event.point) : undefined;
    if (action) {
      this.options.onCloseNearby?.();
      action.select();
      return;
    }
    const pointId = feature?.source === ROUTE_SOURCE_ID && typeof feature.properties.routePointId === 'string'
      ? feature.properties.routePointId : undefined;
    this.options.onSelect(feature ? this.#resolveFeature(feature) : undefined, pointId);
  }

  #showNearby(point: MapMouseEvent['point']): void {
    const nearby: NearbyFeature[] = [];
    const coordinate = this.#map.unproject(point);
    const longitude = coordinate.lng;
    // A comparison can display a different plan. Only committed occurrences
    // carry editable point IDs and the nearby menu's “On route” label.
    const route = this.#drag?.editablePlan;
    if (route) {
      for (const [routeIndex, waypoint] of route.waypoints.entries()) {
        if (this.#featureDistance(waypoint.feature, point, longitude) <= NEARBY_RADIUS_PX) {
          nearby.push({ feature: waypoint.feature, routePointId: routePointKey(waypoint), routeIndex });
        }
      }
    }
    const features = this.#map.queryRenderedFeatures([
      [point.x - NEARBY_RADIUS_PX, point.y - NEARBY_RADIUS_PX],
      [point.x + NEARBY_RADIUS_PX, point.y + NEARBY_RADIUS_PX],
    ], { layers: this.options.interactiveLayerIds() })
      .filter(isPointFeature);
    const seen = new Set<string>();
    const unique = new Map<string, GeoPointFeature>();
    for (const hit of features) {
      // A symbol and its label can both hit the same point.
      const { mapFeatureId, dataSourceKey, dataRevision, routePointId } = hit.properties;
      const id = mapFeatureId ?? hit.id;
      if (typeof id === 'string') {
        const key = JSON.stringify([hit.source, id, dataSourceKey, dataRevision, routePointId]);
        if (seen.has(key)) continue;
        seen.add(key);
      }
      const feature = this.#resolveFeature(hit);
      if (nearby.some(candidate => sameFeature(candidate.feature, feature))) continue;
      unique.set(featureKey(feature), feature);
    }
    nearby.push(...[...unique.values()].map(feature => ({ feature })));
    const actions = this.options.contextActions?.(point) ?? [];
    if ((actions.length || nearby.length > 1 || nearby[0]?.routeIndex !== undefined) && this.options.onChooseNearby) {
      this.options.onChooseNearby(nearby.length ? nearby : [{ feature: routeCoordinateFeature([longitude, coordinate.lat]) }],
        { x: point.x, y: point.y }, actions);
    } else this.options.onSelect(nearby[0]?.feature ?? routeCoordinateFeature([longitude, coordinate.lat]), nearby[0]?.routePointId);
  }

  #contextAction(point: MapMouseEvent['point']): void {
    if (this.options.toolActive?.()) return;
    this.cancelRouteDrag();
    this.#showNearby(point);
  }

  #startNearbyLongPress(event: MapTouchEvent): void {
    this.#cancelNearbyLongPress();
    this.#longPressHandled = false;
    if (this.options.toolActive?.()) return;
    if (event.points.length !== 1) return;
    const point: [number, number] = [event.point.x, event.point.y];
    const timer = window.setTimeout(() => {
      this.#nearbyLongPress = undefined;
      this.#longPressHandled = true;
      this.#contextMenuHandledUntil = Date.now() + 1000;
      this.#contextAction({ x: point[0], y: point[1] } as MapMouseEvent['point']);
      this.#suppressNextClick();
    }, LONG_PRESS_MS);
    this.#nearbyLongPress = { point, timer };
  }

  #cancelNearbyLongPressIfMoved(event: MapTouchEvent): void {
    const pending = this.#nearbyLongPress;
    if (!pending || event.points.length !== 1 || Math.hypot(
      event.point.x - pending.point[0], event.point.y - pending.point[1]) >= MAP_DRAG_THRESHOLD_PX) {
      if (pending) this.#cancelNearbyLongPress();
    }
  }

  #cancelNearbyLongPress(): void {
    if (!this.#nearbyLongPress) return;
    window.clearTimeout(this.#nearbyLongPress.timer);
    this.#nearbyLongPress = undefined;
  }

  #setPointerCursor(event: MapMouseEvent): void {
    if (this.options.toolActive?.()) return;
    if (this.#drag?.pointer) {
      this.#map.getCanvas().style.cursor = 'grabbing';
      return;
    }
    const hasRouteTarget = this.#drag?.target(event.point) !== undefined;
    const hasFeature = this.#map.queryRenderedFeatures(event.point, {
      layers: this.options.interactiveLayerIds(),
    }).length > 0;
    this.#map.getCanvas().style.cursor = hasRouteTarget ? 'grab' : hasFeature ? 'pointer' : '';
  }

  #featureDistance(feature: GeoPointFeature, point: MapMouseEvent['point'], longitude: number): number {
    // Query geometry uses canonical longitudes; compare in the world copy under the pointer.
    const coordinate = unwrapRouteCoordinates([feature.geometry.coordinates], longitude)[0]!;
    const projected = this.#map.project(coordinate);
    return Math.hypot(projected.x - point.x, projected.y - point.y);
  }

  #resolveFeature(feature: MapPointFeature): GeoPointFeature {
    const point = toPointFeature(feature);
    if (feature.source === ROUTE_SOURCE_ID && this.#drag) {
      const original = routeMarkerFeature(this.#drag.displayedPlan, point, feature.properties.routePointId);
      if (original) return original;
    }
    return this.options.resolveFeature?.(point) ?? point;
  }

  #suppressNextClick(): void {
    this.#suppressClick = true;
    if (this.#suppressClickTimer !== undefined) {
      window.clearTimeout(this.#suppressClickTimer);
    }
    this.#suppressClickTimer = window.setTimeout(() => {
      this.#suppressClick = false;
      this.#suppressClickTimer = undefined;
    }, 400);
  }

  #clearClickSuppression(): void {
    this.#suppressClick = false;
    if (this.#suppressClickTimer !== undefined) window.clearTimeout(this.#suppressClickTimer);
    this.#suppressClickTimer = undefined;
  }

  #finishDragOutsideMap = (event: Event): void => {
    if (event.type === 'mouseup' && (this.#drag?.pointer !== 'mouse' || (event as MouseEvent).button !== 0)) return;
    if (event.type !== 'mouseup' && this.#drag?.pointer === 'mouse') return;
    // An in-map release already committed with its actual position. A release
    // reaching only the window must never commit the last in-map preview.
    this.#cancelGesture();
  };

  #cancelGesture = (): void => { this.cancelRouteDrag(); this.#cancelNearbyLongPress(); };
  #cancelOnEscape = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && (this.#drag?.pointer || this.#nearbyLongPress)) {
      event.preventDefault();
      this.#cancelGesture();
    }
  };
}

function toPointFeature(feature: MapPointFeature): GeoPointFeature {
  // Route markers also carry navigation data. Do not persist their transient
  // editing and label state when a selected/snapped point is reused in another route.
  const properties = { ...feature.properties };
  // Tile encoding can turn a string GeoJSON ID into 0. Recover the original
  // identity so named points still match their navigation data and route entries.
  const id = typeof properties.mapFeatureId === 'string' ? properties.mapFeatureId
    : typeof feature.id === 'string' ? feature.id : undefined;
  delete properties.mapFeatureId;
  if (feature.source === ROUTE_SOURCE_ID) {
    for (const key of ['routeKind', 'routePointId', 'navigationLayer', 'editKind', 'editEntryId', 'planRevision', 'dragging', 'snapped',
      'mapLabelKey', 'displayIdent', 'approachRole', 'holdLabelOnRight', 'approachPoint']) {
      delete properties[key];
    }
  }
  return restoreRouteCoordinate({
    type: 'Feature',
    ...(id === undefined ? {} : { id }),
    geometry: {
      type: 'Point',
      coordinates: feature.geometry.coordinates as [number, number],
    },
    // Tile queries return null-prototype properties that MapLibre's worker
    // serializer cannot accept when selection or route snapping reuses them.
    properties,
  });
}
