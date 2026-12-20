import type { WeatherSelection, WeatherProducts } from './state';

type ClockState = Pick<WeatherSelection, 'selectedTime' | 'now' | 'preferences'> & Pick<WeatherProducts, 'products'>;

/** A pinned map observation can stay in history after a flight ETD expires. */
export function routeDepartureTime({ selectedTime, now }: Pick<WeatherSelection, 'selectedTime' | 'now'>) {
  return selectedTime !== null && selectedTime > now ? selectedTime : null;
}

/** Follow advisory boundaries and expire observations after app suspension. */
export function mountWeatherClock(read: () => ClockState, publish: () => void, mapAttached = () => true) {
  let timer: ReturnType<typeof setTimeout>;
  let stopped = false;
  const schedule = () => {
    clearTimeout(timer);
    const state = read(), p = state.preferences;
    const departure = routeDepartureTime(state);
    const active = p.awcGairmet || p.awcFreezing || p.awcSigmet || p.awcConvective || p.awcCwa ||
      p.awcPireps || p.awcRadar || p.awcProgs || p.awcWindBarbs || p.awcGridMode !== 'none';
    const live = mapAttached() && p.awcEnabled && active;
    if (stopped || departure === null && !live || document.visibilityState === 'hidden') return;
    const now = Date.now();
    const boundaries = live ? Object.values(state.products).flatMap(product =>
      product.snapshot?.advisories.flatMap(a => [a.validFrom, ...(a.validTo === null ? [] : [a.validTo])]) ?? []) : [];
    // A route-only departure needs just its expiry timer, bounded to the native
    // timeout range; it does not start a background weather clock or acquisition.
    const next = Math.min(now + (live ? 15_000 : 2_147_483_647),
      ...(departure !== null ? [Math.max(now, departure)] : []), ...boundaries.filter(time => time > now));
    timer = setTimeout(tick, next - now);
  };
  const tick = () => { if (!stopped) { publish(); schedule(); } };
  const events = ['online', 'offline', 'pageshow', 'focus'] as const;
  document.addEventListener('visibilitychange', tick);
  for (const event of events) window.addEventListener(event, tick);
  tick();
  return { schedule, stop() {
    stopped = true; clearTimeout(timer);
    document.removeEventListener('visibilitychange', tick);
    for (const event of events) window.removeEventListener(event, tick);
  } };
}
