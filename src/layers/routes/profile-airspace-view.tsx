import { useLayoutEffect, useMemo, useRef } from 'react';
import clipping, { type Polygon } from 'polygon-clipping';
import { formatTimestamp, formatTimestampPair } from '../../core/format/time';
import type { AirspaceProfile } from './airspace-source';
import type { TfrDisplayState } from '../notams/public';
import type { useProfileTfrs } from './use-profile-airspace';
import { profileAirspaceRuns, type AirspaceCrossing, type AirspaceDetails, type AirspaceSlice } from './profile-airspace';

const airspaceDescription = (v: AirspaceDetails) =>
  `${v.name}${v.sector ? ` · ${v.sector}` : ''} · ${v.type} · ${v.floor?.label ?? 'Unknown floor'} – ${v.ceiling?.label ?? 'Unknown ceiling'}${v.tfr ? ` · ${tfrStatus(v.tfr)}` : ''}`;
const tfrStatus = (tfr: NonNullable<AirspaceDetails['tfr']>) => tfr.warning ? 'Check FAA source' :
  tfr.timing.status === 'upcoming' ? 'Upcoming' : tfr.timing.status === 'active' ? 'Active' : 'Check source schedule';

export function ProfileAirspaceStatus({ loading, error, data, onRetry }: {
  loading: boolean; error: string | undefined; data: AirspaceProfile | undefined; onRetry(): void;
}) {
  if (!loading && !error && !data) return null;
  return <div className="profile-airspace-status ui-panel-content" role="group" aria-label="Airspace status">
    {loading ? <p className="ui-note" role="status">Loading airspace…</p> : error ? <>
      <div className="profile-status-row">
        <span className="profile-status-warning" role="status">Airspace unavailable</span>
        <button type="button" className="ui-button ui-button--quiet ui-button--compact" onClick={onRetry}>Retry airspace</button>
      </div>
      <details className="ui-disclosure ui-disclosure--compact"><summary>Failure details</summary><p className="ui-meta">{error}</p></details>
    </> : data && <>
      {!data.crossings.length && <p className="ui-note" role="status">No B/C/D or SUA along this route</p>}
      <p className="ui-meta">Tower hours and SUA activation not evaluated</p>
    </>}
  </div>;
}

export function ProfileTfrStatus({ available, state, loading, error, crossings, retry }: ReturnType<typeof useProfileTfrs>) {
  const label = !available ? 'TFRs unavailable · Enable NOTAMs' : error ? 'TFR profile unavailable' :
    state?.checkedAt === undefined ? state?.loading ? 'Loading TFRs…' : 'TFRs unavailable' : loading ? 'Preparing TFR profile…' :
    state.stale ? 'TFR source may be out of date' : state.reviewCount ? 'TFR source needs review' :
    crossings.length ? '' : 'No mapped TFRs along this route';
  if (!label && !state?.reviewCount && !state?.unmappedCount) return null;
  return <div className="profile-airspace-status ui-panel-content" role="group" aria-label="TFR status">
    {label && <div className="profile-status-row"><span className="ui-note" role="status">{label}</span>
      {error && <button type="button" className="ui-button ui-button--quiet ui-button--compact" onClick={retry}>Retry TFR profile</button>}
    </div>}
    {error && <p className="ui-meta">{error}</p>}
    {!!state?.reviewCount && <p className="ui-meta">{state.reviewCount} national TFR {state.reviewCount === 1 ? 'notice needs' : 'notices need'} source review. Some boundaries, altitudes or schedules may be unavailable.</p>}
    {!!state?.unmappedCount && <p className="ui-meta">{state.unmappedCount} unmapped nationwide · No FAA graphic. Check NOTAM text in Layers.</p>}
    {(!!state?.reviewCount || !!state?.unmappedCount) && <a className="ui-meta" href="https://tfr.faa.gov/tfr3/" target="_blank" rel="noopener noreferrer">FAA TFR index</a>}
  </div>;
}

