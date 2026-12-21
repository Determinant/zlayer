import { validSpeed, type GpsClock, type GpsFix } from './position';

export const XPLANE_URL = 'ws://127.0.0.1:49002';
const decoder = new TextDecoder();

export type SimulatorAttitude = {
  time: number;
  tilt: { roll: number; pitch: number } | null;
  heading: { degrees: number; magnetic: boolean } | null;
  iasKnots: number | null;
  tasKnots: number | null;
};

function fieldsOf(data: unknown, type: 'XGPS' | 'XATT', count: number): number[] | null {
  if (!(data instanceof ArrayBuffer) || data.byteLength > 512) return null;
  const fields = decoder.decode(data).replace(/[\0\r\n]+$/, '').split(',');
  const name = fields.shift()!;
  if (fields.length !== count || !name.startsWith(type) || !/^[ -~]+$/.test(name)) return null;
  const numbers = fields.map(field => /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(field.trim()) ? Number(field) : NaN);
  return numbers.every(Number.isFinite) ? numbers : null;
}

/** Native XATT uses true heading. The bridge forwards checksum-verified
 * ForeFlight AHRS bodies in network byte order, including their reference bit. */
export function readSimulatorAttitude(data: unknown, time: number): SimulatorAttitude | null {
  if (!(data instanceof ArrayBuffer)) return null;
  const view = new DataView(data);
  if (view.byteLength === 12 && view.getUint16(0) === 0x6501) {
    const roll = view.getInt16(2) / 10, pitch = view.getInt16(4) / 10;
    const raw = view.getUint16(6);
    // Sign-extend the 15-bit angle separately from the magnetic flag.
    const tenths = raw << 17 >> 17;
    const knots = (value: number) => validSpeed(value * 1852 / 3600) ? value : null;
    return { time, tilt: Math.abs(roll) <= 180 && Math.abs(pitch) <= 180 ? { roll, pitch } : null,
      heading: raw !== 0xffff && Math.abs(tenths) <= 3600
        ? { degrees: ((tenths + 3600) % 3600) / 10, magnetic: !!(raw & 0x8000) } : null,
      iasKnots: knots(view.getUint16(8)), tasKnots: knots(view.getUint16(10)) };
  }
  const fields = fieldsOf(data, 'XATT', 3);
  if (!fields) return null;
  const [heading, pitch, roll] = fields as [number, number, number];
  if (heading < 0 || heading > 360 || Math.abs(pitch) > 180 || Math.abs(roll) > 180) return null;
  return { time, tilt: { roll, pitch }, heading: { degrees: heading % 360, magnetic: false },
    iasKnots: null, tasKnots: null };
}

/** One ForeFlight simulator datagram. XGPS has no acquisition timestamp or error radius. */
export function readXPlaneFix(data: unknown, clock: GpsClock): GpsFix | null {
  const numbers = fieldsOf(data, 'XGPS', 5);
  if (!numbers) return null;
  const [lon, lat, msl, track, speed] = numbers as [number, number, number, number, number];
  if (Math.abs(lon) > 180 || Math.abs(lat) > 90 ||
    msl < -1000 || msl > 100_000 || track < 0 || track > 360 || !validSpeed(speed)) return null;
  return { ...clock, coordinates: [lon, lat], speed, track: speed < 1 ? null : track % 360,
    accuracy: 0, altitude: null, altitudeAccuracy: null, simulatedMslMeters: msl, estimated: false };
}
