import { useMemo } from 'react';
import type { NavigationData } from '@zlayer/contracts';
import { featureIdentifiers, isVorReference, parseRadialDefinition, type RouteDraft, type MagneticReferenceResolver } from '@zlayer/domain';
import { magneticField } from '../../core/geo/magnetic-model';
import { fetchMagneticModel } from '../../workspace/catalog/catalog';
import { useRouteResource } from './use-resource';

/** On-demand bearing model with the route resource's cancellation and recovery signals. */
export function useReferenceBearing(revision: string | undefined, active: boolean): MagneticReferenceResolver | undefined {
  const { data: model } = useRouteResource(active && revision ? `bearing-model:${revision}` : undefined,
    signal => fetchMagneticModel(revision!, signal));
  const time = Math.floor(Date.now() / 86_400_000) * 86_400_000;
  return useMemo(() => {
    if (!model) return undefined;
    // A day-stable model evaluation; resolved entries retain this time and declination.
    return (coordinate => {
      const field = magneticField(model, coordinate, 0, time);
      return field && field.horizontal >= 6000 ? { declination: field.declination, model: model.model, epoch: model.epoch, time } : undefined;
    }) satisfies MagneticReferenceResolver;
  }, [model, time]);
}

/** Main plan, Stash and Advise resolve newly entered magnetic positions alike. */
export function useRouteBearing(revision: string | undefined, data: NavigationData, entries?: RouteDraft['entries']) {
  const vorIdentifiers = useMemo(() => new Set(data.navaids?.features.filter(isVorReference).flatMap(featureIdentifiers)), [data.navaids]);
  const needsMagnetic = useMemo(() => entries?.some(entry => {
    const definition = parseRadialDefinition(entry.text);
    if (!definition || definition.bearing === 'true' || definition.bearing === 'radial') return false;
    if (definition.bearing === 'magnetic' || entry.radialPosition?.reference.bearing === 'magnetic') return true;
    return Object.keys(data).length > 0 && !vorIdentifiers.has(definition.station);
  }) ?? false, [entries, data, vorIdentifiers]);
  return useReferenceBearing(revision, needsMagnetic);
}
