import { pressureFixture } from './global-pressure';
import { gzipSync } from 'node:zlib';
import stationSource from './airport-stations.json';
import { GLOBAL_PRESSURE_PROCESSING } from '@zlayer/contracts';
import { resourceFor } from '../../tools/info-server/weather-resources';
import { digest } from '../../tools/info-server/upstream';
import { forecastResource, terrainResource, windBlockResource } from '../../tools/info-server/processing';
import { windBlockGroups } from '../../src/layers/weather-awc/grids/wind-blocks';
import { decodeNativeCatalog, encodeNativeCatalog } from '../../src/layers/weather-awc/grids/native-catalog';
import type { AwcGridProduct } from '@zlayer/contracts';
import type { NativeFrame, NativeManifest } from '../../src/layers/weather-awc/grids/native-source';
import { createInfoServer } from '../../tools/info-server/server';
import type { NotamOptions } from '../../tools/info-server/notams/service';
import { PUBLISHED_CATALOG } from '../../tools/info-server/warming';
import { nativeForecastFiles } from './awc-native.mjs';
import { advisorySource, WEATHER_NOW } from './awc-advisories';
import { gairmetResponse } from './gairmet-cache';
import type { SourceCollection } from '../../src/layers/weather-awc/source';
import { coveragePng } from './progs-coverage';
import { surfaceCatalog, surfaceChart } from './wpc';

