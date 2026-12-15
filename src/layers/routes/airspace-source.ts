import { AIRSPACE_MAX_BYTES, isAirspaceDocument, isAirspaceManifest,
  type AirspaceBounds, type AirspaceVolume } from '@zlayer/contracts';
import { fetchJson } from '../../core/data/fetch-json';
import { parseGzipJson } from '../../core/data/gzip-json';
import { InvalidDataError } from '../../core/data/errors';
import { verifyBlob } from '../../core/storage/artifacts';
import { chartRoot } from '../../workspace/catalog/feed';
import { pluginStorage } from './storage';
import type { TerrainProfilePath } from '../terrain/public';
import { profileAirspaceBounds, profileAirspaceCrossings, type AirspaceCrossing } from './profile-airspace';

export type { AirspacePoint, AirspaceBounds, AirspaceLimit } from '@zlayer/contracts';
export type AirspaceSnapshot = { volumes: AirspaceVolume[]; loadedAt: number; checkedAt: number; generatedAt: number; updatedAt: number[] };
export type AirspaceProfile = Omit<AirspaceSnapshot, 'volumes'> & { crossings: AirspaceCrossing[] };
const files = pluginStorage.files('airspace', {
  maxEntries: 64, maxBytes: 128 * 1024 * 1024, maxFileBytes: AIRSPACE_MAX_BYTES, maxUnusedMs: 56 * 86400000,
});
const overlaps = (a: AirspaceBounds, b: AirspaceBounds) => a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];

/** Read one complete publisher generation; FAA source interpretation belongs to the builder. */
export async function loadProfileAirspace(bounds: AirspaceBounds[], signal: AbortSignal,
  root = chartRoot()): Promise<AirspaceSnapshot> {
  const manifestUrl = new URL(`${root.replace(/\/$/, '')}/airspace/manifest.json`, globalThis.location?.href).href;
  const manifest = await fetchJson(manifestUrl, isAirspaceManifest, 'Published airspace', { signal, policy: 'network-first' });
  const volumes: AirspaceVolume[] = [];
  const ids = new Set<string>();
  // Bounds include complete polygons, even when they extend beyond their assigned cell.
  for (const dataset of manifest.datasets.filter(d => bounds.some(box => overlaps(d.bounds, box)))) {
    const selected = await files.load({ url: new URL(dataset.file, manifestUrl).href,
      identity: JSON.stringify([1, dataset]), byteLength: dataset.bytes, label: 'Published airspace', signal,
      async validate(bytes, signal) {
        const blob = new Blob([bytes]);
        await verifyBlob(blob, { byteLength: dataset.bytes, sha256: dataset.sha256 }, 'Published airspace');
        signal.throwIfAborted();
        const document = await parseGzipJson(new Response(blob), dataset);
        signal.throwIfAborted();
        if (!isAirspaceDocument(document, dataset)) throw new InvalidDataError('Published airspace has invalid geometry or source identity');
        return document.volumes;
      },
    });
    for (const volume of selected) {
      if (ids.has(volume.id)) throw new InvalidDataError('Published airspace contains duplicate volumes');
      ids.add(volume.id);
      if (bounds.some(box => overlaps(volume.bounds, box))) volumes.push(volume);
    }
  }
  return { volumes, loadedAt: Date.now(), checkedAt: Date.parse(manifest.checkedAt), generatedAt: Date.parse(manifest.generatedAt),
    updatedAt: manifest.sources.map(source => source.updatedAt) };
}

/** Full-resolution geometry stays with preparation; the view receives compact crossings. */
export async function prepareAirspaceProfile(paths: TerrainProfilePath[], signal: AbortSignal, root: string): Promise<AirspaceProfile> {
  const { volumes, ...snapshot } = await loadProfileAirspace(profileAirspaceBounds(paths), signal, root);
  signal.throwIfAborted();
  const crossings = profileAirspaceCrossings(paths, volumes);
  signal.throwIfAborted();
  return { ...snapshot, crossings };
}
