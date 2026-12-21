import type { DownloadPlan } from './downloads';
import { readBundleSnapshot } from './bundle-snapshots';
import { regionAirspaceFiles } from '../layers/routes/offline';
import { isAirspaceFile } from './region-selection';

export async function airspaceFilesIncluded(plan: DownloadPlan): Promise<boolean> {
  const saved = plan.files.filter(isAirspaceFile);
  if (!plan.airspace && !saved.length) return true;
  const source = (plan.catalog ?? await readBundleSnapshot(plan))?.airspace;
  if (!source || !plan.bounds?.length) return false;
  const expected = regionAirspaceFiles(source, plan.bounds);
  const byUrl = new Map(saved.map(file => [file.url, file]));
  return saved.length === expected.length && expected.every(file => {
    const found = byUrl.get(file.url);
    return found?.sha256 === file.sha256 && found.byteLength === file.byteLength;
  });
}
