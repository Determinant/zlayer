import type { RouteWinds } from './public';

/** A retained sample can age or go offline while its replacement is pending. */
export function routeWindIsStale(forecast: Pick<RouteWinds, 'stale' | 'checkedAt' | 'freshUntil'>, online: boolean, now = Date.now()) {
  return forecast.stale || !online ||
    forecast.checkedAt !== undefined && now < forecast.checkedAt ||
    forecast.freshUntil !== undefined && now > forecast.freshUntil;
}
