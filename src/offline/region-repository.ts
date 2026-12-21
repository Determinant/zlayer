import type { DownloadPlan } from './downloads';
import { readOfflineRecord, writeOfflineRecord, writeOfflineRecords } from '../core/storage/database';
import { persistBundleSnapshot } from './bundle-snapshots';
import { isDownloadPlan, REGION_PREFIX } from './plan-records';
import { savedPlans } from './saved-plans';
import { activatedPlan, hasAirspace, regionKey, stagedPlan, supersededRegionPlans } from './region-selection';
import { notifyOfflineInventory } from './inventory-events';

// Callers hold the region download Web Lock through staging, transfer and activation.
export async function stageRegion(plan: DownloadPlan): Promise<DownloadPlan> {
  const stored = await readOfflineRecord(`${REGION_PREFIX}${plan.id}`);
  const prior = isDownloadPlan(stored) ? stored : undefined;
  // Another window may have updated this region while discovery was running.
  // A resumed plan must still own the staged record. New plans have an inline catalog.
  if (!plan.catalog && plan.snapshotId && plan.snapshotId !== prior?.snapshotId) {
    throw new Error('This download changed in another window. Check saved files and try again.');
  }
  if (!hasAirspace(plan)) {
    const key = regionKey(plan);
    const protectedRegion = (await savedPlans(true)).some(other => other.revision <= plan.revision &&
      regionKey(other) === key && (hasAirspace(other) || (other.previous && hasAirspace(other.previous))));
    if (protectedRegion) throw new Error('Airspace data is unavailable. The saved edition is kept.');
  }
  const staged = stagedPlan(await persistBundleSnapshot(plan), prior);
  await writeOfflineRecord(`${REGION_PREFIX}${plan.id}`, staged);
  return staged;
}

export async function activateRegion(plan: DownloadPlan): Promise<DownloadPlan> {
  const active = activatedPlan(await persistBundleSnapshot(plan));
  const obsolete = supersededRegionPlans(active, await savedPlans(true));
  // One commit selects the verified replacement and retires earlier editions.
  // Until it succeeds, the old records still own every saved file. Afterwards,
  // unused bytes are temporary cache: open views and normal cleanup own their life.
  await writeOfflineRecords([
    [`${REGION_PREFIX}${active.id}`, active],
    ...obsolete.map(plan => [`${REGION_PREFIX}${plan.id}`, undefined] as const),
  ], { requireKey: `${REGION_PREFIX}${active.id}` });
  notifyOfflineInventory();
  return active;
}

export async function forgetRegion(id: string): Promise<void> {
  await writeOfflineRecord(`${REGION_PREFIX}${id}`, undefined);
  notifyOfflineInventory();
}
