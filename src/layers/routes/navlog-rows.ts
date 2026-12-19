import { calculateFlightProfile, DEFAULT_ROUTE_PROFILE, stillAirLegs, trueTrack,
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
  const intent = plan.profile ?? DEFAULT_ROUTE_PROFILE;
  const metrics = performance.length ? performance : stillAirLegs(profile, intent);
  const unknown = { minutes: null, gallons: null };
  let totalNm = 0, previousSection = '';
  let totalConsumption: ProfileConsumption = { minutes: 0, gallons: 0 };
  const sum = (a: ProfileConsumption, b: ProfileConsumption): ProfileConsumption => ({
    minutes: a.minutes === null || b.minutes === null ? null : a.minutes + b.minutes,
    gallons: a.gallons === null || b.gallons === null ? null : a.gallons + b.gallons,
  });
  const rows: NavLogRow[] = profile.points.map(({ point: waypoint, incomingIndex: i }, index) => {
    const path = i === undefined ? undefined : profile.legs[i];
    const leg = path?.routeLegIndex === undefined ? undefined : plan.legs[path.routeLegIndex];
    const flight = leg && i !== undefined ? metrics[i] : undefined;
    const previous = profile.points[index - 1]?.point;
    const approach = plan.entries[waypoint.source.tokenIndex]?.approach;
    const firstApproachPoint = waypoint.approachPhase === 'approach' &&
      (!previous?.approachPhase || previous.source.entryId !== waypoint.source.entryId);
    const vectors = firstApproachPoint && approach?.entry?.transitionId === 'vectors';
    const gap = vectors ? 'Vectors to final · distance unknown'
      : path?.estimated ? 'Unmeasured segment' : '';
    const sectionLabel = waypoint.owners.map(owner => owner.kind === 'approach'
      ? `${owner.source.token} · ${owner.ident}` : owner.ident).join(' · ');
    const sectionKey = `${waypoint.source.entryId}:${sectionLabel}:${waypoint.approachPhase ?? ''}`;
    const section = sectionLabel && sectionKey !== previousSection
      ? `${waypoint.approachPhase === 'missed' ? 'Missed approach · ' : ''}${sectionLabel}` : '';
    previousSection = sectionKey;
    const distance = leg?.distanceNm ?? null;
    const legConsumption = flight ?? unknown;
    // Even a zero-distance join breaks the trip if its two crossings conflict.
    if (gap || path && !path.path.length) totalConsumption = unknown;
    else if (leg) totalConsumption = sum(totalConsumption, legConsumption);
    totalNm += distance ?? 0;
    const { course, heading } = leg ? legNavigation(leg, flight, model, time) : { course: '—', heading: '—' };
    return { waypoint, section, gap, course, heading, ...(flight ? { performance: flight } : {}),
      groundspeedKt: flight?.groundspeedKt ?? null,
      distanceNm: distance, totalNm, legConsumption, totalConsumption };
  });
  // The log continues through the missed approach. Only a trailing missed
  // segment has a different endpoint for the bar's trip totals.
  const last = rows.at(-1);
  const landingIndex = last?.waypoint.approachPhase === 'missed' ? rows.findIndex(row =>
    row.waypoint.approachLandingEnd && row.waypoint.source.entryId === last.waypoint.source.entryId) : -1;
  const destinationIndex = landingIndex >= 0 ? landingIndex : rows.length - 1;
  const destination = rows[destinationIndex];
  const arrivalLeg = profile.points[destinationIndex]?.incomingIndex;
  const arrival = arrivalLeg === undefined ? undefined : profile.legs[arrivalLeg]?.arrivalStatus;
  return { rows, destination, arrival, landingIndex, incomplete: plan.issues.length > 0 || plan.procedures.length > 0 ||
    !!plan.approachDepictions?.length || rows.some(row => row.gap !== '') };
}

export function elapsedTime(value: number | null) {
  if (value === null) return '—';
  const minutes = Math.round(value);
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
}

function legNavigation(leg: RouteLeg, flight: FlightLegPerformance | undefined, model: MagneticModel | null, time: number) {
  const unavailable = { course: '—', heading: '—' };
  // A curved/composite path has no single course. Its distance still comes from the full geometry.
  if (leg.geometry && leg.geometry.length > 2) return { course: 'Varies', heading: flight?.blocked ? '—' : 'Varies' };
  const [start, end] = leg.geometry ?? [leg.from.feature.geometry.coordinates, leg.to.feature.geometry.coordinates];
  if (!start || !end || Math.abs(start[1]) === 90) return unavailable;
  const bearing = trueTrack(start, end);
  if (!Number.isFinite(bearing)) return unavailable;
  const course = formatCourse(bearing, 'T');
  // Without aircraft performance the only available heading is the initial bearing.
  const heading = flight ? flight.headingTrue : bearing;
  if (flight?.blocked || heading === null) return { course, heading: '—' };
  if (model && flight?.headingSamples?.length) {
    let east = 0, north = 0;
    for (const { coordinate, eastMinutes, northMinutes } of flight.headingSamples) {
      const field = magneticField(model, coordinate, 0, time);
      if (!field || field.horizontal < 6000) return { course, heading: formatCourse(heading, 'T') };
      // Rotate each vector into its local magnetic frame before averaging.
      east += (eastMinutes * field.north - northMinutes * field.east) / field.horizontal;
      north += (northMinutes * field.north + eastMinutes * field.east) / field.horizontal;
    }
    return { course, heading: formatCourse(Math.atan2(east, north) * 180 / Math.PI, 'M') };
  }
  const field = model ? magneticField(model, start, 0, time) : null;
  return { course, heading: field && field.horizontal >= 6000
    ? formatCourse(magneticBearing(heading, field.declination), 'M') : formatCourse(heading, 'T') };
}

function formatCourse(course: number, reference: 'M' | 'T'): string {
  return `${String((Math.round(course) + 360) % 360).padStart(3, '0')}°${reference}`;
}
