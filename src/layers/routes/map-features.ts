import type { GeoPointFeature, NavigationLayerId, PointGeometry } from '@zlayer/contracts';
import { greatCircleCoordinates, routeLegCoordinates, routePointLabel, type RouteLeg, type RoutePlan, type RouteWaypoint } from '@zlayer/domain';
import type { RouteDragPreview } from './public';
import { unwrapRouteCoordinates } from './geometry';
import { routeEditProperties } from './editing';
import type { routePointKeys } from './selection';
import { mapPointProperties } from '../../core/map/label';
import { formatWaypointLabel } from '../../core/format/coordinates';

type RouteProperties = GeoPointFeature['properties'] & {
  routeKind: 'leg' | 'planning-connection' | 'waypoint' | 'insert-preview' | 'approach-extension' | 'approach-hold' | 'approach-missed' | 'approach-intercept' | 'approach-procedure-turn' | 'hold-direction';
  ident?: string;
  navigationLayer?: NavigationLayerId;
  editKind?: 'leg' | 'waypoint';
  editEntryId?: string;
  planRevision?: number;
  routeLegId?: string;
  dragPreviewKey?: string;
  dragging?: boolean;
  snapped?: boolean;
  procedurePreview?: boolean;
  approachPhase?: 'approach' | 'missed';
  approachPoint?: boolean;
  approachRole?: string;
  holdLabelOnRight?: boolean;
  holdBearing?: number;
};

type RouteGeometry =
  | PointGeometry
  | { type: 'LineString'; coordinates: PointGeometry['coordinates'][] };

type RouteFeature = {
  type: 'Feature';
  id?: string;
  geometry: RouteGeometry;
  properties: RouteProperties;
};

type RouteFeatureCollection = {
  type: 'FeatureCollection';
  features: RouteFeature[];
};

export function routeLines(plan: RoutePlan, preview: RouteDragPreview | undefined, editable: boolean) {
  const features: RouteFeature[] = [];
  for (const leg of plan.legs) features.push(legFeature(leg, plan.revision, preview, editable));
  for (const { from, to, start } of plan.planningConnections ?? []) features.push({ type: 'Feature',
    geometry: { type: 'LineString', coordinates: unwrapRouteCoordinates(greatCircleCoordinates(start ?? waypointCoordinate(from, preview), waypointCoordinate(to, preview))) },
    properties: { routeKind: 'planning-connection' } });
  for (const extension of plan.approachExtensions ?? []) features.push({ type: 'Feature',
    geometry: { type: 'LineString', coordinates: unwrapRouteCoordinates(extension) }, properties: { routeKind: 'approach-extension' } });
  for (const depiction of plan.approachDepictions ?? []) {
    features.push({ type: 'Feature',
      geometry: { type: 'LineString', coordinates: unwrapRouteCoordinates(depiction.coordinates) },
      properties: { routeKind: `approach-${depiction.kind}`, approachPhase: depiction.phase } });
  }
  return features;
}

export function routeData(plan?: RoutePlan, preview?: RouteDragPreview, editable = true,
  pointKeys?: ReturnType<typeof routePointKeys>): RouteFeatureCollection {
  if (!plan) return { type: 'FeatureCollection', features: [] };
  if (preview?.revision !== plan.revision) preview = undefined;
  const features = routeLines(plan, preview, editable);
  for (const depiction of plan.approachDepictions ?? []) {
    if (depiction.kind === 'hold' && depiction.arrow) features.push({ type: 'Feature',
      geometry: { type: 'Point', coordinates: depiction.arrow.coordinate },
      properties: { routeKind: 'hold-direction', holdBearing: depiction.arrow.bearing } });
  }
  for (const waypoint of plan.waypoints) {
    const isDragging = waypoint.edit !== undefined &&
      preview?.target.kind === 'waypoint' &&
      preview.target.entryId === waypoint.edit.entryId;
    features.push({
      type: 'Feature',
      ...(waypoint.feature.id === undefined ? {} : { id: waypoint.feature.id }),
      geometry: {
        type: 'Point',
        coordinates: isDragging
          ? preview!.coordinate
          : waypoint.feature.geometry.coordinates,
      },
      properties: {
        ...mapPointProperties(waypoint.feature),
        ...(editable ? { routePointId: pointKeys!.get(waypoint) } : {}),
        routeKind: 'waypoint',
        ident: waypoint.ident,
        // The offline map font includes Latin-1; use its apostrophe for minutes.
        displayIdent: formatWaypointLabel(routePointLabel(waypoint)).replaceAll('′', "'"),
        ...((waypoint.approachRole || waypoint.procedureConstraint) ? { approachRole: [waypoint.approachRole, waypoint.procedureConstraint].filter(Boolean).join("\n") } : {}),
        ...(waypoint.approachHold?.inboundCourse === undefined ? {} : { holdLabelOnRight: waypoint.approachHold.inboundCourse < 180 }),
        ...(waypoint.owners.some(owner => owner.kind === 'approach') ? { approachPoint: true } : {}),
        navigationLayer: waypoint.layer,
        ...(!editable || !waypoint.edit ? {} : routeEditProperties(waypoint.edit, plan.revision)),
        dragging: isDragging,
        snapped: isDragging ? preview!.snapped : false,
      },
    });
  }
  return { type: 'FeatureCollection', features };
}

function waypointCoordinate(point: RouteWaypoint, preview?: RouteDragPreview): PointGeometry['coordinates'] {
  return preview?.target.kind === 'waypoint' && preview.target.entryId === point.edit?.entryId
    ? preview.coordinate : point.feature.geometry.coordinates;
}

export function legFeature(leg: RouteLeg, revision: number, preview?: RouteDragPreview, editable = true): RouteFeature {
  const from = waypointCoordinate(leg.from, preview), to = waypointCoordinate(leg.to, preview);
  const coordinates = [from];
  if (preview?.target.kind === 'leg' && preview.target.afterEntryId === leg.edit?.afterEntryId) {
    coordinates.push(preview.coordinate);
  }
  coordinates.push(to);
  const path = leg.geometry ?? (preview ? coordinates.slice(1).flatMap((coordinate, index) =>
    greatCircleCoordinates(coordinates[index]!, coordinate).slice(index ? 1 : 0)) : routeLegCoordinates(leg));
  const id = routeLegId(leg, revision);
  return {
    type: 'Feature',
    geometry: { type: 'LineString', coordinates: unwrapRouteCoordinates(path) },
    properties: {
      routeKind: 'leg',
      ...(id === undefined ? {} : { routeLegId: id }),
      ...(leg.approachPhase ? { approachPhase: leg.approachPhase } : {}),
      ...(!leg.owners.some(owner => owner.kind === 'procedure') ? {} : { procedurePreview: true }),
      ...(!editable || !leg.edit ? {} : routeEditProperties(leg.edit, revision)),
    },
  };
}

export function routeLegId(leg: RouteLeg, revision: number): string | undefined {
  return leg.edit ? `${revision}:${leg.edit.afterEntryId}` : undefined;
}

export function dragPreviewKey(id: string, preview: RouteDragPreview): string {
  return JSON.stringify([id, preview.coordinate, preview.snapped]);
}
