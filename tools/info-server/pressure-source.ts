import type { GlobalPressureArtifact } from '@zlayer/contracts';
import type { WeatherCache } from './cache';
import { HttpError, InvalidForecastIndexError, type Resource } from './weather-resources';
import { isModelVersion } from '../../src/layers/weather-awc/grids/source-version';
import { parseGribIndex } from '../../src/layers/weather-awc/grids/native-source';

const root = 'https://noaa-gfs-bdp-pds.s3.amazonaws.com/';
export function pressureSourceUrl(runTime: number, lead: number) {
  const date = new Date(runTime).toISOString(), day = date.slice(0, 10).replaceAll('-', ''), cycle = date.slice(11, 13);
  return `${root}gfs.${day}/${cycle}/atmos/gfs.t${cycle}z.pgrb2.0p25.f${String(lead).padStart(3, '0')}`;
}
export function pressureResource(url: string, kind: 'model-metadata' | 'index' | 'range', key = url): Resource {
  return { key, url, upstream: 'gfs', kind, ttl: 5 * 60_000, maxBytes: kind === 'range' ? 8 * 1024 * 1024 : 512 * 1024, revalidate: true };
}
export async function pressureSource(cache: WeatherCache, runTime: number, lead: number, signal: AbortSignal) {
  const url = pressureSourceUrl(runTime, lead);
  const metadata = await cache.get(pressureResource(url, 'model-metadata', `${url}:metadata`), undefined, signal);
  const version: unknown = JSON.parse(metadata.body.toString());
  if (!isModelVersion(version) || !('etag' in version)) throw new InvalidForecastIndexError('GFS object lacks a strong ETag');
  const index = await cache.get(pressureResource(url + '.idx', 'index', `${url}.idx:${version.etag}`), undefined, signal);
  const rows = parseGribIndex(index.body.toString(), runTime).filter(row => row.parameter === 'PRMSL' && row.surface === 'mean sea level');
  const row = rows[0];
  if (rows.length !== 1 || !row || row.end === undefined || row.time !== (lead === 0 ? 'anl' : `${lead} hour fcst`) ||
    row.start < 0 || row.end < row.start || row.end >= version.byteLength || row.end - row.start + 1 > 8 * 1024 * 1024)
    throw new InvalidForecastIndexError('GFS pressure index identity or range mismatch');
  const range = `bytes=${row.start}-${row.end}`;
  const resource: Resource = { ...pressureResource(url, 'range', `${url}:${version.etag}:${range}`), range, version,
    ttl: 24 * 3600_000 };
  return { resource, checkedAt: Math.min(metadata.checkedAt, index.checkedAt), source: {
    url, range, etag: version.etag, byteLength: version.byteLength,
  } satisfies Omit<GlobalPressureArtifact['source'], 'sha256'> };
}
export const pressurePublicationPending = (error: unknown) => error instanceof HttpError && [403, 404, 409].includes(error.status);
