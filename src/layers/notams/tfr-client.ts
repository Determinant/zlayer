import { decodeTfrSnapshot, isTfrSnapshot, TFR_MAX_BYTES, TFR_REFRESH_MS, type TfrSnapshot } from '@zlayer/contracts';
import { requestJson } from '../../core/data/request-json';
import { createLayerStore } from '../../core/layers/store';
import { OnDemandRefresh } from '../../core/layers/on-demand-refresh';
import { tfrSnapshot } from './storage';
import { tfrNextChange } from './tfr-time';

export type TfrState = { snapshot?: TfrSnapshot; now: number; loading: boolean; error?: string };
export function createTfrClient(dependencies: { now?: () => number; load?: (signal: AbortSignal) => Promise<TfrSnapshot>;
  storage?: Pick<typeof tfrSnapshot, 'read' | 'update'>; debounceMs?: number } = {}) {
  const now = dependencies.now ?? Date.now, storage = dependencies.storage ?? tfrSnapshot;
  const state = createLayerStore<TfrState>({ now: now(), loading: false });
  const load = dependencies.load ?? ((signal: AbortSignal) => requestJson('/info-server/api/notams/tfrs', isTfrSnapshot, 'TFRs', { signal, maxBytes: TFR_MAX_BYTES }));
  let refresh: OnDemandRefresh | undefined, timer: ReturnType<typeof setTimeout> | undefined;
  const validTime = (snapshot: TfrSnapshot) => snapshot.checkedAt <= now() + 30_000 &&
    snapshot.notices.every(n => n.detailCheckedAt === undefined || n.detailCheckedAt <= now() + 30_000) &&
    (snapshot.issues ?? []).every(issue => !issue.validityConflict || issue.validityConflict.checkedAt <= now() + 30_000);
  function canReplace(snapshot: TfrSnapshot, previous: TfrSnapshot | null | undefined): boolean {
    if (!previous || !validTime(previous) || snapshot.checkedAt > previous.checkedAt) return true;
    if (snapshot.checkedAt < previous.checkedAt) return false;
    // Detail rechecks publish independently of index membership. An older tab or
    // delayed response at the same index time cannot replace newer XML evidence.
    const notices = new Map(snapshot.notices.map(notice => [notice.id, notice]));
    const issues = new Map(snapshot.issues?.map(issue => [issue.id, issue]));
    return (previous.issues ?? []).every(prior => {
      if (!prior.validityConflict) return true;
      const issue = issues.get(prior.id), notice = notices.get(prior.id);
      // An unavailable result remains conservative; older conflicting evidence or
      // an older confirmed notice cannot supersede a later source contradiction.
      return issue ? !issue.validityConflict || issue.validityConflict.checkedAt >= prior.validityConflict.checkedAt
        : notice && (notice.detailCheckedAt ?? -1) >= prior.validityConflict.checkedAt;
    }) && previous.notices.every(prior => {
      const next = notices.get(prior.id);
      return next && (next.modifiedAt > prior.modifiedAt || next.modifiedAt === prior.modifiedAt &&
        (next.detailCheckedAt ?? -1) >= (prior.detailCheckedAt ?? -1));
    });
  }
  const visible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden';
  function clock() {
    clearTimeout(timer); timer = undefined;
    if (!refresh || !visible()) return;
    const time = now(); state.publish({ ...state.getSnapshot(), now: time });
    const delay = Math.min(30_000, Math.max(1, tfrNextChange(state.getSnapshot().snapshot, time) - time));
    timer = setTimeout(clock, delay);
  }
  function demand() {
    refresh?.setDemand(['national'], visible() && (typeof navigator === 'undefined' || navigator.onLine !== false));
    clock();
  }
  function start() {
    if (refresh) return;
    try {
      const saved = storage.read();
      if (saved && isTfrSnapshot(saved) && validTime(saved) &&
        canReplace(saved, state.getSnapshot().snapshot)) state.publish({ snapshot: saved, now: now(), loading: false });
    } catch { /* Optional offline restoration. */ }
    refresh = new OnDemandRefresh({ intervalMs: TFR_REFRESH_MS, debounceMs: dependencies.debounceMs ?? 100,
      onState(loading) { state.publish({ ...state.getSnapshot(), loading }); },
      onError() { state.publish({ ...state.getSnapshot(), error: 'Unable to refresh TFRs' }); },
      async refresh(_ids, signal) {
        const document = await load(signal); signal.throwIfAborted();
        if (!isTfrSnapshot(document)) throw new Error('Invalid TFR snapshot');
        const snapshot = decodeTfrSnapshot(document);
        if (!validTime(snapshot) || !canReplace(snapshot, state.getSnapshot().snapshot)) throw new Error('Invalid TFR snapshot');
        state.publish({ snapshot, now: now(), loading: false });
        clock();
        try { await storage.update(saved => validTime(snapshot) && canReplace(snapshot, saved) ? snapshot : saved, signal); }
        catch { /* Online display survives storage failure. */ }
      } });
    if (typeof window !== 'undefined') { window.addEventListener('online', demand); window.addEventListener('offline', demand); }
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', demand);
    demand();
  }
  function stop() {
    refresh?.destroy(); refresh = undefined; clearTimeout(timer); timer = undefined;
    if (typeof window !== 'undefined') { window.removeEventListener('online', demand); window.removeEventListener('offline', demand); }
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', demand);
    state.publish({ ...state.getSnapshot(), loading: false });
  }
  return { state, start, stop };
}
