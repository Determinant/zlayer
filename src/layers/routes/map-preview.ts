import type { RoutePlan } from '@zlayer/domain';

/** Temporary map plans; selecting a preview does not edit the saved route. */
export type RoutePreview = {
  routes: { key: string; plan: RoutePlan }[];
  selectedKey: string;
};
export function selectedPreview(preview?: RoutePreview) {
  return preview?.routes.find(route => route.key === preview.selectedKey) ?? preview?.routes[0];
}

export type RoutePreviewInset = { right: number; bottom: number };
export type RouteMapPreview = RoutePreview & { inset: RoutePreviewInset; preserveView?: boolean };