import { seedRadar } from './radar';
const files = nativeForecastFiles();
// Distinct pixels make a stale image detectable when selecting a forecast.
const coverage = { analysis: coveragePng(), forecast: coveragePng(1) };
export async function fixtureWeather(directory: string, options: { onRaw?: (signal: AbortSignal | undefined, path: string) => void | Promise<void>;
  notams?: NotamOptions; notamFetch?: typeof fetch; now?: () => number;
  notamWait?: (ms: number, signal: AbortSignal) => Promise<void>;
  advisories?: () => { failure?: boolean; gairmet: unknown[]; sigmet: unknown; cwa: unknown } | undefined } = {}) {
  const app = await createInfoServer({ directory, spacing: 0, now: options.now ?? (() => WEATHER_NOW), startUpdates: false,
    ...(options.notams ? { notams: options.notams } : {}), ...(options.notamWait ? { notamWait: options.notamWait } : {}), log: message => console.error(message),
    fetch: async (input, init) => {
      const url = new URL(String(input));
      if (url.hostname === 'api-staging.cgifederal-aim.com' && options.notamFetch) return options.notamFetch(input, init);
      if (url.pathname === '/api/data/progchart') return Response.json(surfaceCatalog());
      if (url.pathname.endsWith('_ndfd_sfc_wx_m.png')) return url.pathname.includes('_F168_')
        ? new Response(null, { status: 404 }) : new Response(url.pathname.includes('_F000_') ? coverage.analysis : coverage.forecast,
          { headers: { 'content-type': 'image/png' } });
      if (url.pathname.startsWith('/data/products/wpc/')) return Response.json(surfaceChart(url.pathname.split('/').pop()!));
      if (url.hostname === 'aviationweather.gov') {
        const product = url.pathname.split('/').pop()!;
        if (product === 'stations.cache.json.gz') return new Response(Uint8Array.from(gzipSync(JSON.stringify(stationSource))),
          { headers: { 'last-modified': new Date((options.now ?? (() => WEATHER_NOW))()).toUTCString() } });
        const data = options.advisories ? options.advisories() : { gairmet: [0, 3, 6, 9, 12].map(h => advisorySource('gairmet', h)),
          sigmet: advisorySource('sigmet'), cwa: advisorySource('cwa') };
        if (!data || data.failure) return new Response(null, { status: 503 });
        if (product === 'gairmets.cache.xml.gz') return gairmetResponse(data.gairmet as SourceCollection[], (options.now ?? (() => WEATHER_NOW))());
        return Response.json(product === 'airsigmet' ? data.sigmet : data.cwa);
      }
      const path = url.hostname === 'storage.googleapis.com' ? '/weather/noaa/hrrr/prod/' + url.pathname.replace('/high-resolution-rapid-refresh/', '')
        : url.pathname.replace('/pub/data/nccf/com/', '/weather/noaa/');
      const file = files.get(path);
      if (!file) return new Response(null, { status: 404 });
      const headers = new Headers(init?.headers), etag = `"${digest(file)}"`;
      if (headers.has('if-match') && headers.get('if-match') !== etag) return new Response(null, { status: 412 });
      if (init?.method === 'HEAD') return new Response(null, { headers: { 'content-length': String(file.length), etag } });
      const range = /^bytes=(\d+)-(\d*)$/.exec(headers.get('range') ?? '');
      if (path.endsWith('.grib2')) await options.onRaw?.(init?.signal ?? undefined, path);
      const start = range ? Number(range[1]) : 0, end = range?.[2] ? Number(range[2]) : file.length - 1;
      return new Response(Uint8Array.from(file.subarray(start, end + 1)), { status: range ? 206 : 200,
        headers: { etag, 'Content-Length': String(end - start + 1), ...(range ? { 'Content-Range': `bytes ${start}-${end}/${file.length}` } : {}) } });
    } });
  async function warmForecast(product: AwcGridProduct, select: (manifest: NativeManifest) => NativeFrame[], blocks = false) {
    const catalog = await app.processing.catalog(product);
    const manifest = decodeNativeCatalog(JSON.parse(catalog.body.toString()));
    if (!blocks) delete manifest.windBlocks;
    const selected = new Set(select(manifest));
    const groups = blocks ? windBlockGroups(manifest).filter(group => group.terrain || group.frames.some(frame => selected.has(frame))) : [];
    const frames = [...new Set([...selected, ...groups.flatMap(group => group.frames)])];
    if (product === 'winds' && frames.length && !app.cache.has(terrainResource(manifest, frames[0]!))) await app.cache.put(terrainResource(manifest, frames[0]!),
      await app.processing.forecast(manifest, frames[0]!, true));
    for (const frame of frames) {
      const resource = forecastResource(manifest, frame);
      if (!app.cache.has(resource)) await app.cache.put(resource, await app.processing.forecast(manifest, frame));
    }
    for (const group of groups) {
      const resource = windBlockResource(manifest, group);
      if (!app.cache.has(resource)) await app.cache.put(resource, await app.processing.windBlocks(manifest, group));
    }
    // Fixtures publish only the selected numeric samples exercised by the caller.
    const body = Buffer.from(JSON.stringify(encodeNativeCatalog(manifest)));
    await app.cache.put(resourceFor(`/api/weather/grids/${product}.json`), { ...catalog, body, sha256: digest(body),
      headers: { ...catalog.headers, 'x-weather-catalog': PUBLISHED_CATALOG } });
    return manifest;
  }
  async function warmAdvisories() {
    for (const product of ['gairmet', 'sigmet', 'cwa']) {
      await app.cache.get(resourceFor(`/api/weather/advisories/${product}.json`));
    }
  }
  async function warmPressure() {
    const { catalog, files } = pressureFixture((options.now ?? (() => WEATHER_NOW))());
    for (const [path, body] of files) await app.cache.put(resourceFor(`/api/weather/progs/global-pressure/${path}`),
      { body, sha256: digest(body), status: 200, checkedAt: catalog.checkedAt,
        headers: { 'content-type': 'application/json', 'x-weather-artifact': GLOBAL_PRESSURE_PROCESSING } });
    const body = Buffer.from(JSON.stringify(catalog));
    await app.cache.put(resourceFor('/api/weather/progs/global-pressure.json'), { body, sha256: digest(body), status: 200,
      checkedAt: catalog.checkedAt, headers: { 'content-type': 'application/json', 'x-weather-catalog': GLOBAL_PRESSURE_PROCESSING } });
    await app.pressure.restore();
  }
  async function warmProgs() {
    app.progs.refresh(); app.coverage.refresh();
    await Promise.all([app.progs.close(), app.coverage.close()]);
  }
  return { ...app, warmForecast, warmAdvisories, warmProgs, warmPressure, warmRadar: () => seedRadar(app.cache) };
}
