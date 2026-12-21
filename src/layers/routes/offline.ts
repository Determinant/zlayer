import type { AirspaceDataset, Bounds, CatalogResponse } from '@zlayer/contracts';
import type { SavedBundle } from '../../offline/bundle-repository';
import { hasAirspace, isAirspaceFile } from '../../offline/region-selection';

export type SavedAirspace = NonNullable<CatalogResponse['airspace']>;

export const overlaps = (a: Bounds, b: Bounds) =>
  a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];

export function airspaceArchiveUrl(root: string, dataset: AirspaceDataset): string {
  return new URL(`${root}/${dataset.file}?sha256=${dataset.sha256}&bytes=${dataset.bytes}`, globalThis.location?.href).href;
}

/** Packages contain whole polygons. Use their declared extents, not their grid cell. */
export function regionAirspaceFiles(source: SavedAirspace, bounds: readonly Bounds[]) {
  return source.datasets.filter(dataset => bounds.some(box => overlaps(box, dataset.bounds)))
    .map(dataset => ({ kind: 'chart' as const, product: 'airspace' as const, url: airspaceArchiveUrl(source.root, dataset),
      byteLength: dataset.bytes, sha256: dataset.sha256 }));
}

/** A route may span several regions. Reuse shared immutable files only when one
 * complete manifest describes every required package. Never splice editions. */
export function savedProfileAirspace(bundles: readonly SavedBundle[], bounds: readonly Bounds[]): SavedAirspace | undefined {
  const files = new Set<string>();
  const sources = new Set<SavedAirspace>();
  for (const { plan, catalog, bounds: region } of bundles) {
    if (!catalog.airspace || !hasAirspace(plan)) continue;
    for (const file of plan.files) if (isAirspaceFile(file)) files.add(file.url);
    if (region.some(area => bounds.some(box => overlaps(area, box)))) sources.add(catalog.airspace);
  }
  return [...sources].sort((a, b) => Date.parse(b.checkedAt) - Date.parse(a.checkedAt))
    .find(source => regionAirspaceFiles(source, bounds).every(file => files.has(file.url)));
}
