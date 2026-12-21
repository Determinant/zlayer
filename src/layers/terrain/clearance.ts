export const DEFAULT_TERRAIN_ALTITUDE = 4500;
export const MAX_TERRAIN_ALTITUDE = 25000;
export const TERRAIN_ALTITUDE_STEP = 100;
export const CLEARANCE_CUTOFF = 2000;

// Planning altitudes only. These colors do not establish obstacle clearance.
export const CLEARANCE_COLORS = {
  above: '#ed443e', close: '#ff9826', near: '#ffd42a', below: '#83bd71', far: '#00000000',
} as const;

export const CLEARANCE_BANDS = [CLEARANCE_COLORS.far, CLEARANCE_COLORS.above, CLEARANCE_COLORS.close,
  CLEARANCE_COLORS.near, CLEARANCE_COLORS.below] as const;

export function clearanceBand(clearance: number): number {
  return clearance <= 0 ? 1 : clearance < 500 ? 2 : clearance < 1000 ? 3 : clearance < CLEARANCE_CUTOFF ? 4 : 0;
}

export function clearanceColor(clearance: number, far: string = CLEARANCE_COLORS.far): string {
  const band = clearanceBand(clearance);
  return band ? CLEARANCE_BANDS[band]! : far;
}

export function displayElevation(elevation: number, peak: boolean): number {
  return peak ? Math.ceil(elevation / 100) * 100 : elevation;
}

export function clearanceText(altitude: number, elevation: number): string {
  const difference = altitude - elevation;
  return `${difference < 0 ? '−' : '+'}${Math.abs(difference).toLocaleString('en-US')} ft`;
}

/** Packed tile values are palette indices, not elevation DEMs for 3D terrain.
 * The high byte holds the contour band or the local NavLog clearance category.
 * The low byte holds corridor opacity. Index zero is always transparent. */
export const BAND_OFFSET = 128;
export const BAND_UNIT = 500;
export function packedTerrainValue(height: number, interval: number, opacity: number, profileFt?: number | null): number {
  if (!Number.isFinite(height) || opacity <= 0 || profileFt === null) return 0;
  const top = (Math.floor(height / interval) + 1) * interval;
  const band = profileFt === undefined ? Math.max(1, Math.min(255, top / BAND_UNIT + BAND_OFFSET))
    : clearanceBand(profileFt - top);
  if (!band) return 0;
  return band * 256 + Math.round(Math.max(0, Math.min(1, opacity)) * 255);
}
