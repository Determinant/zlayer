import { GLOBAL_PRESSURE_MAX_BYTES, GLOBAL_PRESSURE_CATALOG_MAX_BYTES, PIREP_MAX_BYTES, PIREP_SOURCE_MAX_AGE_MS, PROGS_COVERAGE_MAX_BYTES, PROGS_COVERAGE_CATALOG_MAX_BYTES, RADAR_MOTION_MAX_BYTES, SURFACE_MAX_BYTES, SURFACE_CATALOG_MAX_BYTES } from '@zlayer/contracts';
import { isModelVersion, modelVersionKey, type ModelVersion, type ModelMirror } from '../../src/layers/weather-awc/grids/source-version';
import { AIRPORT_STATIONS_SOURCE, AIRPORT_STATIONS_MAX_BYTES, AIRPORT_STATIONS_REFRESH_MS } from '@zlayer/contracts';
import { WIND_BLOCK_ARCHIVE_MAX_BYTES } from '../../src/layers/weather-awc/grids/wind-blocks';

export const MiB = 1024 * 1024;
export const REPORT_REFRESH_MS = 60_000;
export const REPORT_LIMITS = {
  metar: { checkAge: 90_000, publicationLag: 2 * 60_000 },
  taf: { checkAge: 5 * 60_000, publicationLag: 5 * 60_000 },
} as const;
export const REPORT_MAX_AGE_MS = 10 * 60_000;
export const REPORT_DOWNLOAD_LIMIT = 4 * MiB;
export const GAIRMET_SOURCE = 'https://aviationweather.gov/data/cache/gairmets.cache.xml.gz';
const GAIRMET_REFRESH_MS = 60_000;
export const ADVISORY_MAX_AGE_MS = 10 * 60_000;
export const advisoryRefreshAge = (product: string) => product === 'gairmet' ? GAIRMET_REFRESH_MS : 20_000;
export type Resource = {
  key: string; upstream: 'awc' | 'nomads' | 'hrrr' | 'gfs' | 'radar' | 'prepared'; url: string; kind: 'json' | 'metar-history' | 'report-cache' | 'station-cache' | 'gairmet-cache' | 'pirep-cache' | 'index' | 'model-metadata' | 'range' | 'surface' | 'coverage-image' | 'radar-index' | 'radar-data' | 'prepared';
  ttl: number; maxBytes: number; range?: string; indexHash?: string; multipleGribs?: true;
  version?: ModelVersion;
  /** Ask intermediary caches to revalidate on acquisition; local TTL still applies. */
  revalidate?: true;
};
export class HttpError extends Error {
  status: number;
  retryAfter: number;
  constructor(status: number, message: string, retryAfter = 0) {
    super(message); this.status = status; this.retryAfter = retryAfter;
  }
}
/** A successful source response cannot satisfy the pinned forecast identity. */
export class InvalidForecastSourceError extends HttpError {
  constructor(message: string) { super(502, message, 5); }
}
/** An incomplete or incompatible index lets discovery try an older cycle. */
export class InvalidForecastIndexError extends InvalidForecastSourceError {}
const awc = 'https://aviationweather.gov/api/data/';
const nomads = 'https://nomads.ncep.noaa.gov/pub/data/nccf/com/';
export type PreparedFamily = 'forecast' | 'progs' | 'pressure' | 'coverage' | 'radar' | 'motion' | 'pireps';
type WeatherRoute = { type: 'query'; resource: Resource } |
  { type: 'catalog' | 'artifact'; family: PreparedFamily; resource: Resource; windBlock?: number };
