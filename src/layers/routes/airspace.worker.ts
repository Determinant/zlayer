import { expose } from 'comlink';
import type { TerrainProfilePath } from '../terrain/public';
import { prepareAirspaceProfile } from './airspace-source';
import type { SavedAirspace } from './offline';
import { profileAirspaceCrossings, type ProfileAirspace } from './profile-airspace';

const reader = { prepare: (paths: TerrainProfilePath[], root: string, saved?: SavedAirspace) =>
  prepareAirspaceProfile(paths, new AbortController().signal, root, saved),
  intersect: (paths: TerrainProfilePath[], volumes: ProfileAirspace[]) => profileAirspaceCrossings(paths, volumes) };
export type AirspaceWorker = typeof reader;
expose(reader);
