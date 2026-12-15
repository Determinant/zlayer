import type { LayerStore } from '../../core/layers/store';
import type { TerrainStatus } from './types';
export type TerrainProfilePath = { id: string; startNm: number; distanceNm: number; coordinates: [number, number][] };
/** Paths follow flown order with increasing, nonoverlapping distance intervals. */
export type TerrainProfileQuery = { paths: TerrainProfilePath[]; halfWidthNm: number };
export type TerrainProfileElevation = { elevationFt: number | null; complete: boolean };
export type TerrainProfileBin = TerrainProfileElevation & { pathId: string; startNm: number; endNm: number;
  inner25: TerrainProfileElevation; inner50: TerrainProfileElevation; centerline: TerrainProfileElevation };
/** Bins retain the query's increasing distance order, including gaps. */
export type TerrainProfile = { bins: TerrainProfileBin[]; sourceKey: string; halfWidthNm: number };
export type TerrainApi = {
  readonly status: LayerStore<TerrainStatus>;
  readonly profileSource: LayerStore<string>;
  sampleProfile(query: TerrainProfileQuery, signal: AbortSignal): Promise<TerrainProfile>;
};