const preparedRoutes: { pattern: RegExp; type: 'catalog' | 'artifact'; family: PreparedFamily; maxBytes: number }[] = [
  { pattern: /^\/api\/weather\/pireps\.json$/, type: 'catalog', family: 'pireps', maxBytes: PIREP_MAX_BYTES },
  { pattern: /^\/api\/weather\/grids\/(clouds|icing|winds)\.json$/, type: 'catalog', family: 'forecast', maxBytes: 4 * MiB },
  { pattern: /^\/api\/weather\/progs\/(analysis|forecast)\.json$/, type: 'catalog', family: 'progs', maxBytes: SURFACE_CATALOG_MAX_BYTES },
  { pattern: /^\/api\/weather\/progs\/coverage\.json$/, type: 'catalog', family: 'coverage', maxBytes: PROGS_COVERAGE_CATALOG_MAX_BYTES },
  { pattern: /^\/api\/weather\/progs\/global-pressure\.json$/, type: 'catalog', family: 'pressure', maxBytes: GLOBAL_PRESSURE_CATALOG_MAX_BYTES },
  { pattern: /^\/api\/weather\/progs\/global-pressure\/[a-f0-9]{64}\.json$/, type: 'artifact', family: 'pressure', maxBytes: GLOBAL_PRESSURE_MAX_BYTES },
  { pattern: /^\/api\/weather\/radar\/latest\.json$/, type: 'catalog', family: 'radar', maxBytes: 16 * MiB },
  { pattern: /^\/api\/weather\/radar\/motion\/latest\.json$/, type: 'catalog', family: 'motion', maxBytes: 32 * 1024 },
  { pattern: /^\/api\/weather\/progs\/(analysis|forecast)\/[a-f0-9]{64}\.json$/, type: 'artifact', family: 'progs', maxBytes: SURFACE_MAX_BYTES },
  { pattern: /^\/api\/weather\/progs\/coverage\/[a-f0-9]{64}\.png$/, type: 'artifact', family: 'coverage', maxBytes: PROGS_COVERAGE_MAX_BYTES },
  { pattern: /^\/api\/weather\/radar\/(CONUS|T[A-Z]{3})\/\d{13}-[a-f0-9]{64}\.json$/, type: 'artifact', family: 'radar', maxBytes: 16 * MiB },
  { pattern: /^\/api\/weather\/radar\/motion\/[a-f0-9]{64}\.json$/, type: 'artifact', family: 'motion', maxBytes: RADAR_MOTION_MAX_BYTES },
  { pattern: /^\/api\/weather\/grids\/(?:(?:clouds|icing)\/\d{13}-\d{1,2}-\d{1,5}|winds\/\d{13}-\d{1,2}-(?:p\d{3,4}|agl10))-[a-f0-9]{64}\.zwp\.gz$/, type: 'artifact', family: 'forecast', maxBytes: 16 * MiB },
  { pattern: /^\/api\/weather\/grids\/winds\/\d{13}-terrain-[a-f0-9]{64}\.zwt\.gz$/, type: 'artifact', family: 'forecast', maxBytes: 16 * MiB },
  { pattern: /^\/api\/weather\/grids\/winds\/\d{13}-\d{1,2}-(?:p\d{3,4}|agl10|terrain)-[a-f0-9]{64}\.zwb$/, type: 'artifact', family: 'forecast', maxBytes: WIND_BLOCK_ARCHIVE_MAX_BYTES },
];

// Immutable files remain available while their owner retains them. These ages
// only reclaim released files; catalogs keep their independent delivery TTL.
const artifactRetention: Record<PreparedFamily, number> = {
  forecast: 60 * 60_000, progs: 10 * 60_000, pressure: 60 * 60_000, coverage: 10 * 60_000, radar: 6 * 60_000, motion: 6 * 60_000, pireps: PIREP_SOURCE_MAX_AGE_MS,
};

/** Fixed-cardinality accounting. Shared model inputs cannot be charged to one
 * of the products that reuse them; URLs and station queries are never labels. */
export function cacheProduct(resource: Resource): string {
  const path = new URL(resource.url).pathname;
  if (resource.upstream === 'hrrr') return 'hrrr-inputs';
  if (resource.upstream === 'gfs') return 'gfs-inputs';
  if (resource.upstream === 'nomads') return 'ifi-inputs';
  if (resource.kind === 'gairmet-cache') return 'gairmet';
  if (resource.kind === 'pirep-cache') return 'pireps';
  if (resource.kind === 'report-cache') return path.endsWith('/metars.cache.xml.gz') ? 'metar' : 'taf';
  if (resource.kind === 'station-cache') return 'airport-stations';
  if (resource.kind === 'surface') return 'progs-inputs';
  if (resource.kind === 'coverage-image') return 'coverage';
  if (resource.upstream === 'radar') return path.includes('DS.58sti') ? 'motion' : 'radar';
  const product = /^\/api\/weather\/(?:grids|advisories)\/(clouds|icing|winds|gairmet(?:-v3)?|sigmet|cwa)\.json$/.exec(path)?.[1]
    ?? /^\/api\/weather\/grids\/(clouds|icing|winds)\//.exec(path)?.[1];
  if (product) return product.replace('-v3', '');
  if (path.startsWith('/api/weather/radar/')) return path.includes('/motion/') ? 'motion' : 'radar';
  if (path.startsWith('/api/weather/progs/coverage')) return 'coverage';
  if (path.startsWith('/api/weather/progs/global-pressure')) return 'global-pressure';
  const progs = /^\/api\/weather\/progs\/(analysis|forecast)[/.]/.exec(path)?.[1];
  if (progs) return `progs-${progs}`;
  if (path === '/api/weather/pireps.json') return 'pireps';
  return ({ '/api/data/metar': 'metar', '/api/data/taf': 'taf', '/api/data/airsigmet': 'sigmet', '/api/data/cwa': 'cwa' } as Record<string, string>)[path] ?? 'other';
}

