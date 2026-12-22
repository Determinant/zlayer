import { createPluginStorage } from '../../core/storage/plugin-storage';

export const pluginStorage = createPluginStorage('navdata',
  name => name.startsWith('feature-tab:') ? `zlayer-ui:${name}` : undefined,
  { previousId: 'navigation', uiRetention: [{ prefix: 'feature-tab:', limit: 128 }] });
