import { expose } from 'comlink';
import type { TerrainProfilePath } from '../terrain/public';
import { prepareAirspaceProfile } from './airspace-source';
import { profileAirspaceCrossings, type ProfileAirspace } from './profile-airspace';

const reader = { prepare: (paths: TerrainProfilePath[], root: string) =>
  prepareAirspaceProfile(paths, new AbortController().signal, root),
  intersect: (paths: TerrainProfilePath[], volumes: ProfileAirspace[]) => profileAirspaceCrossings(paths, volumes) };
export type AirspaceWorker = typeof reader;
expose(reader);
