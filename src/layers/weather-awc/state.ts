import type { PirepState } from './pireps/client';
import type { AdvisoryState } from './client';
import type { RadarState } from './radar/client';
import type { GlobalPressureState } from './progs/pressure-client';
import type { ProgsCoverageState } from './progs/coverage-client';
import type { RadarMotionState } from './radar/motion-client';
import type { AwcAdvisoryProduct, AwcGridField, AwcGridProduct } from '@zlayer/contracts';
import type { GridState } from './grids/controller';
import type { DecodedGrid } from './grids/format';
import type { WeatherAwcPreferences } from './preferences';
import type { SurfaceStates } from './progs/time';

export type GridDisplay = { data: DecodedGrid; mode: AwcGridField; sld: boolean };
export type WeatherTimeProduct = AwcAdvisoryProduct | AwcGridProduct | 'progs' | 'radar';

export type WeatherProducts = {
  products: Record<AwcAdvisoryProduct, AdvisoryState>;
  grid: GridState;
  wind: GridState;
  pireps: PirepState;
  radar: RadarState;
  radarMotion: RadarMotionState;
  progs: SurfaceStates;
  /** Inactive selection metadata survives release of decoded pressure charts. */
  retainedProgsTimes?: readonly number[] | undefined;
  pressure: GlobalPressureState;
  coverage: ProgsCoverageState;
};

export type WeatherSelection = {
  preferences: WeatherAwcPreferences;
  now: number;
  selectedTime: number | null;
  /** NavLog ETDs survive catalog changes and return to Now when they elapse. */
  selectedTimeSource: 'timeline' | 'departure';
  selectedIds: string[];
  gridPoint?: { longitude: number; latitude: number } | undefined;
  pirepSelection: { id?: string; request: number } | null;
};

export type WeatherDisplay = {
  /** Explicit recovery requests; healthy renderers keep their current resources. */
  forecastRetry: number;
  advisoryRetry: number;
  advisoryDisplay: { loading: boolean; ids: string[]; error?: string };
  gridDisplay?: GridDisplay | undefined;
  gridRenderError?: string | undefined;
  windDisplay?: DecodedGrid | undefined;
  windRenderError?: string | undefined;
  pirepRetry: number;
  pirepView: string[];
  pirepHighlight?: string | undefined;
  pirepDisplay: { loading: boolean; error?: string };
  radarRetry: number;
  radarDisplay: { loading: boolean; sites: string[]; error?: string };
  radarMotionDisplay: { loading: boolean; cells: number; stations: number; oldest?: number; newest?: number; error?: string };
  progsRetry: number;
  progsRenderError?: string | undefined;
  pressureDisplay: { loading: boolean; validTime?: number; runTime?: number; error?: string };
  coverageDisplay: { loading: boolean; validTime?: number; error?: string };
};

// Publish one consistent snapshot across products, timeline and renderer receipts.
export type WeatherState = WeatherProducts & WeatherSelection & WeatherDisplay;
