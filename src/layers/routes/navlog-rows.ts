import { trueTrack, type FlightLegPerformance, type RouteLeg, type RouteTrip } from '@zlayer/domain';
import { magneticBearing, magneticField, type MagneticModel } from '../../core/geo/magnetic-model';

export type NavLogRow = ReturnType<typeof navLogRows>['rows'][number];

/** Formatting and magnetic conversion are needed only in the drawer. */
export function navLogRows(trip: RouteTrip, model: MagneticModel | null, time = Date.now()) {
  let previousSection = '';
  const rows = trip.steps.map(({ leg, gap, ...step }) => {
    const { waypoint, performance } = step;
    const sectionLabel = waypoint.owners.map(owner => owner.kind === 'approach'
      ? `${owner.source.token} · ${owner.ident}` : owner.ident).join(' · ');
    const sectionKey = `${waypoint.source.entryId}:${sectionLabel}:${waypoint.approachPhase ?? ''}`;
    const section = sectionLabel && sectionKey !== previousSection
      ? `${waypoint.approachPhase === 'missed' ? 'Missed approach · ' : ''}${sectionLabel}` : '';
    previousSection = sectionKey;
    const { course, heading } = leg ? legNavigation(leg, performance, model, time) : { course: '—', heading: '—' };
    return { ...step, section, course, heading, groundspeedKt: performance?.groundspeedKt ?? null,
      gap: gap === 'vectors' ? 'Vectors to final · distance unknown' : gap ? 'Unmeasured segment' : '' };
  });
  const { landingIndex, arrival, incomplete } = trip;
  return { rows, arrival, incomplete, landingIndex, destination: landingIndex < 0 ? rows.at(-1) : rows[landingIndex] };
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
