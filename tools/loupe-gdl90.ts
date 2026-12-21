import type { Socket } from 'node:dgram';

/** Loupe sends one escaped GDL90 frame per datagram, including the little-endian FCS. */
function unpack(packet: Buffer) {
  if (packet.length < 5 || packet.length > 84 || packet[0] !== 0x7e || packet.at(-1) !== 0x7e) return;
  const bytes = Buffer.alloc(packet.length - 2);
  let length = 0;
  for (let i = 1; i < packet.length - 1; i++) {
    let byte = packet[i]!;
    if (byte === 0x7e) return;
    if (byte === 0x7d) {
      byte = packet[++i]!;
      if (byte !== 0x5e && byte !== 0x5d) return;
      byte ^= 0x20;
    }
    bytes[length++] = byte;
  }
  if (length < 3) return;
  const body = bytes.subarray(0, length - 2);
  let crc = 0;
  for (const byte of body) {
    for (let bit = 0; bit < 8; bit++) crc = ((crc << 1) ^ (crc & 0x8000 ? 0x1021 : 0)) & 0xffff;
    crc ^= byte;
  }
  return crc === bytes.readUInt16LE(body.length) ? body : undefined;
}

/** One Loupe update is a burst of heartbeat, ownship, geometric altitude and ID.
 * Wait for the ID's MSL flag. The ownship pressure altitude cannot substitute for it. */
export function createLoupeDecoder() {
  let deadline = -Infinity;
  let ownship: Buffer | undefined;
  let feet: number | undefined;
  return (packet: Buffer, now = performance.now()) => {
    const msg = unpack(packet);
    if (!msg) return;
    // AHRS has its own cadence and validity, independent of the GPS burst.
    // Preserve the heading reference bit and unavailable fields for the PFD.
    if (msg[0] === 0x65 && msg[1] === 1 && msg.length === 12) return msg;
    if (msg[0] === 0) {
      deadline = msg.length === 7 && (msg[1]! & 0x80) ? now + 500 : -Infinity;
      ownship = undefined;
      feet = undefined;
    } else if (now <= deadline) {
      if (msg[0] === 10 && msg.length === 28) {
        ownship = msg;
        feet = undefined;
      } else if (msg[0] === 11 && msg.length === 5 && !(msg[3]! & 0x80)) {
        feet = msg.readInt16BE(1) * 5;
      } else if (msg[0] === 0x65 && msg[1] === 0) {
        deadline = -Infinity;
        if (!ownship || feet === undefined || msg.length !== 39 || msg[2] !== 1 || !(msg[38]! & 1)) return;
        const lat = ownship.readIntBE(5, 3) * 180 / 0x800000;
        const lon = ownship.readIntBE(8, 3) * 180 / 0x800000;
        const knots = ownship.readUInt16BE(14) >>> 4;
        if (Math.abs(lat) > 90 || knots === 0xfff || (ownship[12]! & 3) !== 1) return;
        const track = ownship[17]! * 360 / 256;
        return Buffer.from(['XGPSLoupe', lon, lat, feet * 0.3048, track, knots * 1852 / 3600].join(','));
      }
    }
    return undefined;
  };
}

/** Only request the plugin's single reply destination while a local reader needs it. */
export function listenLoupe(udp: Socket, port: number, active: () => boolean, send: (packet: Buffer) => void) {
  const decode = createLoupeDecoder();
  const discover = () => {
    if (active()) udp.send(JSON.stringify({ App: 'ForeFlight', GDL90: { port: udp.address().port } }), port, '127.0.0.1');
  };
  const timer = setInterval(discover, 5000);
  udp.once('close', () => clearInterval(timer));
  udp.on('message', (data, from) => {
    if (!active() || from.address !== '127.0.0.1' || from.port !== port) return;
    const packet = decode(data);
    if (packet) send(packet);
  });
  return discover;
}
