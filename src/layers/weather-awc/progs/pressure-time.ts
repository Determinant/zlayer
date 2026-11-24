import type { WeatherState } from '../controller';
import type { GlobalPressureCatalog } from '@zlayer/contracts';

/** Native three-hour forecasts hold until the next frame. Never extrapolate
 * outside the published horizon or present a future frame as current. */
export function globalPressureFrame(catalog: GlobalPressureCatalog | undefined, selectedTime: number | null, now: number) {
  const time = selectedTime ?? now;
  if (!catalog || catalog.runTime > now || time < catalog.runTime || time > catalog.frames.at(-1)!.validTime) return undefined;
  for (let i = catalog.frames.length - 1; i >= 0; i--) if (catalog.frames[i]!.validTime <= time) return catalog.frames[i];
  return undefined;
}

/** Prefer the complete global field only after renderer acceptance. Regional
 * WPC pressure remains useful while a global file is absent, loading or failed. */
export function globalPressureShown(state: WeatherState): boolean {
  const file = globalPressureFrame(state.pressure.snapshot, state.selectedTime, state.now);
  return state.preferences.awcEnabled && state.preferences.awcProgs && state.preferences.awcProgsIsobars && !!file &&
    state.pressureDisplay.validTime === file.validTime && state.pressureDisplay.runTime === state.pressure.snapshot!.runTime && !state.pressureDisplay.error;
}
