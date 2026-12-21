import { createServer, type ServerResponse } from 'node:http';
import { gzip } from 'node:zlib';
import { promisify } from 'node:util';
import { pipeline } from 'node:stream/promises';
import { encodeTfrSnapshot } from '@zlayer/contracts';
import { windBlockRange } from './wind-blocks';
import { isPublishedNativeCatalog } from '../../src/layers/weather-awc/grids/native-catalog';
import { DEFAULT_WEATHER_CACHE_BYTES, WeatherCache } from './cache.ts';
import { HttpError, routeFor, type PreparedFamily } from './weather-resources.ts';
import { createSourceEvidence } from './source-evidence';
import { createUpstream, digest, type Payload } from './upstream.ts';
import { createMetarRequests } from './metar-requests';
import { createProcessing } from './processing';
import { createForecastWarming, PUBLISHED_CATALOG } from './warming';
import { createProgsCoverageWarming, PUBLISHED_COVERAGE } from './progs-coverage';
import { createPressureWarming, PUBLISHED_PRESSURE } from './pressure';
import { createProgsWarming, PUBLISHED_PROGS } from './progs';
import { createRadarWarming, PUBLISHED_RADAR } from './radar';
import { createRadarMotionWarming, PUBLISHED_MOTION } from './radar-motion';
import { createNotamService, type NotamOptions } from './notams/service';
import { createNotamResponder } from './notams/http';
import { createTfrService } from './notams/tfr-service';
import { createReportWarming } from './reports';
import { createPirepWarming, PUBLISHED_PIREPS } from './pireps';
import { createAdvisoryWarming } from './advisories';
import { assessInfoHealth } from './health';
import { InfoMetrics } from './metrics';
import { prefersStatusPage, renderStatusPage, statusPagePolicy } from './status-page';
const compress = promisify(gzip);
const catalogMarkers: Record<PreparedFamily, string> = {
  pireps: PUBLISHED_PIREPS, pressure: PUBLISHED_PRESSURE,
  forecast: PUBLISHED_CATALOG, progs: PUBLISHED_PROGS, coverage: PUBLISHED_COVERAGE, radar: PUBLISHED_RADAR, motion: PUBLISHED_MOTION,
};

function acceptsGzip(value: string | undefined): boolean {
  return !!value?.split(',').some(part => {
    const [coding, ...parameters] = part.trim().toLowerCase().split(';');
    const quality = parameters.map(parameter => parameter.trim()).find(parameter => parameter.startsWith('q='));
    const q = quality === undefined ? 1 : Number(quality.slice(2));
    return coding?.trim() === 'gzip' && q > 0 && q <= 1;
  });
}

// Resolve both URL forms before admission, metrics and cache lookup.
function requestTarget(url: string): string {
  if (url === '/info-server/healthz' || url === '/info-server/healthz?format=json') {
    return url.replace('/info-server', '/api/weather');
  }
  if (/^\/info-server\/api\/?(?:\?|$)/.test(url)) return '/api/weather/healthz?format=json';
  return url.startsWith('/info-server/api/') ? url.slice('/info-server'.length) : url;
}