export function ProfileAirspaceSource({ data, tfrs }: { data: AirspaceProfile | undefined; tfrs?: TfrDisplayState | undefined }) {
  return <details className="ui-disclosure ui-disclosure--compact profile-airspace-source">
    <summary>Airspace source &amp; limits</summary>
    <p className="ui-note">{data?.saved ? 'FAA published airspace · Saved region' : 'FAA published airspace'}</p>
    <dl className="navlog-source-fields ui-meta">
      {data && <><div><dt>FAA checked</dt><dd>{formatTimestamp(data.checkedAt)}</dd></div>
      <div><dt>Prepared</dt><dd>{formatTimestamp(data.generatedAt)}</dd></div>
      <div><dt>B/C/D updated</dt><dd>{formatTimestamp(data.updatedAt[0])}</dd></div>
      <div><dt>SUA updated</dt><dd>{formatTimestamp(data.updatedAt[1])}</dd></div></>}
      {tfrs?.checkedAt !== undefined && <div><dt>TFR checked</dt><dd>{formatTimestamp(tfrs.checkedAt)}{tfrs.stale && ' · Check freshness'}</dd></div>}
    </dl>
    <p className="ui-meta">Published boundaries along the route centerline. Tower hours and SUA activation are not evaluated. Source updates are not effective or expiration dates.</p>
    {tfrs && <p className="ui-meta">TFRs use the current clock and saved schedules, not route ETAs. Red: active or unknown schedule · Yellow: upcoming. Missing boundaries cannot be plotted; graphical TFRs do not cover every restriction.</p>}
  </details>;
}

export function ProfileAirspaceShapes({ slices, startNm, endNm, low, high, x, y, onSelect }: {
  slices: AirspaceSlice[]; startNm: number; endNm: number; low: number; high: number;
  x(nm: number): number; y(ft: number): number; onSelect(ids: string[]): void;
}) {
  const groups = useMemo(() => {
    const byVolume = new Map<string, { volume: AirspaceDetails; runs: AirspaceSlice[][]; polygons: Polygon[] }>();
    const ceiling = (slice: AirspaceSlice) => Number.isFinite(slice.ceilingFt) ? slice.ceilingFt : high + (high - low);
    for (const run of profileAirspaceRuns(slices)) {
      const { volume } = run[0]!;
      const ring: [number, number][] = [[run[0]!.startNm, ceiling(run[0]!)]];
      for (const slice of run) ring.push([slice.startNm, ceiling(slice)], [slice.endNm, ceiling(slice)]);
      for (const slice of [...run].reverse()) ring.push([slice.endNm, slice.floorFt], [slice.startNm, slice.floorFt]);
      ring.push(ring[0]!);
      const group = byVolume.get(volume.id) ?? { volume, runs: [], polygons: [] };
      group.runs.push(run); group.polygons.push([ring]); byVolume.set(volume.id, group);
    }
    // Precedence can split and rejoin a volume. Union its bands before stroking,
    // so neither terrain samples nor the subtraction pieces create internal walls.
    return [...byVolume.values()].map(group => ({ ...group,
      polygons: clipping.union(group.polygons[0]!, ...group.polygons.slice(1)) }));
  }, [slices, low, high]);
  const labels: { left: number; right: number; top: number; bottom: number }[] = [];
  // The 11px bold SVG labels occupy 14px including the font's ascenders and descenders.
  const labelHeight = 14;
  return <g className="profile-airspaces">{groups.map(({ volume, runs, polygons }) => {
    let widest: { left: number; right: number; top: number; bottom: number } | undefined;
    for (const run of runs) {
      const visible = run.filter(slice => slice.endNm > startNm && slice.startNm < endNm);
      if (!visible.some(slice => slice.ceilingFt > low && slice.floorFt < high)) continue;
      const left = x(Math.max(startNm, visible[0]!.startNm)), right = x(Math.min(endNm, visible.at(-1)!.endNm));
      const top = y(Math.min(high, ...visible.map(s => s.ceilingFt))), bottom = y(Math.max(low, ...visible.map(s => s.floorFt)));
      if (!widest || bottom - top > 15 && (widest.bottom - widest.top <= 15 || right - left > widest.right - widest.left)) {
        widest = { left, right, top, bottom };
      }
    }
    if (!widest) return null;
    const label = volume.kind === 'SUA' ? volume.type : volume.kind === 'TFR' ? 'T' : volume.kind;
    const center = (widest.left + widest.right) / 2, halfWidth = label.length * 3.5 + 2;
    let labelY: number | undefined;
    if (widest.right - widest.left > halfWidth * 2) for (let top = widest.top + 1; top + labelHeight < widest.bottom; top += labelHeight + 1) {
      const box = { left: center - halfWidth, right: center + halfWidth, top, bottom: top + labelHeight };
      if (labels.some(other => box.left < other.right && box.right > other.left && box.top < other.bottom && box.bottom > other.top)) continue;
      labels.push(box); labelY = top + 10; break;
    }
    const path = polygons.flatMap(polygon => polygon.map(ring => ring.map(([nm, ft], i) =>
      `${i ? 'L' : 'M'}${x(nm)},${y(ft)}`).join('') + 'Z')).join('');
    return <g key={volume.id} className={`profile-airspace profile-airspace-${volume.kind.toLowerCase()}${volume.tfr?.timing.status === 'upcoming' ? ' is-upcoming' : ''}`} role="button" tabIndex={0}
      data-profile-airspace="true" aria-label={airspaceDescription(volume)}
      onKeyDown={event => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); onSelect([volume.id]); }
      }}>
      <title>{airspaceDescription(volume)}. {volume.tfr ? 'Current clock and saved TFR schedule.' : 'Published boundaries with B/C/D precedence; activation not evaluated.'}</title>
      <path d={path} fillRule="evenodd" />
      {labelY !== undefined && <text x={center} y={labelY} textAnchor="middle">{label}</text>}
    </g>;
  })}</g>;
}

