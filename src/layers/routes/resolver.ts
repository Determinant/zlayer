import type { AirwayDataResponse, NavigationData, PreferredRoutesData, TerminalProceduresData } from '@zlayer/contracts';
import { attachRouteDepartures, captureRadialPositions, createRouteResolver, migrateRouteProfileClimb,
  type MagneticReferenceResolver, type RouteDraft, type RoutePlan } from '@zlayer/domain';

type Resolver = ReturnType<typeof createRouteResolver>;
const recent: Array<{ inputs: readonly unknown[]; resolve: Resolver }> = [];

/** Only normalize after reference acquisition succeeds. Attaching a SID
 * changes its children, so migrate the climb on the final directed legs. */
export function normalizeResolvedRoute(draft: RouteDraft, resolved: RoutePlan, resolve: Resolver, terminal?: TerminalProceduresData) {
  const attached = attachRouteDepartures(captureRadialPositions(draft, resolved), resolved, terminal);
  const plan = attached === draft ? resolved : resolve(attached);
  const normalized = plan.unresolved.length ? attached : migrateRouteProfileClimb(attached, plan);
  return { plan: normalized === attached ? plan : { ...plan, profile: normalized.profile! }, normalized };
}

/** Reuse national indexes across edits and recommendation models. Resource
 * identity, including collection order, preserves the resolver's exact semantics. */
export function routeResolver(data: NavigationData, airways?: AirwayDataResponse,
  terminal?: TerminalProceduresData, preferred?: PreferredRoutesData, magnetic?: MagneticReferenceResolver): Resolver {
  const collections = Object.values(data);
  const inputs = [airways, terminal, preferred, magnetic, ...collections];
  const index = recent.findIndex(entry => entry.inputs.length === inputs.length &&
    entry.inputs.every((value, position) => value === inputs[position]));
  const entry = index >= 0 ? recent.splice(index, 1)[0]!
    : { inputs, resolve: createRouteResolver(collections, airways, terminal, preferred, magnetic) };
  recent.push(entry);
  if (recent.length > 4) recent.shift();
  return entry.resolve;
}
