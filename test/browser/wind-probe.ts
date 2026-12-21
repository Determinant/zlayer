import type { FlightWindPoint, WindVector } from '@zlayer/domain';
import { createLayerStore } from '../../src/core/layers/store';
import type { PluginExports, PluginConnection } from '../../src/core/layers/bridge';
import type { WeatherAwcApi, RouteWindContext, RouteWinds } from '../../src/layers/weather-awc/public';

export function createWindProbe() {
  const runTime = Date.UTC(2026, 8, 21, 12);
  const context = createLayerStore<RouteWindContext>({ selectedTime: runTime, revision: '1' });
  const probe = {
    runTime, wind: { eastKt: 20, northKt: 10 } as WindVector | null, deferred: false, retries: 0,
    hasCoverage: (_point: FlightWindPoint) => true,
    calls: [] as { points: readonly FlightWindPoint[]; signal: AbortSignal; resolve(): void; reject(message: string): void }[],
    update() { context.publish({ ...context.getSnapshot(), revision: String(Number(context.getSnapshot().revision) + 1) }); },
    republish() { context.publish({ ...context.getSnapshot() }); },
    time(selectedTime: number | null) { context.publish({ ...context.getSnapshot(), selectedTime }); },
  };
  const plugin: PluginExports<WeatherAwcApi> = { publicApi: scope => ({
    routeWindContext: scope.store(context), contextActions: () => [],
    selectDepartureTime: scope.command(time => probe.time(time)),
    retryRouteWinds: scope.command(() => { probe.retries++; }),
    sampleRouteWinds: scope.command(async (points, signal) => {
      const wind = probe.wind;
      const pending = new Promise<RouteWinds>((done, reject) => {
        const resolve = () => done({ samples: points.map(point => probe.hasCoverage(point) ? wind : null), runTime: probe.runTime, stale: false, freshUntil: Date.now() + 600_000 });
        probe.calls.push({ points, signal: AbortSignal.any([signal, scope.signal]), resolve, reject: message => reject(new Error(message)) });
        if (!probe.deferred) resolve();
      });
      return pending;
    }),
  }) };
  return { probe, plugin };
}
declare global { interface Window {
  windProbe: ReturnType<typeof createWindProbe>['probe'] & { connection: PluginConnection };
} }