/** Public delivery semantics are classified once, alongside path validation. */
export function routeFor(path: string, range?: string): WeatherRoute {
  if (path.length > 4096 || !path.startsWith('/') || path.startsWith('//') || /[#\\\x00-\x20]/.test(path)) {
    throw new HttpError(400, 'Invalid request path');
  }
  const url = new URL(path, 'http://weather.invalid');
  if (path.split('?')[0] !== url.pathname || /%/.test(url.pathname)) throw new HttpError(400, 'Invalid request path');
  const query = url.searchParams;
  if ([...query.keys()].some(key => query.getAll(key).length !== 1)) throw new HttpError(400, 'Duplicate query parameter');
  const windBlock = /^(\/api\/weather\/grids\/winds\/[^/]+\.zwb)\/(0|[1-9]\d{0,3})\.gz$/.exec(url.pathname);
  if (windBlock) {
    if (query.size || range) throw new HttpError(400, 'Wind blocks take no query or range');
    const parent = routeFor(windBlock[1]!);
    if (parent.type !== 'artifact') throw new HttpError(400, 'Invalid wind block archive');
    return { ...parent, windBlock: Number(windBlock[2]) };
  }
  if (url.pathname === '/api/weather/airport-stations.json') {
    if (query.size || range) throw new HttpError(400, 'Airport stations take no query or range');
    return { type: 'query', resource: { key: `${AIRPORT_STATIONS_SOURCE}:report-stations-v2`, url: AIRPORT_STATIONS_SOURCE,
      upstream: 'awc', kind: 'station-cache', ttl: AIRPORT_STATIONS_REFRESH_MS, maxBytes: AIRPORT_STATIONS_MAX_BYTES, revalidate: true } };
  }
  const prepared = preparedRoutes.find(route => route.pattern.test(url.pathname));
  const advisory = /^\/api\/weather\/advisories\/(gairmet(?:-v3)?|sigmet|cwa)\.json$/.test(url.pathname);
  if (prepared || advisory) {
    if (query.size || range) throw new HttpError(400, 'Prepared weather takes no query or range');
    const resource: Resource = { key: url.pathname, upstream: 'prepared', url: url.href, kind: 'prepared',
      ttl: prepared?.type === 'artifact' ? artifactRetention[prepared.family]
        : prepared?.family === 'pireps' ? PIREP_SOURCE_MAX_AGE_MS : advisory ? (/\/gairmet(?:-v3)?\.json$/.test(url.pathname) ? ADVISORY_MAX_AGE_MS : 60_000) : 86400_000,
      maxBytes: prepared?.maxBytes ?? 4 * MiB };
    return prepared ? { type: prepared.type, family: prepared.family, resource } : { type: 'query', resource };
  }
  const product = url.pathname === '/api/weather/metars.geojson' ? 'metar' : url.pathname === '/api/weather/tafs.json' ? 'taf' : undefined;
  if (product) {
    if (range) throw new HttpError(400, 'Weather reports do not accept ranges');
    const allowed = product === 'metar' ? ['ids', 'bbox', 'format', 'hours'] : ['ids', 'bbox', 'format'];
    if ([...query.keys()].some(key => !allowed.includes(key))) throw new HttpError(400, 'Unsupported query parameter');
    const format = product === 'taf' ? 'json' : 'geojson';
    if (query.has('format') && query.get('format') !== format) throw new HttpError(400, 'Unsupported output format');
    query.set('format', format);
    if (query.has('ids') === query.has('bbox')) throw new HttpError(400, 'Supply either ids or bbox');
    if (query.has('ids')) {
      const ids = [...new Set(query.get('ids')!.toUpperCase().split(','))].sort();
      if (ids.length > 100 || ids.some(id => !/^[A-Z0-9]{3,5}$/.test(id))) throw new HttpError(400, 'Invalid station IDs');
      query.set('ids', ids.join(','));
    } else {
      const raw = query.get('bbox')!.split(',');
      const box = raw.map(Number);
      if (box.length !== 4 || raw.some(n => !n.trim()) || box.some(n => !Number.isFinite(n)) ||
        Math.abs(box[0]!) > 90 || Math.abs(box[2]!) > 90 || Math.abs(box[1]!) > 180 || Math.abs(box[3]!) > 180 ||
        box[0]! >= box[2]! || box[1]! >= box[3]!) throw new HttpError(400, 'Invalid bounding box');
      query.set('bbox', box.join(','));
    }
    if (query.has('hours')) {
      const hours = Number(query.get('hours'));
      if (!Number.isInteger(hours) || hours < 1 || hours > 24) throw new HttpError(400, 'Invalid observation lookback');
      query.set('hours', String(hours));
    }
    query.sort();
    const upstream = `${awc}${product}?${query}`;
    return { type: 'query', resource: { key: upstream, upstream: 'awc', url: upstream, kind: 'json', ttl: product === 'metar' ? 30_000 : 60_000, maxBytes: 4 * MiB } };
  }
  throw new HttpError(404, 'Unknown weather resource');
}

/** Cache producers and retainers need the resource identity, not HTTP delivery. */
export function resourceFor(path: string, range?: string): Resource { return routeFor(path, range).resource; }

/** Internal upstream resources have no public raw-data route. */
export function advisoryResource(product: 'gairmet' | 'sigmet' | 'cwa'): Resource {
  const url = product === 'gairmet' ? GAIRMET_SOURCE : `${awc}${product === 'sigmet' ? 'airsigmet' : product}?format=geojson`;
  return { key: url, upstream: 'awc', url, kind: product === 'gairmet' ? 'gairmet-cache' : 'json',
    ttl: product === 'gairmet' ? ADVISORY_MAX_AGE_MS : 60_000, maxBytes: 4 * MiB };
}

export function modelMetadataResource(path: string, mirror?: ModelMirror): Resource {
  const index = modelResource(path + '.idx', undefined, undefined, undefined, mirror), url = index.url.slice(0, -4);
  return { ...index, key: url + '|metadata', url, kind: 'model-metadata', maxBytes: 2048, revalidate: true };
}

export function modelResource(path: string, range?: string, indexHash?: string, version?: ModelVersion, mirror: ModelMirror | undefined = version?.mirror): Resource {
  const hrrr = /^(hrrr\/prod\/hrrr\.(\d{8})\/conus\/hrrr\.t(\d{2})z\.wrf(?:sfc|prs)f(\d{2})\.grib2)(\.idx)?$/.exec(path);
  const file = hrrr ?? /^(dafs\/prod\/dafs\.(\d{8})\/dafs\.t(\d{2})z\.ifi\.3km\.conus\.f(\d{3})\.grib2)(\.idx)?$/.exec(path);
  if (!file) throw new HttpError(404, 'Unknown weather resource');
  if (mirror !== undefined && (mirror !== 'noaa-hrrr-s3' || !hrrr) || version && version.mirror !== mirror) throw new HttpError(400, 'Invalid model mirror');
  const day = file[2]!, date = new Date(`${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6, 8)}T00:00:00Z`);
  if (!Number.isFinite(+date) || date.toISOString().slice(0, 10).replaceAll('-', '') !== day || Number(file[3]) > 23 ||
    Number(file[4]) < (hrrr ? 0 : 1) || Number(file[4]) > 18) throw new HttpError(400, 'Invalid model cycle or forecast hour');
  const index = !!file[5];
  if (indexHash !== undefined && (index || !/^[a-f0-9]{64}$/.test(indexHash))) throw new HttpError(400, 'Invalid index identity');
  if (version !== undefined && (index || !isModelVersion(version))) throw new HttpError(400, 'Invalid model object version');
  // Discovery pins one mirror's index and object together. Range requests never
  // switch providers under an existing index hash or object validator.
  const upstream = hrrr ? (mirror ? 'https://noaa-hrrr-bdp-pds.s3.amazonaws.com/' : 'https://storage.googleapis.com/high-resolution-rapid-refresh/') + file[1]!.slice('hrrr/prod/'.length) + (index ? '.idx' : '')
    : nomads + file[1] + (index ? '.idx' : '');
  const family = hrrr ? 'hrrr' : 'nomads';
  if (index) {
    if (range) throw new HttpError(400, 'Index ranges are unsupported');
    return { key: upstream, upstream: family, url: upstream, kind: 'index', ttl: 60_000, maxBytes: 512 * 1024, revalidate: true };
  }
  const match = /^bytes=(\d+)-(\d*)$/.exec(range ?? '');
  const start = Number(match?.[1]), end = match?.[2] ? Number(match[2]) : undefined;
  if (!match || !Number.isSafeInteger(start) || start < 0 || end !== undefined &&
    (!Number.isSafeInteger(end) || end < start || end - start + 1 > 8 * MiB)) throw new HttpError(416, 'A single GRIB range of at most 8 MiB is required');
  const normalizedRange = `bytes=${start}-${end ?? ''}`;
  return { key: `${upstream}|${normalizedRange}|${indexHash ?? ''}${version ? '|' + modelVersionKey(version) : ''}`, upstream: family, url: upstream,
    kind: 'range', ttl: indexHash ? 24 * 3600_000 : 60_000, maxBytes: 8 * MiB, range: normalizedRange,
    ...(indexHash ? { indexHash } : {}), ...(version ? { version, revalidate: true } : {}) };
}
