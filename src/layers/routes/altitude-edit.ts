import { profileLegKey, profilePointKey, type AltitudeTiming, type ClimbOverride, type CrossingAltitude, type FlightProfile, type LegProfileOverride,
  type ProfileLeg, type RouteProfileIntent, type RouteWaypoint } from '@zlayer/domain';

export type AltitudeRow = {
  key: string; crossing: CrossingAltitude | undefined; leg: ProfileLeg | undefined; override: LegProfileOverride | undefined;
  position: FlightProfile['points'][number]; planned: number | undefined;
};

// Ignore recalculated times and heights. Only changes to the edited occurrence,
// incoming leg or its authored/published inputs invalidate the form.
export function altitudeEditKey({ position, crossing, leg, override }: AltitudeRow, intent: RouteProfileIntent) {
  return JSON.stringify([position.point.procedureAltitude, position.ground, position.fieldFt, crossing,
    leg && profilePointKey(leg.from), leg?.estimated, override, intent.climbMode, intent.aircraft]);
}

/** The table and editor read the same occurrence, incoming leg and solved crossing. */
export function altitudeRows(profile: FlightProfile, intent: RouteProfileIntent) {
  const crossings = new Map(intent.crossings.map(c => [c.point, c]));
  const overrides = new Map(intent.legs.map(l => [profileLegKey(l.from, l.to), l]));
  const rows = new Map<RouteWaypoint, AltitudeRow>();
  for (const position of profile.points) {
    const { point, altitudeFt, anchorOnly } = position;
    const key = profilePointKey(point), leg = position.incomingIndex === undefined ? undefined : profile.legs[position.incomingIndex];
    rows.set(point, { key, crossing: crossings.get(key), leg,
      override: leg && overrides.get(profileLegKey(profilePointKey(leg.from), key)),
      position, planned: anchorOnly ? undefined : altitudeFt });
  }
  return rows;
}

export function crossingLabel(crossing: CrossingAltitude) {
  const ft = crossing.altitudeFt.toLocaleString('en-US');
  switch (crossing.relation) {
    case 'above': return `≥${ft}`;
    case 'below': return `≤${ft}`;
    case 'between': return `${ft}–${crossing.maximumAltitudeFt!.toLocaleString('en-US')}`;
    case 'level':
    case 'at': return ft;
  }
}

export function crossingFields(crossing?: CrossingAltitude) {
  if (!crossing) return { min: '', max: '' };
  return {
    min: crossing.relation === 'below' ? '' : String(crossing.altitudeFt),
    max: crossing.relation === 'above' ? '' : String(crossing.maximumAltitudeFt ?? crossing.altitudeFt),
  };
}

export function crossingFromFields(min: string, max: string, timing?: AltitudeTiming): Omit<CrossingAltitude, 'point'> | undefined {
  if (!min && !max) return undefined;
  if (!min) return { relation: 'below', altitudeFt: Number(max) };
  if (!max) return { relation: 'above', altitudeFt: Number(min) };
  if (Number(min) === Number(max)) return { relation: 'level', altitudeFt: Number(min), ...(timing ? { timing } : {}) };
  return { relation: 'between', altitudeFt: Number(min), maximumAltitudeFt: Number(max) };
}

/** Timing belongs to the destination crossing. Climb stays on the actual
 * incoming leg. Never drop an old leg target or limit on an unrelated edit. */
export function editAltitudes(intent: RouteProfileIntent, row: AltitudeRow, crossing: Omit<CrossingAltitude, 'point'> | undefined,
  climb: ClimbOverride | undefined, reset = false): RouteProfileIntent {
  const { key, leg, override } = row;
  const crossings = intent.crossings.filter(c => c.point !== key);
  if (crossing) crossings.push({ ...crossing, point: key });
  if (!leg) return { ...intent, crossings };
  const legs = intent.legs.filter(l => l !== override);
  if (!reset) {
    const previous: LegProfileOverride = { from: profilePointKey(leg.from), to: key, ...override };
    delete previous.climb;
    // While a legacy route is still resolving, Cruise must override a global Vy/Vx.
    const selected = climb?.mode === 'cruise' && (intent.climbMode ?? 'cruise') === 'cruise' ? undefined : climb;
    if (selected || previous.altitudeFt !== undefined || previous.minimumAltitudeFt !== undefined || previous.maximumAltitudeFt !== undefined)
      legs.push({ ...previous, ...(selected ? { climb: selected } : {}) });
  }
  return { ...intent, crossings, legs };
}
