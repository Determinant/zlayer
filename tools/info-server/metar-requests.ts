import { isMetarFeatureCollection } from '@zlayer/contracts';
import { metarStationId } from '@zlayer/domain';
import { digest, type UpstreamLoad } from './upstream';
import { HttpError, type Resource } from './weather-resources';

type Entry = { reports: string[]; bytes: number; checkedAt: number };

/** Reuse latest-report station checks across overlapping viewport/card queries.
 * The disk cache still owns complete responses, failures and fill lifetimes.
 * History and area requests keep their original query semantics. */
export function createMetarRequests(load: UpstreamLoad, options: { now?: () => number; maxBytes?: number; maxEntries?: number } = {}): UpstreamLoad {
  const now = options.now ?? Date.now;
  const maxBytes = options.maxBytes ?? 16 * 1024 * 1024, maxEntries = options.maxEntries ?? 5000;
  const entries = new Map<string, Entry>();
  const pending = new Map<string, Promise<Map<string, Entry>>>();
  let bytes = 0;
  function remove(id: string) {
    const entry = entries.get(id);
    if (entry) { bytes -= entry.bytes; entries.delete(id); }
  }
  function fresh(entry: Entry, ttl: number) {
    const age = now() - entry.checkedAt;
    return age >= 0 && age < ttl;
  }
  async function acquire(resource: Resource, ids: string[], signal: AbortSignal) {
    const url = new URL(resource.url);
    url.searchParams.set('ids', ids.join(','));
    url.searchParams.sort();
    const payload = await load({ ...resource, url: url.href, key: url.href }, signal);
    signal.throwIfAborted();
    const value: unknown = JSON.parse(payload.body.toString());
    if (!isMetarFeatureCollection(value)) throw new HttpError(502, 'Invalid upstream METARs');
    const received = new Map(ids.map(id => [id, { reports: [], bytes: 64 + id.length, checkedAt: payload.checkedAt } as Entry]));
    for (const report of value.features) {
      const id = metarStationId(report), entry = id ? received.get(id) : undefined;
      if (!entry) throw new HttpError(502, 'METAR response contains an unidentified or unrequested station');
      const json = JSON.stringify(report);
      entry.reports.push(json); entry.bytes += json.length * 2 + 16;
    }
    // Retain successful empty station checks too. No partial/failed response
    // reaches this point, and original upstream timestamps never advance on reuse.
    for (const [id, entry] of entries) if (!fresh(entry, resource.ttl)) remove(id);
    for (const [id, entry] of received) {
      remove(id);
      if (entry.bytes > maxBytes || !fresh(entry, resource.ttl)) continue;
      entries.set(id, entry); bytes += entry.bytes;
      while (bytes > maxBytes || entries.size > maxEntries) remove(entries.keys().next().value!);
    }
    return received;
  }
  async function collect(resource: Resource, ids: string[], selected: Map<string, Entry>, signal: AbortSignal) {
    const waiting = new Set<Promise<Map<string, Entry>>>(), missing: string[] = [];
    // If we already need an upstream trip, include stations with at most
    // two AWC start intervals left. A pure cache hit never starts a request.
    const outgoing = ids.some(id => {
      const entry = entries.get(id);
      return !pending.has(id) && (!entry || !fresh(entry, resource.ttl));
    });
    const reuseMs = resource.ttl - (outgoing ? 2_000 : 0);
    for (const id of ids) {
      const entry = entries.get(id), task = pending.get(id);
      if (entry && fresh(entry, reuseMs)) {
        selected.set(id, entry); entries.delete(id); entries.set(id, entry);
      } else if (task) waiting.add(task);
      else missing.push(id);
    }
    if (missing.length) {
      const task = acquire(resource, missing, signal).finally(() => {
        for (const id of missing) if (pending.get(id) === task) pending.delete(id);
      });
      for (const id of missing) pending.set(id, task);
      waiting.add(task);
    }
    // Wait for every shared fill even on failure, so shutdown/drain still owns
    // all acquisition started by this request.
    const results = await Promise.allSettled(waiting);
    signal.throwIfAborted();
    for (const result of results) {
      if (result.status === 'rejected') throw result.reason;
      for (const id of ids) {
        const entry = result.value.get(id);
        if (entry) selected.set(id, entry);
      }
    }
  }
  return async (resource, signal) => {
    const url = new URL(resource.url);
    if (resource.upstream !== 'awc' || resource.kind !== 'json' || url.origin !== 'https://aviationweather.gov' ||
      url.pathname !== '/api/data/metar' || !url.searchParams.has('ids') || url.searchParams.has('hours') ||
      [...url.searchParams.keys()].some(key => !['ids', 'format'].includes(key)) || url.searchParams.get('format') !== 'geojson') {
      return load(resource, signal);
    }
    signal.throwIfAborted();
    const ids = url.searchParams.get('ids')!.split(',');
    const selected = new Map<string, Entry>();
    const started = now();
    await collect(resource, ids, selected, signal);
    // Other stations can age out while this request waits in the shared queue.
    // Repair only those stations, once, sharing concurrent rechecks. Never
    // advance a timestamp without an actual source check.
    const finished = now();
    const expired = ids.filter(id => {
      const entry = selected.get(id);
      return entry && finished - entry.checkedAt >= resource.ttl;
    });
    const remaining = resource.ttl - (finished - started);
    if (expired.length && remaining > 0 && remaining <= resource.ttl) {
      // A repair may use the rest of this round, never another full deadline.
      const repair = AbortSignal.any([signal, AbortSignal.timeout(remaining)]);
      await collect(resource, expired, selected, repair);
    }
    const checkedAt = Math.min(...[...selected.values()].map(entry => entry.checkedAt));
    if (selected.size !== ids.length || [...selected.values()].some(entry => !fresh(entry, resource.ttl))) {
      throw new HttpError(502, 'METAR station checks expired during acquisition', 5);
    }
    const reports = ids.flatMap(id => selected.get(id)!.reports);
    const length = reports.reduce((sum, report) => sum + Buffer.byteLength(report) + 1, 42);
    if (length > resource.maxBytes) throw new HttpError(502, 'METAR response exceeds its size limit');
    const body = Buffer.from(`{"type":"FeatureCollection","features":[${reports.join(',')}]}`);
    return { body, checkedAt, status: 200, headers: { 'content-type': 'application/json; charset=utf-8' }, sha256: digest(body) };
  };
}
