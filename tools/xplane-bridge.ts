import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { parseArgs } from 'node:util';
import { WebSocket, WebSocketServer } from 'ws';
import { listenLoupe } from './loupe-gdl90.ts';

const origins = ['http://localhost:4173', 'http://127.0.0.1:4173', 'https://zlayer.fly'];

type Input = { mode: 'xgps'; broadcast?: boolean } | { mode: 'gdl90'; discoveryPort?: number };

export function startBridge(input: Input, wsPort = 49002, udpPort = input.mode === 'gdl90' ? 4000 : 49002) {
  const udp = createSocket('udp4');
  const ws = new WebSocketServer({
    host: '127.0.0.1', port: wsPort, maxPayload: 1024,
    verifyClient: ({ origin }: { origin?: string }) => origin === undefined || origins.includes(origin),
  });
  ws.on('connection', client => client.on('error', () => client.terminate()));
  const forward = (packet: Buffer) => {
    for (const client of ws.clients) {
      // Skip slow readers instead of accumulating stale telemetry.
      if (client.readyState === WebSocket.OPEN && client.bufferedAmount < 64 * 1024) client.send(packet);
    }
  };
  if (input.mode === 'gdl90') {
    const discover = listenLoupe(udp, input.discoveryPort ?? 63093, () => ws.clients.size > 0, forward);
    udp.once('listening', () => {
      ws.on('connection', discover);
      discover();
    });
  } else {
    udp.on('message', forward);
  }
  udp.bind(udpPort, input.mode === 'xgps' && input.broadcast ? '0.0.0.0' : '127.0.0.1');
  return { udp, ws };
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { broadcast: { type: 'boolean' }, gdl90: { type: 'boolean' } } });
  if (values.gdl90 && values.broadcast) throw new Error('Choose either --gdl90 or --broadcast.');
  const { udp, ws } = startBridge(values.gdl90 ? { mode: 'gdl90' } : { mode: 'xgps', broadcast: !!values.broadcast });
  await Promise.all([once(udp, 'listening'), once(ws, 'listening')]);
  if (values.gdl90) console.log('GDL90 discovery on 127.0.0.1:63093 while a WebSocket reader is connected');
  console.log(`${values.gdl90 ? 'GDL90' : 'XGPS'} UDP ${udp.address().address}:${udp.address().port} -> ws://127.0.0.1:49002`);
  udp.once('message', (_, from) => console.log(`Receiving UDP from ${from.address}:${from.port}`));
}
