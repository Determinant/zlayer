import { constants, open, rename, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { validateHeaderName, validateHeaderValue } from 'node:http';
import { join } from 'node:path';
import { cacheProduct, MiB, routeFor, type Resource } from './weather-resources.ts';
import { digest, type Payload } from './upstream.ts';

type Metadata = Omit<Payload, 'body'> & { resource: Resource; bytes: number; gzipBytes?: number; gzipHash?: string };
export type CacheFile = Metadata & { product: string; file: string; offset: number; immutable: boolean };
export const storedBytes = (entry: Metadata) => entry.bytes + (entry.gzipBytes ?? 0);

const METADATA_LIMIT = 16_384;
const sha256 = /^[a-f0-9]{64}$/;
const origins = new Set(['https://aviationweather.gov', 'https://nomads.ncep.noaa.gov', 'https://storage.googleapis.com',
  'https://noaa-hrrr-bdp-pds.s3.amazonaws.com', 'https://noaa-gfs-bdp-pds.s3.amazonaws.com',
  'https://noaa-mrms-pds.s3.amazonaws.com', 'https://tgftp.nws.noaa.gov']);
const sourceKinds = new Set<Resource['kind']>(['json', 'report-cache', 'station-cache', 'gairmet-cache', 'pirep-cache', 'index',
  'model-metadata', 'range', 'surface', 'coverage-image', 'radar-index', 'radar-data']);

function preparedRoute(resource: Resource) {
  if (resource.kind !== 'prepared') return;
  const url = new URL(resource.url);
  if (url.origin !== 'http://weather.invalid') return;
  const route = routeFor(url.pathname);
  return route.resource.kind === 'prepared' && route.resource.key === resource.key ? route : undefined;
}

function validateMetadata(entry: Metadata, bodySize: number, now: number) {
  const { resource, status, headers, checkedAt, bytes, gzipBytes, gzipHash } = entry;
  const route = preparedRoute(resource);
  if (typeof resource.key !== 'string' || !resource.key ||
    !route && (!sourceKinds.has(resource.kind) || !origins.has(new URL(resource.url).origin) || resource.key.startsWith('/api/weather/'))) {
    throw new Error('Invalid cache resource');
  }
  const immutable = route?.type === 'artifact';
  if (!Number.isSafeInteger(resource.ttl) || resource.ttl <= 0 || resource.ttl > 86_400_000 ||
    !Number.isSafeInteger(checkedAt) || checkedAt < 0 || checkedAt > now ||
    !immutable && now - checkedAt >= resource.ttl) throw new Error('Expired or invalid cache age');
  if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > (route?.resource.maxBytes ?? 16 * MiB) ||
    !sha256.test(entry.sha256) || bodySize !== storedBytes(entry) ||
    gzipBytes !== undefined && (!Number.isSafeInteger(gzipBytes) || gzipBytes <= 0 || gzipBytes > bytes || !sha256.test(gzipHash ?? ''))) {
    throw new Error('Invalid cache body metadata');
  }
  if (![200, 206].includes(status) || !headers || typeof headers !== 'object' || Array.isArray(headers)) throw new Error('Invalid cached response');
  for (const [name, value] of Object.entries(headers)) {
    if (typeof value !== 'string') throw new Error('Invalid cached response header');
    validateHeaderName(name); validateHeaderValue(name, value);
  }
  // Restore current artifact retention without changing the original check time.
  return immutable ? route.resource : undefined;
}

/** Read only the bounded header. Runtime verification state never comes from disk. */
export async function readCacheFile(file: string, now: () => number): Promise<CacheFile> {
  const handle = await open(file, 'r');
  try {
    const prefix = Buffer.alloc(4);
    if ((await handle.read(prefix, 0, 4, 0)).bytesRead !== 4) throw new Error('Truncated cache');
    const size = prefix.readUInt32BE(), offset = size + 4;
    if (!size || size > METADATA_LIMIT) throw new Error('Invalid metadata length');
    const metadata = Buffer.alloc(size);
    if ((await handle.read(metadata, 0, size, 4)).bytesRead !== size) throw new Error('Truncated metadata');
    const entry = JSON.parse(metadata.toString('utf8')) as Metadata;
    const artifact = validateMetadata(entry, (await handle.stat()).size - offset, now());
    const { status, headers, checkedAt, sha256, bytes, gzipBytes, gzipHash } = entry;
    const resource = artifact ?? entry.resource;
    return { file, offset, resource, status, headers, checkedAt, sha256, bytes, product: cacheProduct(resource),
      immutable: !!artifact, ...(gzipBytes === undefined ? {} : { gzipBytes, gzipHash: gzipHash! }) };
  } finally { await handle.close(); }
}

export async function writeCacheFile(directory: string, resource: Resource, payload: Payload, encoded?: Buffer): Promise<CacheFile> {
  const { status, headers, checkedAt, sha256 } = payload;
  const entry: Metadata = { resource, status, headers, checkedAt, sha256, bytes: payload.body.length,
    ...(encoded ? { gzipBytes: encoded.length, gzipHash: digest(encoded) } : {}) };
  const metadata = Buffer.from(JSON.stringify(entry));
  if (metadata.length > METADATA_LIMIT) throw new Error('Cache metadata exceeds its size limit');
  const immutable = preparedRoute(resource)?.type === 'artifact';
  const prefix = Buffer.alloc(4); prefix.writeUInt32BE(metadata.length);
  const file = join(directory, `${randomUUID()}.cache`), temporary = file.replace(/\.cache$/, '.tmp');
  try {
    const handle = await open(temporary, 'wx');
    try {
      await handle.writeFile(prefix); await handle.writeFile(metadata); await handle.writeFile(payload.body);
      if (encoded) await handle.writeFile(encoded);
      await handle.sync();
    } finally { await handle.close(); }
    await rename(temporary, file);
  } catch (error) { await unlink(temporary).catch(() => {}); throw error; }
  return { ...entry, file, offset: metadata.length + 4, product: cacheProduct(resource), immutable };
}

export async function invalidateCacheFile(entry: CacheFile): Promise<void> {
  // Directory permissions can deny unlink while the file is still writable.
  // Invalidate only its metadata length. Open readers keep their body offsets.
  const handle = await open(entry.file, constants.O_WRONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size !== entry.offset + storedBytes(entry)) throw new Error('Cannot invalidate shared or changed cache file');
    await handle.writeFile(Buffer.alloc(4)); await handle.sync();
  } finally { await handle.close(); }
}
