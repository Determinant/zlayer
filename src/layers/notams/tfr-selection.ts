import type { TfrState } from './tfr-client';
import { TFR_STALE_MS, type AirspaceLimit } from '@zlayer/contracts';
import { selectLayerStore, type LayerStore } from '../../core/layers/store';
import type { TfrDisplayArea, TfrDisplayState } from './public';
import { tfrDetailFresh, tfrNextChange, tfrSourceConflictsOnly, tfrTiming } from './tfr-time';

export type TfrAreaSelection = { noticeId: string; areaId: string };

/** Interpret only the normalized labels emitted by the TFR source adapter. */
export function tfrAltitude(label: string): AirspaceLimit | null {
  const value = label.replace(/^Excluding /, '');
  if (value === 'SFC') return { reference: 'AGL', value: 0, label };
  const level = /^FL(\d+(?:\.\d+)?)$/.exec(value);
  if (level) return { reference: 'FL', value: Number(level[1]), label };
  const feet = /^(\d+(?:\.\d+)?) ft (MSL|AGL|pressure altitude)$/.exec(value);
  return feet ? { reference: feet[2] === 'pressure altitude' ? 'FL' : feet[2] as 'MSL' | 'AGL',
    value: Number(feet[1]) / (feet[2] === 'pressure altitude' ? 100 : 1), label } : null;
}

/** Reuse area identities through ordinary clock/loading notifications. No copied source or timer. */
export function createTfrDisplayStore(store: LayerStore<TfrState>): LayerStore<TfrDisplayState> {
  let snapshot: TfrState['snapshot'], previousTime = -Infinity, nextChange = -Infinity;
  let areas: TfrDisplayArea[] = [], reviewCount = 0, unmappedCount = 0;
  return selectLayerStore(store, state => {
    const { now } = state;
    if (snapshot !== state.snapshot || now < previousTime || now >= nextChange) {
      snapshot = state.snapshot; previousTime = now; nextChange = tfrNextChange(snapshot, now);
      const issues = new Map(snapshot?.issues?.map(issue => [issue.id, issue]));
      areas = (snapshot?.notices ?? []).flatMap(notice => notice.areas.flatMap(area => {
        const timing = tfrTiming(notice, area, now);
        if (!timing) return [];
        const issue = issues.get(notice.id);
        const { windows: _windows, textGeometry, ...published } = area;
        return [{ ...published, geometry: area.geometry ?? textGeometry ?? null, fromText: !!textGeometry,
          id: `${notice.id}:${area.id}`, noticeId: notice.id, title: notice.title, type: notice.type, text: notice.text,
          floor: tfrAltitude(area.lower), ceiling: tfrAltitude(area.upper),
          timing: { status: timing.status, startsAt: timing.startsAt, endsAt: timing.endsAt }, detailCheckedAt: notice.detailCheckedAt,
          warning: issue ? issue.validityConflict ? 'FAA validity dates disagree. Showing retained detail.' : 'FAA detail refresh failed. Showing retained detail.'
            : !tfrDetailFresh(notice, now) ? 'Check FAA source for current boundaries and timing.' : undefined }];
      }));
      const reviews = tfrReviewNotices(state);
      unmappedCount = reviews.filter(r => r.unmappedOnly).length;
      reviewCount = reviews.length - unmappedCount;
    }
    return { areas, checkedAt: snapshot?.checkedAt, loading: state.loading, error: state.error, reviewCount, unmappedCount,
      stale: !!snapshot && (now < snapshot.checkedAt || now - snapshot.checkedAt >= TFR_STALE_MS || !!state.error ||
        !!snapshot.error && !tfrSourceConflictsOnly(snapshot, now)) };
  });
}

/** Resolve identities against current source data and time, never retained map properties. */
export function selectedTfrAreas(state: TfrState, selected: readonly TfrAreaSelection[]) {
  const ids = new Set(selected.map(area => `${area.noticeId}:${area.areaId}`));
  return (state.snapshot?.notices ?? []).flatMap(notice => notice.areas.flatMap(area => {
    if (!(area.geometry || area.textGeometry) || !ids.has(`${notice.id}:${area.id}`)) return [];
    const timing = tfrTiming(notice, area, state.now);
    const issue = state.snapshot?.issues?.find(issue => issue.id === notice.id);
    return timing ? [{ notice, area, timing, issue }] : [];
  }));
}

/** Review access is independent of map geometry, activation and selection. */
export function tfrReviewNotices(state: TfrState) {
  const notices = new Map(state.snapshot?.notices.map(notice => [notice.id, notice]));
  const issues = new Map(state.snapshot?.issues?.map(issue => [issue.id, issue]));
  return [...new Set([...notices.keys(), ...issues.keys()])].sort().flatMap(id => {
    const notice = notices.get(id), issue = issues.get(id), reasons: string[] = [];
    let unmappedOnly = false;
    if (issue) reasons.push(issue.validityConflict ? 'FAA validity dates disagree' :
      issue.reason === 'detail-invalid' ? 'FAA detail could not be validated' : 'FAA detail unavailable');
    if (notice) {
      const missing = notice.areas.filter(area => !area.geometry && !area.textGeometry);
      const noGraphic = notice.noGraphic && missing.length === notice.areas.length && !missing.some(a => a.boundaryUnsupported);
      if (noGraphic) reasons.push('No FAA graphic · Check NOTAM text');
      else if (missing.some(a => a.boundaryUnsupported)) reasons.push('FAA boundary could not be drawn');
      else if (missing.length === notice.areas.length) reasons.push('Boundary unavailable');
      else if (missing.length) reasons.push('Some boundaries unavailable');
      if (notice.areas.some(area => !area.windows)) reasons.push('Schedule unconfirmed');
      if (notice.areas.some(area => area.lower === 'Check altitude' || area.upper === 'Check altitude')) reasons.push('Altitude unconfirmed');
      if (!tfrDetailFresh(notice, state.now)) reasons.push(notice.detailCheckedAt === undefined ? 'Detail age unconfirmed' : 'Detail needs recheck');
      unmappedOnly = !!noGraphic && reasons.length === 1;
    } else reasons.push('No retained detail');
    return reasons.length ? [{ id, title: (issue ?? notice)!.title, notice, issue, reasons, unmappedOnly }] : [];
  });
}
