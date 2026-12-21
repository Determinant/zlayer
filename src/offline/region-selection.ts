import type { DownloadPlan, OfflineFile } from './downloads';

export const isAirspaceFile = (file: OfflineFile) => file.kind === 'chart' && file.product === 'airspace';

// Older clients preserve files on verify but omit unknown top-level fields.
export const hasAirspace = (plan: DownloadPlan) => plan.airspace ?? plan.files.some(isAirspaceFile);

/** Selection is durable; transfer progress and file availability are not. The
 * legacy on-disk envelope is kept readable by older app versions. */
export type RegionSelection = { active?: DownloadPlan; staged?: DownloadPlan };

export function regionSelection(plan: DownloadPlan): RegionSelection {
  if (plan.completedAt) return { active: plan };
  return { staged: plan, ...(plan.previous ? { active: plan.previous } : {}) };
}

/** A region belongs to one publisher, independently of its raster/navigation dates.
 * Existing plans already contain absolute dated feed URLs. Unknown legacy layouts
 * stay separate rather than guessing which saved records an update can retire.
 */
export function regionKey(plan: DownloadPlan): string {
  for (const source of [...plan.references, ...plan.files.filter(file => file.kind === 'chart')]) {
    try {
      const url = new URL(source.url);
      const match = url.pathname.match(/^(.*)\/\d{4}-\d{2}-\d{2}\/(?:nav|tpp|cs|mbtiles)(?:\/|$)/);
      if (match) return JSON.stringify([url.origin + match[1], plan.regionId]);
    } catch { /* Preserve unrecognized legacy selections under their original identity. */ }
  }
  return plan.id;
}

export function supersededRegionPlans(next: DownloadPlan, plans: readonly DownloadPlan[]): DownloadPlan[] {
  const key = regionKey(next);
  return plans.filter(plan => plan.id !== next.id && regionKey(plan) === key && plan.revision <= next.revision);
}

/** Copy only plan metadata. Never persist Download's progress, errors or state. */
export function planMetadata(plan: DownloadPlan): DownloadPlan {
  return { id: plan.id, regionId: plan.regionId, title: plan.title, revision: plan.revision,
    files: plan.files, references: plan.references,
    ...(plan.supplementTargets ? { supplementTargets: plan.supplementTargets } : {}),
    ...(hasAirspace(plan) ? { airspace: true } : {}),
    ...(plan.glide ? { glide: true } : {}),
    ...(plan.terrain ? { terrain: true } : {}),
    ...(plan.bounds ? { bounds: plan.bounds } : {}),
    ...(plan.catalog ? { catalog: plan.catalog } : {}),
    ...(plan.snapshotId ? { snapshotId: plan.snapshotId } : {}),
  };
}

export function stagedPlan(next: DownloadPlan, prior?: DownloadPlan): DownloadPlan {
  // Legacy selections predate the activation receipt. Keep them as candidates
  // until adoption has verified their exact dependencies.
  const active = prior && (regionSelection(prior).active ?? (!prior.snapshotId ? prior : undefined));
  return { ...planMetadata(next), ...(active ? { previous: { ...planMetadata(active),
    ...(active.completedAt ? { completedAt: active.completedAt } : {}) } } : {}) };
}

export function activatedPlan(plan: DownloadPlan, completedAt = Date.now()): DownloadPlan {
  return { ...planMetadata(plan), completedAt };
}

export function isActivated(plan: DownloadPlan): boolean {
  // Old records are adopted only after their durable files have been checked.
  return !plan.snapshotId || !!plan.completedAt;
}
