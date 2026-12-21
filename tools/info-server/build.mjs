import { build } from 'vite';
import { copyFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { loadStatusStyles } from './status-style.ts';

// Bundle the gateway and its CPU workers. Enabled NMS also needs Linux flock.
await build({ configFile: false, publicDir: false, logLevel: 'warn', ssr: { noExternal: true },
  define: { __INFO_STATUS_STYLES__: JSON.stringify(loadStatusStyles()) },
  build: { ssr: true, outDir: 'tools/info-server/dist', emptyOutDir: true,
    rolldownOptions: { input: { main: 'tools/info-server/main.ts', server: 'tools/info-server/server.ts', worker: 'tools/info-server/worker.ts',
      'radar-worker': 'tools/info-server/radar-worker.ts', 'progs-worker': 'tools/info-server/progs-worker.ts',
      'progs-coverage-worker': 'tools/info-server/progs-coverage-worker.ts',
      'report-worker': 'tools/info-server/report-worker.ts',
      'history-worker': 'tools/info-server/history-worker.ts',
      'pressure-worker': 'tools/info-server/pressure-worker.ts',
      'notams-worker': 'tools/info-server/notams-worker.ts', 'check-info-api': 'tools/check-info-api.ts',
      'replay-notams': 'tools/replay-notams.ts', 'replay-notam-bulk': 'tools/replay-notam-bulk.ts',
      'replay-info-capacity': 'tools/replay-info-capacity.ts' },
      output: { entryFileNames: '[name].js', chunkFileNames: 'shared-[hash].js' } } } });

await writeFile('tools/info-server/dist/package.json', JSON.stringify({ private: true, type: 'module' }) + '\n');
await copyFile('tools/info-server/vendor/seek-bzip/LICENSE', 'tools/info-server/dist/seek-bzip.LICENSE');
await copyFile(createRequire(import.meta.url).resolve('@fontsource/b612/LICENSE'), 'tools/info-server/dist/b612.LICENSE');