const INFO_SHUTDOWN_GRACE_MS = 330_000;
export async function createInfoServer(options: { directory: string; maxBytes?: number; maxEntries?: number; origin?: string; notams?: NotamOptions;
  shutdownGraceMs?: number;
  notamWait?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
  fetch?: typeof fetch; spacing?: number; userAgent?: string; now?: () => number; startUpdates?: boolean; log?: (message: string) => void }) {
  const shutdown = new AbortController(), collectors = new AbortController();
  const graceMs = options.shutdownGraceMs ?? INFO_SHUTDOWN_GRACE_MS;
  if (!Number.isSafeInteger(graceMs) || graceMs < 0 || graceMs > INFO_SHUTDOWN_GRACE_MS) throw new Error('Invalid shutdown grace');
  const lifecycle: { protocol: 1; phase: 'running' | 'quiescing' | 'draining' | 'stopped' | 'failed'; forced: boolean; graceMs: number } =
    { protocol: 1, phase: 'running', forced: false, graceMs };
  const tfrs = createTfrService({ ...options, directory: options.notams?.directory ?? options.directory, signal: collectors.signal });
  await tfrs.restore();
  const metrics = new InfoMetrics();
  const notams = createNotamService(options.notams, { ...options, metrics, ...(options.notamWait ? { wait: options.notamWait } : {}), signal: collectors.signal });
  const notamResponses = createNotamResponder(notams);
  const deliveries = { weather: 0, notams: 0 };
  function admit(kind: keyof typeof deliveries, response: ServerResponse): () => Promise<void> {
    if (deliveries[kind] >= (kind === 'weather' ? 32 : 16)) throw new HttpError(503, 'Info delivery busy', 1);
    deliveries[kind]++;
    const closed = new Promise<void>(resolve => response.once('close', resolve));
    // Encoding and disconnected clients still occupy capacity until work settles.
    return async () => { await closed; deliveries[kind]--; };
  }
  // Optional disk persistence may fail. Concurrent readers of the same validated
  // fallback body still share compression, without retaining a second body cache.
  const encodings = new WeakMap<Buffer, Promise<Buffer>>();
  function encode(body: Buffer): Promise<Buffer> {
    let encoded = encodings.get(body);
    if (!encoded) {
      encoded = compress(body).catch(cause => { encodings.delete(body); throw cause; });
      encodings.set(body, encoded);
    }
    return encoded;
  }
  let tfrResponse: { snapshot: ReturnType<typeof tfrs.read>; body: Buffer; encoded?: Promise<Buffer> } | undefined;
  void notams.restore();
  const evidence = createSourceEvidence(options.directory, options);
  const upstream = createMetarRequests(createUpstream({ ...options, evidence, signal: shutdown.signal }),
    options.now ? { now: options.now } : {});
  const cache = new WeatherCache({ directory: options.directory, maxBytes: options.maxBytes ?? DEFAULT_WEATHER_CACHE_BYTES, now: options.now, signal: shutdown.signal,
    ...(options.maxEntries !== undefined ? { maxEntries: options.maxEntries } : {}),
    load: (resource, signal) => resource.kind === 'prepared' ? processing.load(resource) : upstream(resource, signal),
    ...(options.log ? { log: options.log } : {}) });
  const processing = createProcessing(cache, shutdown.signal, options.now, options.log);
  const warming = createForecastWarming(cache, processing, shutdown.signal, { ...options, metrics });
  const progs = createProgsWarming(cache, shutdown.signal, { ...options, evidence });
  const coverage = createProgsCoverageWarming(cache, shutdown.signal, { ...options, evidence });
  const pressure = createPressureWarming(cache, shutdown.signal, options);
  const radar = createRadarWarming(cache, shutdown.signal, options);
  const motion = createRadarMotionWarming(cache, shutdown.signal, options);
  const reports = createReportWarming(cache, upstream, shutdown.signal, options);
  const pireps = createPirepWarming(cache, shutdown.signal, options);
  const advisories = createAdvisoryWarming(cache, shutdown.signal, options);
  async function stopProducers() {
    shutdown.abort(); collectors.abort();
    const results = await Promise.allSettled([tfrs.close(), notams.close(), processing.close(),
      warming.close(), progs.close(), coverage.close(), pressure.close(), radar.close(), motion.close(), advisories.close(), pireps.close(), reports.close()]);
    // Producers have settled, so no new cache publications can join this drain.
    results.push(...await Promise.allSettled([cache.drain(), evidence.close()]));
    metrics.close();
    const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
    if (failures.length) throw new AggregateError(failures, 'Info server shutdown failed');
  }
  try {
    await cache.restore({ deferPruning: true });
    await warming.restore(); await progs.restore(); await coverage.restore(); await pressure.restore();
    await radar.restore(); await motion.restore(); await advisories.restore(); await pireps.restore();
    await reports.restore();
    await cache.prune();
  } catch (cause) {
    await stopProducers().catch(error => options.log?.(String(error)));
    throw cause;
  }
  const server = createServer(async (request, response) => {
    const target = requestTarget(request.url ?? '');
    const path = target.split('?')[0]!;
    const finishRequest = metrics.request(path.endsWith('/healthz') ? 'health' : path.startsWith('/api/notams/') ? 'notams'
      : path.startsWith('/api/weather/') ? 'weather' : 'other');
    const demand = new AbortController();
    let hit: boolean | undefined, finishWeather: typeof finishRequest | undefined;
    response.once('close', () => {
      finishRequest(response, hit);
      finishWeather?.(response, hit);
      demand.abort();
    });
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    if (options.origin) {
      response.setHeader('Access-Control-Allow-Origin', options.origin);
      response.setHeader('Access-Control-Expose-Headers', 'Content-Range, X-Weather-Checked-At, X-Weather-Published-At, X-Weather-Cache, X-Weather-Artifact, X-Weather-Sha256, Retry-After');
      response.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
      response.setHeader('Access-Control-Allow-Headers', 'Range');
    }
    let releaseDelivery: (() => Promise<void>) | undefined;
    try {
      if (shutdown.signal.aborted) throw new HttpError(503, 'Info server is stopping', 5);
      if (request.method === 'OPTIONS' && options.origin) { response.writeHead(204).end(); return; }
      if (request.method !== 'GET' && request.method !== 'HEAD') { response.setHeader('Allow', 'GET, HEAD'); throw new HttpError(405, 'GET or HEAD required'); }
      if (target.startsWith('/api/notams/') && target !== '/api/notams/healthz') {
        releaseDelivery = admit('notams', response);
      }
      if (target === '/api/notams/tfrs' && request.headers.range === undefined) {
        const snapshot = tfrs.read();
        if (snapshot && tfrResponse?.snapshot !== snapshot) {
          tfrResponse = { snapshot, body: Buffer.from(JSON.stringify(encodeTfrSnapshot(snapshot))) };
        }
        const saved = snapshot ? tfrResponse : undefined;
        const payload = saved?.body ?? Buffer.from(JSON.stringify({ error: 'tfrs-unavailable' }));
        const compressed = payload.length >= 1024 && acceptsGzip(request.headers['accept-encoding']);
        const body = compressed && saved ? await (saved.encoded ??= compress(payload).catch(cause => { delete saved.encoded; throw cause; })) : payload;
        if (response.destroyed) return;
        response.writeHead(snapshot ? 200 : 503, { 'Content-Type': 'application/json', 'Content-Length': body.length,
          Vary: 'Accept-Encoding', ...(compressed ? { 'Content-Encoding': 'gzip' } : {}), ...(!snapshot ? { 'Retry-After': '30' } : {}) });
        response.end(request.method === 'HEAD' ? undefined : body); return;
      }
      if (target === '/api/weather/healthz' || target === '/api/weather/healthz?format=json') {
        response.setHeader('Vary', 'Accept');
        const data = { forecasts: warming.status, progs: progs.status, progsCoverage: coverage.status, globalPressure: pressure.status,
          radar: radar.status, radarMotion: motion.status, advisories: advisories.status, pireps: pireps.status, reports: reports.status, notams: notams.status,
          notamReconciliation: notams.reconciliation, notamSourceIssues: notams.sourceIssues, notamIngestion: notams.ingestion, tfrs: tfrs.status };
        const now = (options.now ?? Date.now)(), readiness = assessInfoHealth(data, now);
        if (target === '/api/weather/healthz' && prefersStatusPage(request.headers.accept)) {
          response.setHeader('Content-Type', 'text/html; charset=utf-8');
          response.setHeader('Content-Security-Policy', statusPagePolicy);
          response.setHeader('Referrer-Policy', 'no-referrer');
          response.end(request.method === 'HEAD' ? undefined : renderStatusPage(readiness, data.notams, now)); return;
        }
        response.setHeader('Content-Type', 'application/json');
        response.end(request.method === 'HEAD' ? undefined : JSON.stringify({ ok: true, ...data,
          readiness, runtime: metrics.status,
          delivery: { ...deliveries }, cache: cache.stats, lifecycle: { ...lifecycle } })); return;
      }
      if (target.startsWith('/api/notams/')) {
        const payload = notamResponses.read(target, request.headers.range);
        const compressed = payload.body.length >= 1024 && acceptsGzip(request.headers['accept-encoding']);
        const body = compressed ? await notamResponses.encoded(payload) : payload.body;
        if (response.destroyed) return;
        response.writeHead(payload.status, { 'Content-Type': 'application/json', 'Content-Length': body.length,
          Vary: 'Accept-Encoding', ...(compressed ? { 'Content-Encoding': 'gzip' } : {}),
          ...(payload.retryAfter ? { 'Retry-After': payload.retryAfter } : {}) });
        response.end(request.method === 'HEAD' ? undefined : body); return;
      }
      if (path === '/api/weather/station-history.json') {
        if (request.headers.range !== undefined) throw new HttpError(400, 'History does not accept ranges');
        finishWeather = metrics.weather.query.track();
        releaseDelivery = admit('weather', response);
        const bytes = await reports.history.read(target, request.method === 'GET');
        const gzip = bytes.length >= 1024 && acceptsGzip(request.headers['accept-encoding']);
        const body = gzip ? await encode(bytes) : bytes;
        if (response.destroyed) return;
        response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length,
          Vary: 'Accept-Encoding', ...(gzip ? { 'Content-Encoding': 'gzip' } : {}), 'X-Weather-Sha256': digest(bytes) });
        response.end(request.method === 'HEAD' ? undefined : body); return;
      }
      const route = routeFor(target, request.headers.range), { resource } = route;
      finishWeather = metrics.weather[route.type].track();
      releaseDelivery = admit('weather', response);
      const gzipAccepted = acceptsGzip(request.headers['accept-encoding']);
      const indexed = route.type === 'query' ? reports.read(resource) : undefined;
      let saved = indexed ? undefined : await cache.open(resource, gzipAccepted, request.method !== 'HEAD');
      hit = !!(indexed || saved);
      let fallback: Payload | undefined = indexed?.payload;
      if (!indexed && !saved && route.type === 'query') {
        const acquired = await cache.get(resource, undefined, demand.signal);
        hit = acquired.hit;
        saved = await cache.open(resource, gzipAccepted, request.method !== 'HEAD');
        if (!saved) fallback = acquired;
      }
      if (saved) {
        const { entry, handle, gzip } = saved;
        try {
          if (route.type === 'catalog' && !(route.family === 'forecast' ? isPublishedNativeCatalog(entry.headers['x-weather-catalog'])
            : entry.headers['x-weather-catalog'] === catalogMarkers[route.family])) {
            throw new HttpError(503, 'Prepared weather has not been published', 30);
          }
          if (response.destroyed) return;
          if (route.type !== 'artifact') cache.assertFresh(resource, entry.checkedAt);
          const block = route.type === 'artifact' && route.windBlock !== undefined
            ? await windBlockRange(handle, saved.offset, saved.length, route.windBlock) : undefined;
          const { offset, length } = block ?? saved;
          response.writeHead(entry.status, { ...entry.headers, 'Content-Length': length,
            ...(block ? { 'x-weather-artifact': `${entry.headers['x-weather-artifact']}/${route.type === 'artifact' ? route.windBlock : ''}` } : {}),
            ...(entry.headers['content-type']?.startsWith('application/json') ? { Vary: 'Accept-Encoding' } : {}),
            ...(gzip ? { 'Content-Encoding': 'gzip' } : {}),
            'X-Weather-Checked-At': String(entry.checkedAt), 'X-Weather-Sha256': block?.sha256 ?? entry.sha256, 'X-Weather-Cache': hit ? 'HIT' : 'MISS' });
          if (request.method === 'HEAD' || length === 0) response.end();
          else await pipeline(handle.createReadStream({ start: offset, end: offset + length - 1 }), response);
        } finally { await handle.close(); }
        return;
      }
      if (!fallback) throw new HttpError(route.type === 'artifact' ? 404 : 503,
        'Prepared weather is not retained; refresh the catalog', 30);
      const payload = fallback;
      if (response.destroyed) return;
      const json = payload.headers['content-type']?.startsWith('application/json');
      const compressed = json && payload.body.length >= 1024 && gzipAccepted;
      const body = compressed ? await encode(payload.body) : payload.body;
      if (response.destroyed) return;
      if (indexed) indexed.assertFresh();
      else cache.assertFresh(resource, payload.checkedAt);
      response.writeHead(payload.status, { ...payload.headers, ...(json ? { Vary: 'Accept-Encoding' } : {}),
        ...(compressed ? { 'Content-Encoding': 'gzip' } : {}), 'Content-Length': body.length,
        'X-Weather-Checked-At': String(payload.checkedAt), 'X-Weather-Sha256': payload.sha256,
        'X-Weather-Cache': hit ? 'HIT' : 'MISS' });
      response.end(request.method === 'HEAD' ? undefined : body);
    } catch (cause) {
      if (demand.signal.aborted) return;
      const error = cause instanceof HttpError ? cause : new HttpError(500, 'Info server error');
      if (!(cause instanceof HttpError)) options.log?.(String(cause));
      if (!response.destroyed && !response.headersSent) {
        if (error.retryAfter) response.setHeader('Retry-After', error.retryAfter);
        response.writeHead(error.status, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: error.message }));
      }
    } finally { await releaseDelivery?.(); }
  });
  server.requestTimeout = 10_000;
  server.timeout = 60_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 5000;
  server.maxRequestsPerSocket = 1000;
  server.maxConnections = 512;
  const refresh = () => {
    if (lifecycle.phase !== 'running') return;
    void reports.refresh();
    void tfrs.refresh();
    notams.refresh();
    warming.refresh();
    progs.refresh();
    coverage.refresh();
    pressure.refresh();
    radar.refresh();
    motion.refresh();
    advisories.refresh(); pireps.refresh();
  };
  const timer = options.startUpdates === false ? undefined : setInterval(refresh, 30_000).unref();
  if (options.startUpdates !== false) refresh();
  let closing: Promise<void> | undefined;
  function close(): Promise<void> { return closing ??= (async () => {
    lifecycle.phase = 'quiescing'; clearInterval(timer);
    // Both admission gates close before the first await. Weather is disposable;
    // FAA acquisition needs time to commit its already-admitted work instead.
    const quiesced = Promise.allSettled([tfrs.quiesce(), notams.quiesce()]);
    shutdown.abort();
    options.log?.('Info shutdown quiescing');
    const forced = setTimeout(() => server.closeAllConnections(), 5000).unref();
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      const listener = server.listening ? new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())) : Promise.resolve();
      // Attach rejection handling immediately; listener failures must not become
      // unhandled while a collector is still committing its checkpoint.
      const listening = Promise.allSettled([listener]);
      const settled = await Promise.race([quiesced, new Promise<null>(resolve => {
        deadline = setTimeout(() => resolve(null), graceMs);
      })]);
      clearTimeout(deadline);
      const failures: unknown[] = [];
      if (settled === null) {
        lifecycle.forced = true;
        failures.push(new Error('Collector shutdown deadline exceeded; conservative admission preserved'));
        options.log?.('Info shutdown deadline exceeded; aborting admitted work');
      } else failures.push(...settled.flatMap(result => result.status === 'rejected' ? [result.reason] : []));
      lifecycle.phase = 'draining';
      const results = await Promise.allSettled([stopProducers()]);
      failures.push(...[...results, ...await listening].flatMap(result => result.status === 'rejected' ? [result.reason] : []));
      lifecycle.phase = failures.length ? 'failed' : 'stopped';
      options.log?.(`Info shutdown ${lifecycle.phase}; forced=${lifecycle.forced}`);
      if (failures.length) throw new AggregateError(failures, 'Info server shutdown failed');
    } finally { clearTimeout(deadline); clearTimeout(forced); }
  })(); }
  return { server, metrics, cache, processing, forecasts: warming, progs, coverage, pressure, radar, motion, notams, tfrs, pireps, reports,
    get lifecycle() { return { ...lifecycle }; }, close };
}
