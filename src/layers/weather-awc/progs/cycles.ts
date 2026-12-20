type Cycle = { validTime: number; referenceTime: number };
/** AWC publishes short/medium-range products on independent schedules. Coverage
 * can contract without a rollback; compare the leading stop and shared cycles,
 * never use the farthest forecast as a catalog revision. */
export function isOlderSurfaceCatalog(next: readonly Cycle[],
  previous: readonly Cycle[]): boolean {
  return !!previous.length && (next[0]!.validTime < previous[0]!.validTime ||
    next.some(frame => previous.some(old => old.validTime === frame.validTime && old.referenceTime > frame.referenceTime)));
}