export function ProfileAirspaceDetails({ ids, crossings, onClose }: { ids: string[]; crossings: AirspaceCrossing[]; onClose(): void }) {
  const root = useRef<HTMLDivElement>(null);
  const volumes = [...new Map(crossings.filter(c => ids.includes(c.volume.id)).map(c => [c.volume.id, c.volume])).values()];
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    let cancelled = false;
    const reveal = () => { if (!cancelled) element.scrollIntoView({ block: 'nearest' }); };
    const animation = element.getAnimations()[0];
    if (animation) void animation.finished.then(reveal, () => {});
    else reveal();
    return () => { cancelled = true; };
  }, [ids, volumes.length]);
  if (!volumes.length) return null;
  return <div ref={root} className="profile-airspace-reveal"><div className="profile-airspace-clip">
    <div className="profile-airspace-details ui-panel-content" aria-label="Selected airspace" role="region">
      <div className="profile-airspace-heading">
        <h3 className="ui-section-title">Selected airspace</h3>
        <button type="button" className="ui-button ui-button--quiet ui-button--compact" aria-label="Close airspace details" onClick={onClose}>×</button>
      </div>
      {volumes.map(v => <section className="profile-airspace-item" key={v.id}>
        <div className="ui-item-copy"><strong>{v.name}</strong><small>{v.type}{v.sector && ` · ${v.sector}`}{v.exclusion && ' · Published exclusion sector'}</small></div>
        <p className="ui-prose profile-airspace-limits">{v.floor?.label ?? 'Unknown floor'} – {v.ceiling?.label ?? 'Unknown ceiling'}</p>
        {v.schedule && <dl className="profile-airspace-fields"><div><dt>Schedule</dt><dd>{v.schedule}</dd></div></dl>}
        {v.remarks && <p className="ui-note">{v.remarks}</p>}
        {v.tfr && <>
          {v.tfr.fromText && <p className="ui-note">Boundary and altitude from NOTAM text. No FAA graphic.</p>}
          <p className="ui-note">{tfrStatus(v.tfr)}{v.tfr.warning && ` · ${v.tfr.warning}`}</p>
          <dl className="profile-airspace-fields">
            <div><dt>From</dt><dd>{formatTimestampPair(v.tfr.timing.startsAt, { primary: 'local' })}</dd></div>
            <div><dt>Until</dt><dd>{v.tfr.timing.endsAt === null ? 'Further notice' : formatTimestampPair(v.tfr.timing.endsAt, { primary: 'local' })}</dd></div>
            <div><dt>Detail checked</dt><dd>{v.tfr.detailCheckedAt === undefined ? 'Unconfirmed' : formatTimestamp(v.tfr.detailCheckedAt)}</dd></div>
          </dl>
          <details className="ui-disclosure ui-disclosure--compact"><summary>Show raw NOTAM</summary><pre className="profile-airspace-raw">{v.tfr.text}</pre></details>
          <a href={`https://tfr.faa.gov/tfr3/?page=detail_${v.tfr.noticeId.replace('/', '_')}`} target="_blank" rel="noopener noreferrer">FAA notice</a>
        </>}
        {(v.floor?.reference === 'AGL' || v.ceiling?.reference === 'AGL') && <p className="ui-meta">Surface/AGL uses sampled centerline terrain; surface extends to the plot base when terrain is unavailable.</p>}
        {(v.floor?.reference === 'FL' || v.ceiling?.reference === 'FL') && <p className="ui-meta">Flight levels plotted at nominal feet; pressure correction not applied.</p>}
      </section>)}
      <div className="profile-airspace-notes">
        {volumes.some(v => !v.tfr) && <p className="ui-meta">Original published limits. Class B takes precedence over C/D; Class C over D.</p>}
        {volumes.some(v => v.tfr) && <p className="ui-meta">TFR timing follows the current clock and saved schedule, not route ETAs. Red: active or unknown schedule · Yellow: upcoming.</p>}
        {volumes.some(v => !v.tfr) && <p className="ui-meta">Tower hours and SUA activation not evaluated</p>}
      </div>
    </div>
  </div></div>;
}
