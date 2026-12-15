import { isRecord } from '@zlayer/contracts';
import { isAircraftPerformance, type AircraftPerformance } from '@zlayer/domain';
import { pluginStorage } from './storage';

const slot = pluginStorage.slot('aircraft');
export const AIRCRAFT_CHANGED = 'zlayer-route-aircraft-changed';
export const AIRCRAFT_KEY = slot.key;
export function readAircraft(storage?: Pick<Storage, 'getItem' | 'setItem'>): AircraftPerformance[] {
  const raw = slot.read(storage);
  if (raw === null) return [];
  const value: unknown = JSON.parse(raw);
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.aircraft) || value.aircraft.length > 100 ||
    !value.aircraft.every(isAircraftPerformance) || new Set(value.aircraft.map(a => a.id)).size !== value.aircraft.length) {
    throw new Error('Saved aircraft could not be read. Existing data has been left untouched.');
  }
  return value.aircraft;
}
export function changeAircraft(next: AircraftPerformance | undefined, expected: AircraftPerformance | undefined,
  storage?: Pick<Storage, 'getItem' | 'setItem'>): AircraftPerformance[] {
  if (!next && !expected || next && !isAircraftPerformance(next)) throw new Error('Enter valid aircraft performance.');
  const aircraft = readAircraft(storage), id = (expected ?? next)!.id;
  const previous = aircraft.find(item => item.id === id);
  if (JSON.stringify(previous) !== JSON.stringify(expected)) throw new Error('This aircraft changed in another window. Select it again before saving.');
  const updated = aircraft.filter(item => item.id !== id);
  if (next) updated.push(next);
  if (updated.length > 100) throw new Error('The aircraft library is full. Remove an unused aircraft first.');
  slot.write(JSON.stringify({ version: 1, aircraft: updated }), storage);
  return updated;
}
export async function saveAircraft(next: AircraftPerformance | undefined, expected: AircraftPerformance | undefined) {
  if (!navigator.locks) throw new Error('Saving aircraft requires browser window coordination.');
  return navigator.locks.request(AIRCRAFT_KEY, { ifAvailable: true }, lock => {
    if (!lock) throw new Error('Another window is saving aircraft. Try again.');
    const aircraft = changeAircraft(next, expected);
    window.dispatchEvent(new Event(AIRCRAFT_CHANGED));
    return aircraft;
  });
}
