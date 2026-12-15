import { calculateFlightProfile, DEFAULT_ROUTE_PROFILE, distanceNm, profileLegConsumption, routeFlightSequence,
  type FlightProfile, type FlightLegPerformance, type ProfileConsumption, type RouteLeg, type RoutePlan, type RouteWaypoint } from '@zlayer/domain';
import { magneticBearing, magneticField, type MagneticModel } from '../../core/geo/magnetic-model';

export type NavLogRow = {
  waypoint: RouteWaypoint;
  section: string;
  gap: string;
  course: string;
  heading: string;
  performance?: FlightLegPerformance;
  groundspeedKt: number | null;
  distanceNm: number | null;
  totalNm: number;
  legConsumption: ProfileConsumption;
  totalConsumption: ProfileConsumption;
};

/** Use connected legs, keyed by occurrence: identifiers can repeat within one route. */
export function navLogRows(plan: RoutePlan, model: MagneticModel | null, time = Date.now(), profile: FlightProfile = calculateFlightProfile(plan), performance: readonly FlightLegPerformance[] = []) {
  const incoming = new Map<RouteWaypoint, RouteLeg[]>();
  for (const leg of plan.legs) {
    const legs = incoming.get(leg.to) ?? [];
    legs.push(leg);
    incoming.set(leg.to, legs);
  }
  const points = routeFlightSequence(plan);
  let totalNm = 0, previousSection = '';
  let totalConsumption: ProfileConsumption = { minutes: 0, gallons: 0 };
  const paths = new Map<RouteWaypoint, Map<RouteWaypoint, { index: number; consumption: ProfileConsumption }>>();
  profile.legs.forEach((leg, index) => {
    if (leg.hold || leg.estimated) return;
    let from = paths.get(leg.to);
    if (!from) { from = new Map(); paths.set(leg.to, from); }
    from.set(leg.from, { index, consumption: performance[index] ?? profileLegConsumption(leg, plan.profile ?? DEFAULT_ROUTE_PROFILE) });
  });
  const sum = (a: ProfileConsumption, b: ProfileConsumption): ProfileConsumption => ({
    minutes: a.minutes === null || b.minutes === null ? null : a.minutes + b.minutes,
    gallons: a.gallons === null || b.gallons === null ? null : a.gallons + b.gallons,
  });
  const rows: NavLogRow[] = points.map((waypoint, index) => {
    const legs = incoming.get(waypoint) ?? [];
    const previous = points[index - 1];
    const approach = plan.entries[waypoint.source.tokenIndex]?.approach;
    const firstApproachPoint = waypoint.approachPhase === 'approach' &&
      (!previous?.approachPhase || previous.source.entryId !== waypoint.source.entryId);
    const vectors = firstApproachPoint && approach?.entry?.transitionId === 'vectors';
    const coincident = previous?.ident === waypoint.ident &&
      distanceNm(previous.feature.geometry.coordinates, waypoint.feature.geometry.coordinates) < .01;
    const gap = vectors ? 'Vectors to final · distance unknown'
      : previous && !legs.length && !coincident ? 'Unmeasured segment' : '';
    const sectionLabel = waypoint.owners.map(owner => owner.kind === 'approach'
      ? `${owner.source.token} · ${owner.ident}` : owner.ident).join(' · ');
    const sectionKey = `${waypoint.source.entryId}:${sectionLabel}:${waypoint.approachPhase ?? ''}`;
    const section = sectionLabel && sectionKey !== previousSection
      ? `${waypoint.approachPhase === 'missed' ? 'Missed approach · ' : ''}${sectionLabel}` : '';
    previousSection = sectionKey;
    const distance = legs.length ? legs.reduce((sum, leg) => sum + leg.distanceNm, 0) : null;
    const legConsumption = legs.length ? legs.reduce((total, leg) => {
      return sum(total, paths.get(leg.to)?.get(leg.from)?.consumption ?? { minutes: null, gallons: null });
    }, { minutes: 0, gallons: 0 } as ProfileConsumption) : { minutes: null, gallons: null };
    if (index && !coincident || legs.length) totalConsumption = sum(totalConsumption, legConsumption);
    totalNm += distance ?? 0;
    const path = legs.length === 1 ? paths.get(legs[0]!.to)?.get(legs[0]!.from) : undefined;
    const flight = path && performance[path.index];
    const { course, heading } = legs.length === 1 ? legNavigation(legs[0]!, flight, model, time)
      : { course: legs.length > 1 ? 'Varies' : '—', heading: legs.length > 1 ? 'Varies' : '—' };
    return { waypoint, section, gap, course, heading, ...(flight ? { performance: flight } : {}),
      groundspeedKt: flight ? flight.groundspeedKt : distance !== null && legConsumption.minutes ? distance * 60 / legConsumption.minutes : null,
      distanceNm: distance, totalNm, legConsumption, totalConsumption };
  });
  return { rows, incomplete: plan.issues.length > 0 || plan.procedures.length > 0 ||
    !!plan.approachDepictions?.length || rows.some(row => row.gap !== '') };
}

function legNavigation(leg: RouteLeg, flight: FlightLegPerformance | undefined, model: MagneticModel | null, time: number) {
  const unavailable = { course: '—', heading: '—' };
  // A curved/composite path has no single course. Its distance still comes from the full geometry.
  if (leg.geometry && leg.geometry.length > 2) return { course: 'Varies', heading: flight?.blocked ? '—' : 'Varies' };
  const [start, end] = leg.geometry ?? [leg.from.feature.geometry.coordinates, leg.to.feature.geometry.coordinates];
  if (!start || !end) return unavailable;
  const rad = Math.PI / 180, delta = (end[0] - start[0]) * rad;
  const a = start[1] * rad, b = end[1] * rad;
  const x = Math.sin(delta) * Math.cos(b);
  const y = Math.cos(a) * Math.sin(b) - Math.sin(a) * Math.cos(b) * Math.cos(delta);
  if (Math.hypot(x, y) < 1e-10 || Math.abs(start[1]) === 90) return unavailable;
  const bearing = Math.atan2(x, y) / rad, course = formatCourse(bearing, 'T');
  // Wind changes heading, never the geometric true course. Convert only heading
  // to magnetic, once; missing magnetic data keeps an explicitly true heading.
  const heading = flight ? flight.headingTrue : bearing;
  if (flight?.blocked || heading === null) return { course, heading: '—' };
  const field = model ? magneticField(model, start, 0, time) : null;
  return { course, heading: field && field.horizontal >= 6000
    ? formatCourse(magneticBearing(heading, field.declination), 'M') : formatCourse(heading, 'T') };
}

function formatCourse(course: number, reference: 'M' | 'T'): string {
  return `${String((Math.round(course) + 360) % 360).padStart(3, '0')}°${reference}`;
}
