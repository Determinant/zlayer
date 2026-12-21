import { loadEnv, type Plugin, type ProxyOptions } from 'vite';
import { resolve } from 'node:path';

// Preserve the selected backend in dev sessions started before the server rename.
const infoOrigin = process.env.INFO_API_ORIGIN || process.env.WEATHER_API_ORIGIN || 'https://zlayer.fly';

// Local development only; production publishes the static app in dist/.
export const developmentProxy = {
  // Reuse production's prepared data. Override only when developing the backend.
  '/info-server/': {
    target: infoOrigin, changeOrigin: true, proxyTimeout: 60_000,
  },
  '/api/weather/': {
    target: infoOrigin, changeOrigin: true, proxyTimeout: 60_000,
  },
  '/api/notams/': {
    target: infoOrigin, changeOrigin: true, proxyTimeout: 60_000,
  },
  // Narrow FAA-only fallback for PDF.js: FAA's PDF host does not allow CORS.
  '^/faa-procedures/\\d{4}/[-\\w]+\\.[pP][dD][fF](?:\\?.*)?$': {
    target: 'https://aeronav.faa.gov',
    changeOrigin: true,
    proxyTimeout: 120_000,
    rewrite: path => path.replace(/^\/faa-procedures/, '/d-tpp'),
  },
  '/chart-data': {
    target: 'https://charts.tedyin.com',
    changeOrigin: true,
    rewrite: path => path.replace(/^\/chart-data/, '/charts'),
  },
} satisfies Record<string, ProxyOptions>;

/** Opt in to testing a new archive against real AWC data while keeping the
 * shared server's prepared weather, charts and NOTAMs. No extra listener. */
export function localStationHistory(): Plugin {
  return {
    name: 'local-station-history', apply: 'serve',
    configureServer(server) {
      const { mode, root } = server.config;
      if (process.env.INFO_API_ORIGIN || process.env.WEATHER_API_ORIGIN ||
          loadEnv(mode, root, 'ZLAYER_DEV_LOCAL_HISTORY').ZLAYER_DEV_LOCAL_HISTORY !== '1') return;
      async function start() {
        const { tsImport } = await import('tsx/esm/api');
        const { createInfoServer }: typeof import('./info-server/server') =
          await tsImport(resolve(root, 'tools/info-server/server.ts'), import.meta.url);
        return createInfoServer({ directory: resolve(root, '.cache/dev-history'), startUpdates: false,
          log: message => server.config.logger.info(message) });
      }
      let local: ReturnType<typeof start> | undefined;
      server.middlewares.use((req, res, next) => {
        if (!/^\/(?:info-server\/)?api\/weather\/station-history\.json(?:\?|$)/.test(req.url ?? '')) return next();
        void (local ??= start()).then(app => app.server.emit('request', req, res), error => {
          local = undefined;
          next(error);
        });
      });
      server.httpServer?.once('close', () => { void local?.then(app => app.close()).catch(error => server.config.logger.error(String(error))); });
    },
  };
}
