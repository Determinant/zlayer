import { createStationHistory } from './station-history';
import type { WeatherCache } from './cache';
import type { ReportKind } from '@zlayer/contracts';
import type { ReportJob } from './report-source';
import { digest, type Payload, type UpstreamLoad } from './upstream';
import { HttpError, REPORT_DOWNLOAD_LIMIT, REPORT_LIMITS, REPORT_MAX_AGE_MS, REPORT_REFRESH_MS, type Resource } from './weather-resources';
import { workerJob, workerModule } from './worker-job';

const products = ['metar', 'taf'] as const;
type Generation = { index: Map<string, string>; checkedAt: number; publishedAt: number; sha256: string };

function source(kind: ReportKind): Resource {
  const url = `https://aviationweather.gov/data/cache/${kind}s.cache.xml.gz`;
  return { url, key: `${url}:reports-v1`, kind: 'report-cache', upstream: 'awc',
    revalidate: true, ttl: REPORT_MAX_AGE_MS, maxBytes: REPORT_DOWNLOAD_LIMIT };
}

/** Latest station queries are projections of one validated publication. Persist
 * the compressed input for restart, never a cache entry per viewport. */
export function createReportWarming(cache: WeatherCache, load: UpstreamLoad, signal: AbortSignal,
  options: { directory: string; now?: () => number; log?: (message: string) => void }) {
  const now = options.now ?? Date.now;
  const history = createStationHistory(options.directory, load, signal, now, options.log);
  let enabled = false;
  function usable(generation: Pick<Generation, 'checkedAt' | 'publishedAt'>, at: number) {
    const { checkedAt, publishedAt } = generation;
    return checkedAt <= at && publishedAt <= checkedAt + 30_000 && at - Math.min(checkedAt, publishedAt) < REPORT_MAX_AGE_MS;
  }
  function publisher(kind: ReportKind) {
    const resource = source(kind);
    let archived = false;
    let current: Generation | undefined, task: Promise<void> | undefined;
    let lastAttemptAt = 0, nextAttemptAt = 0, error: string | null = null;
    async function publish(payload: Payload, restore: boolean) {
      const { checkedAt, sha256 } = payload;
      const publishedAt = Number(payload.headers['x-weather-published-at']);
      const times = { publishedAt, checkedAt };
      if (!Number.isSafeInteger(publishedAt) || publishedAt <= 0 || !usable(times, now()) ||
          checkedAt - publishedAt >= REPORT_LIMITS[kind].publicationLag) {
        throw new Error('Stale or invalid AWC publication time');
      }
      if (current && current.checkedAt <= now()) {
        if (publishedAt < current.publishedAt) throw new Error('AWC publication regressed');
        if (publishedAt === current.publishedAt) {
          if (sha256 !== current.sha256) throw new Error('AWC publication changed at the same time');
          return; // Repeated CDN responses cannot advance the source check.
        }
      }
      const index = await workerJob<Map<string, string>>(workerModule(import.meta.url, 'report-worker'),
        { kind, compressed: payload.body } satisfies ReportJob, signal, [], 15_000);
      signal.throwIfAborted();
      if (!usable(times, now())) throw new Error('Expired during report preparation');
      const previous = archived ? current?.index : undefined;
      current = { ...times, sha256, index };
      if (!restore) {
        await Promise.all([history.append(kind, now(), index, previous),
          cache.put(resource, payload).catch(cause => options.log?.(`${kind} cache write failed: ${cause}`))]);
        archived = true;
      }
    }
    function failed(cause: unknown) {
      if (signal.aborted) return;
      if (cause instanceof HttpError && cause.retryAfter) nextAttemptAt = Math.max(nextAttemptAt, now() + cause.retryAfter * 1000);
      error = String(cause).slice(0, 300);
      options.log?.(`${kind} bulk update failed: ${error}`);
    }
    return {
      async restore() {
        const payload = await cache.read(resource);
        if (!payload) return;
        enabled = true;
        await publish(payload, true).catch(failed);
        if (current) lastAttemptAt = current.checkedAt;
      },
      refresh() {
        const at = now();
        if (task || signal.aborted || at >= lastAttemptAt && at < nextAttemptAt) return task;
        lastAttemptAt = at;
        nextAttemptAt = at + REPORT_REFRESH_MS;
        task = load(resource, signal).then(payload => publish(payload, false)).then(() => { error = null; })
          .catch(failed).finally(() => { task = undefined; });
        return task;
      },
      get status() {
        return { ready: !!current && usable(current, now()), checkedAt: current?.checkedAt ?? null,
          publishedAt: current?.publishedAt ?? null, stationCount: current?.index.size ?? 0,
          preparing: !!task, nextAttemptAt, error, historyError: history.errors[kind] };
      },
      get current() { return current; },
      close: () => task,
    };
  }
  const feeds = { metar: publisher('metar'), taf: publisher('taf') };
  cache.retain(products.map(kind => source(kind).key), 'reports');
  return {
    async restore() { await Promise.all(products.map(kind => feeds[kind].restore())); },
    async refresh() {
      enabled = true;
      await Promise.all(products.map(kind => feeds[kind].refresh()));
    },
    history,
    async close() {
      await Promise.all(products.map(kind => feeds[kind].close()));
      await history.close();
    },
    get status() { return { metar: feeds.metar.status, taf: feeds.taf.status }; },
    read(resource: Resource) {
      // A server started without background updates can still use direct queries
      // until a bulk refresh or restore activates the publishers.
      if (!enabled || resource.kind !== 'json' || resource.upstream !== 'awc') return;
      const { pathname, searchParams } = new URL(resource.url);
      const kind = products.find(product => pathname === `/api/data/${product}`);
      const ids = searchParams.get('ids');
      if (!kind || !ids || searchParams.has('hours')) return;
      const generation = feeds[kind].current;
      const unavailable = () => new HttpError(503, `Current ${kind.toUpperCase()} publication unavailable`, 30);
      if (!generation || !usable(generation, now())) throw unavailable();
      const records = ids.split(',').map(id => generation.index.get(id)).filter(Boolean).join(',');
      const body = Buffer.from(kind === 'metar' ? `{"type":"FeatureCollection","features":[${records}]}` : `[${records}]`);
      if (body.length > resource.maxBytes) throw new HttpError(502, 'Report selection exceeds its size limit');
      const payload: Payload = { body, status: 200, checkedAt: generation.checkedAt, sha256: digest(body),
        headers: { 'content-type': 'application/json; charset=utf-8', 'x-weather-published-at': String(generation.publishedAt) } };
      return { payload, assertFresh() { if (!usable(generation, now())) throw unavailable(); } };
    },
  };
}
