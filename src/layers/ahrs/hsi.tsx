import { memo, useMemo, useState } from 'react';
import type { RoutePlan } from '@zlayer/domain';
import type { AhrsSnapshot } from './layer';
import { HSI_FULL_SCALE_NM, hsiLegs, legGuidance, nearestLeg, type HsiLeg } from './navigation';
import { magneticBearing, magneticField, type MagneticModel } from '../../core/geo/magnetic-model';

const degrees = (value: number | null) => value === null ? '—' : `${String(Math.round(value) % 360).padStart(3, '0')}°`;
const nm = (value: number | undefined) => value === undefined ? '—' : value < 100 ? value.toFixed(1) : Math.round(value).toString();
const legLabel = (leg: HsiLeg) => `${leg.approach ? `${leg.approach} · ` : ''}${leg.from} → ${leg.to}`;

/** Freeze stowed route calculations without losing the selected leg. */
export const Hsi = memo(function Hsi({ state, route, magneticModel }: {
  state: AhrsSnapshot; route?: Pick<RoutePlan, 'legs'> | undefined; active?: boolean;
  magneticModel?: MagneticModel | null | undefined;
}) {
  const legs = useMemo(() => hsiLegs(route?.legs ?? []), [route?.legs]);
  const omittedLegs = (route?.legs.length ?? 0) - legs.length;
  const [selection, setSelection] = useState('auto');
  const selected = legs.find(leg => leg.key === selection);
  const inertialLive = state.phase === 'ready' && state.attitude !== null && Number.isFinite(state.attitude.yaw) &&
    ['tracking', 'coasting', 'degraded'].includes(state.attitude.status);
  // Variation changes slowly: evaluate once per fix/height/day, not at IMU cadence.
  const longitude = state.position?.[0], latitude = state.position?.[1];
  const simulated = state.phase === 'simulator';
  // Simulator MSL height is not the ellipsoid height expected by WMM.
  const ellipsoidHeight = simulated ? null : state.altitude;
  const day = Math.floor(Date.now() / 86_400_000) * 86_400_000;
  const field = useMemo(() => magneticModel && longitude !== undefined && latitude !== undefined
    ? magneticField(magneticModel, [longitude, latitude], ellipsoidHeight, day) : null,
  [magneticModel, longitude, latitude, ellipsoidHeight, day]);
  const declination = field && field.horizontal >= 6000 && Math.abs(latitude!) < 90 ? field.declination : null;
  const direct = state.simulator?.heading;
  // Guidance geometry uses true north. A magnetic-only sample can still
  // drive the rose without variation, but cannot orient a true course or track.
  const heading = direct?.degrees ?? state.hsiHeading?.degrees ?? null;
  const trueHeading = direct?.magnetic
    ? declination === null ? null : (direct.degrees + declination + 360) % 360
    : heading;
  const magneticOnly = heading !== null && trueHeading === null;
  const headingValid = !!direct || (heading !== null && state.hsiHeading?.source === 'ahrs' && inertialLive &&
    state.warning !== 'Motion' &&
    state.attitude!.headingStatus === 'tracking' && state.attitude!.attitudeStd[2] <= 20 &&
    state.attitude!.status !== 'degraded' && Math.abs((heading - state.attitude!.yaw + 540) % 360 - 180) <= 5);
  // A healthy GPS/gyro display reference is usable but is still an estimate of
  // heading, not independent north alignment. Keep that limitation visible
  // without marking the entire working compass/CDI as failed.
  const estimatedHeadingUsable = heading !== null && state.hsiHeading?.source === 'gps' &&
    inertialLive && state.warning === '' && state.attitude!.status !== 'degraded' && state.gpsUsable;
  const headingUsable = headingValid || estimatedHeadingUsable;
  const track = state.gpsLive && (state.speed ?? 0) >= 1 && Number.isFinite(state.track) ? state.track : null;
  // Availability and confidence are independent. Keep the last reference even
  // when motion or alignment fails; only an explicit session reset clears it.
  const inertialAvailable = state.attitude !== null && Number.isFinite(state.attitude.yaw);
  const reference = heading ?? (inertialAvailable ? state.attitude!.yaw : null);
  const guidance = useMemo(() => state.gpsLive && state.position
    ? selected ? legGuidance(selected, state.position) : nearestLeg(legs, state.position, track) : null,
  [state.gpsLive, state.position, selected, legs, track]);
  const relative = heading === null && inertialAvailable;
  const referenceName = relative ? 'REL' : 'HDG';
  // Use TRUE in both NOAA caution/blackout zones and at the geographic poles.
  const magnetic = declination !== null;
  // The empty instrument defaults to magnetic heading; TRUE requires an actual reading.
  const trueReference = !magnetic && (heading !== null || state.position !== null || track !== null);
  const suffix = trueReference ? 'T' : 'M', referenceLabel = trueReference ? 'true' : 'magnetic';
  const headingSuffix = magneticOnly ? 'M' : suffix;
  const bearing = (value: number | null) => value === null ? null : magneticBearing(value, magnetic ? declination! : 0);
  const variationNote = relative ? 'Relative direction · heading unverified'
    : magnetic ? `VAR ${Math.abs(declination!).toFixed(1)}° ${declination! >= 0 ? 'E' : 'W'}`
    : magneticModel && day >= Date.parse(magneticModel.validUntil) ? 'Magnetic model expired'
    : field && (field.horizontal < 6000 || Math.abs(latitude!) === 90) ? 'Magnetic reference weak'
    : 'Magnetic variation unavailable';
  const warning = simulated && !headingUsable ? 'Heading'
    : !state.gpsLive || !state.position ? 'No GPS' : !state.gpsUsable ? 'Low Speed'
    : !simulated && (!inertialLive || state.warning === 'Motion') ? (state.phase === 'ready' || state.phase === 'error' ? 'Motion' : 'Calibration')
    : !headingUsable ? 'Heading'
    : magneticOnly ? 'No variation'
    : !legs.length && !omittedLegs ? 'No route' : !guidance ? 'No usable leg' : '';
  // A geographic course cannot be oriented against unaligned relative yaw.
  const available = guidance !== null && trueHeading !== null;
  const crossed = simulated ? !headingUsable
    : warning !== '' && (!headingUsable || warning === 'No GPS' || warning === 'Motion' || warning === 'Calibration');
  const displayedHeading = direct?.magnetic ? direct.degrees : relative ? reference : bearing(reference);
  const card = displayedHeading ?? 0;
  const courseRotation = available ? guidance.course - trueHeading : 0;
  const side = guidance && Math.abs(guidance.crossTrackNm) >= .005 ? guidance.crossTrackNm > 0 ? 'R' : 'L' : '';
  const direction = relative ? `Relative direction ${degrees(reference)}. Heading unverified.`
    : reference !== null ? `${headingValid ? 'Heading' : 'Estimated heading'} ${degrees(displayedHeading)} ${headingSuffix === 'T' ? 'true' : 'magnetic'}.` : '';
  const description = guidance
    ? `${warning ? `${warning}. ` : ''}${direction} Course ${degrees(bearing(guidance.course))} ${referenceLabel}, ${guidance.leg.from} to ${guidance.leg.to}. ${nm(guidance.distanceNm)} nautical miles to waypoint. ${side ? `${Math.abs(guidance.crossTrackNm).toFixed(2)} nautical miles ${side === 'R' ? 'right' : 'left'} of course.` : 'On course.'}${trueHeading !== null ? ` ${headingValid ? 'True heading' : 'Estimated true heading'} ${degrees(trueHeading)}.` : ''}${heading !== null && track !== null ? ` GPS track ${degrees(bearing(track))} ${referenceLabel}.` : ''}`
    : `${warning}.${direction ? ` ${direction}` : ''}`;
  return <section className="ahrs-hsi" aria-label="Horizontal situation indicator">
    <div className="ahrs-hsi-heading"><strong>HSI</strong><span>{relative ? 'IMU · REL'
      : `${simulated ? 'SIM' : state.hsiHeading?.source === 'gps' ? 'GPS/IMU' : 'IMU'} · ${headingSuffix === 'T' ? 'TRUE' : 'MAG'}`}</span></div>
    <div className={`ahrs-hsi-readout${heading !== null || relative ? ' ahrs-hsi-heading-value' : ''}`}>
      {referenceName} {degrees(displayedHeading)}{!relative && ` ${headingSuffix}`}
    </div>
    <svg viewBox="90 18 140 146" className="ahrs-hsi-dial" role="img" aria-label={`HSI. ${description}`}>
      <circle cx="160" cy="94" r="67" fill="#0a1520" stroke="#39505f" />
      <g transform={`translate(160 94) rotate(${-card})`} data-testid="hsi-compass">
        {Array.from({ length: 72 }, (_, i) => i * 5).map(angle => <g key={angle} transform={`rotate(${angle})`}>
          <path d={`M0 -64v${angle % 30 === 0 ? 10 : angle % 10 === 0 ? 6 : 3}`} stroke="#92a7b7" />
          {angle % 30 === 0 && <text x="0" y="-45" textAnchor="middle" transform={`rotate(${card - angle} 0 -49)`}>
            {!relative && angle % 90 === 0 ? ['N', 'E', 'S', 'W'][angle / 90] : angle / 10}
          </text>}
        </g>)}
      </g>
      <path d="M160 20v7" stroke="#dcecf2" strokeWidth="1.5" />
      {(heading !== null || relative) && <g transform="translate(160 94) rotate(0)"
        data-testid={relative ? 'hsi-relative-heading' : 'hsi-heading'}>
        <title>{relative ? `Relative direction ${degrees(reference)} — heading unverified`
          : direct?.magnetic ? `Magnetic heading ${degrees(direct.degrees)} M`
          : `${headingValid ? 'True' : 'Estimated true'} heading ${degrees(heading)} T`}</title>
        <path d="m-5 -73 5 8 5-8Z" fill="#ffdb80" stroke="#0a1520" strokeWidth=".8" />
      </g>}
      {track !== null && trueHeading !== null && <path d="m0 -68 4 5-4 5-4-5Z" fill="#dcecf2"
        transform={`translate(160 94) rotate(${track - trueHeading})`} data-testid="hsi-track" />}
      {available && <g className="ahrs-hsi-course" transform={`translate(160 94) rotate(${courseRotation})`} data-testid="hsi-course">
        <path d="M0 -56V-24M0 24V63" stroke="currentColor" strokeWidth="1.8" />
        <path d="m0 -64-4 8h8Z" fill="currentColor" />
        {[-2, -1, 1, 2].map(dot => <circle key={dot} cx={dot * 14} cy="0" r="2" fill="none" stroke="#a0acb9" strokeWidth=".8" />)}
        <path d="M0 -24V24" stroke="currentColor" strokeWidth="2" transform={`translate(${guidance.deviation * 28} 0)`}
          data-testid="hsi-deviation" />
        <path d={guidance.from ? 'm0 31-3-6h6Z' : 'm0 -31-3 6h6Z'} fill="currentColor" />
      </g>}
      <path d="M160 80v28m-13-10 13-6 13 6m-18 8 5-2 5 2" fill="none" stroke="#091521" strokeWidth="5" strokeLinejoin="round" />
      <path d="M160 80v28m-13-10 13-6 13 6m-18 8 5-2 5 2" fill="none" stroke="#e5edf1" strokeWidth="1.5" strokeLinejoin="round" />
      {crossed && <g data-testid="hsi-invalid" aria-hidden="true">
        <path d="M113 47 207 141M207 47 113 141" stroke="#ff7074" strokeWidth="2.5" strokeOpacity="0.8" />
        <rect x="108" y="84" width="104" height="20" rx="3" fill="#341c24ee" />
        <text x="160" y="98" textAnchor="middle" className="ahrs-hsi-warning">{warning}</text>
      </g>}
    </svg>
    {(heading !== null || track !== null) && <div className="ahrs-hsi-reference">
      <span><svg viewBox="0 0 12 12" aria-hidden="true"><path d="m6 1 4 5-4 5-4-5Z" fill="currentColor" /></svg>
        TRK {degrees(bearing(track))} {suffix}
      </span>
    </div>}
    <div className={`ahrs-hsi-variation${magnetic ? '' : ' is-unavailable'}`}>
      {warning && !crossed && <span className="ahrs-hsi-caution" data-testid="hsi-caution">{warning}</span>}
      {magnetic && trueHeading !== null && <span className="ahrs-hsi-heading-value">TRUE HDG {degrees(trueHeading)} T</span>}
      {heading !== null && !headingValid && <span className="ahrs-hsi-caution" data-testid="hsi-heading-estimate">Estimated heading</span>}
      <span>{variationNote}{magneticOnly ? ' · track and course TRUE' : trueReference && ' · using TRUE'}</span>
    </div>
    <dl className="ahrs-hsi-readings">
      <div><dt>{`DTK · ${suffix}`}</dt><dd className="ahrs-hsi-course">{guidance ? degrees(bearing(guidance.course)) : '—'}</dd></div>
      <div><dt>DIST · NM</dt><dd>{guidance ? nm(guidance.distanceNm) : '—'}</dd></div>
      <div><dt>XTK · NM</dt><dd className="ahrs-hsi-course">{guidance ? `${Math.abs(guidance.crossTrackNm).toFixed(2)} ${side}` : '—'}</dd></div>
      <div><dt>CDI SCALE</dt><dd>±{HSI_FULL_SCALE_NM} NM</dd></div>
    </dl>
    <div className="ahrs-hsi-target ahrs-hsi-course">
      {guidance ? `${guidance.from ? 'FROM' : 'TO'} ${guidance.leg.to}` : 'ROUTE GUIDANCE UNAVAILABLE'}
    </div>
    {legs.length > 0 ? <label className="ahrs-hsi-leg"><span>Route leg{omittedLegs > 0 && ' · Curved and missed legs omitted'}</span>
      <select className="ui-input ui-input--compact" aria-label="HSI route leg" value={selected?.key ?? 'auto'} onChange={event => setSelection(event.target.value)}>
        <option value="auto">Auto · nearest{!selected && guidance ? ` · ${legLabel(guidance.leg)}` : ''}</option>
        {legs.map((leg, i) => <option key={leg.key} value={leg.key}>{i + 1}. {legLabel(leg)}</option>)}
      </select>
    </label> : <div className="ahrs-hsi-empty">{omittedLegs ? 'No supported route legs. Curved and missed legs are omitted.' : 'Add a route to show its magenta course.'}</div>}
  </section>;
}, (previous, next) => next.active === false ||
  (previous.active === next.active && previous.state === next.state && previous.route === next.route &&
    previous.magneticModel === next.magneticModel));
