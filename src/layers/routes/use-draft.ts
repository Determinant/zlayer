import { useRef, useState } from 'react';
import type { RouteDraft } from '@zlayer/domain';
import { useStoredState } from '../../core/ui/use-persistent-state';
import { routeDraftRecord } from './draft-storage';
import { pluginStorage } from './storage';

const slot = pluginStorage.slot('draft');
function revision() {
  try { return slot.read(); } catch { return undefined; }
}

export type DraftConflict = { loadOther(): void; keepLocal(): void };

/** Preserve synchronous action-time saves. A stale tab keeps its own edits
 * in memory until the pilot explicitly chooses which draft should survive. */
export function useRouteDraft() {
  const base = useRef<string | null | undefined>(undefined);
  const [conflict, setConflict] = useState<string | null>();
  const loading = useRef(false);
  const read = () => {
    const draft = routeDraftRecord.read();
    base.current = revision();
    return draft;
  };
  const save = (next: RouteDraft, expected: typeof base.current) => {
    const current = revision();
    if (current === undefined) return;
    if (current !== expected) { setConflict(current); return; }
    routeDraftRecord.write(next);
    const stored = revision();
    if (stored === undefined) return;
    // Optional storage can reject a write. Keep the warning if the conflicting
    // record survived an explicit attempt to replace it.
    if (conflict !== undefined && stored === current && JSON.stringify(routeDraftRecord.read()) !== JSON.stringify(next)) return;
    base.current = stored;
    setConflict(undefined);
  };
  const [draft, update] = useStoredState(routeDraftRecord.key, read, (next, previous) => {
    if (!loading.current && next !== previous) save(next, base.current);
  });
  const actions: DraftConflict | undefined = conflict === undefined ? undefined : {
    loadOther() {
      if (revision() === undefined) return;
      loading.current = true;
      try { update(read()); } finally { loading.current = false; }
      setConflict(undefined);
    },
    keepLocal() { save(draft, conflict); },
  };
  return [draft, update, actions] as const;
}
