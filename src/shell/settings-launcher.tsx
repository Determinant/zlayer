import { useEffect, useState, useSyncExternalStore } from 'react';
import type { GpsController } from '../core/gps/service';
import { TabList, tabPanelProps } from '../core/ui/tabs';
import { formatDate } from '../core/format/time';
import { usePersistentState } from '../core/ui/use-persistent-state';
import { isBoolean } from '../core/storage/ui-state';
import type { CatalogResponse } from '@zlayer/contracts';
import type { CycleSelection } from '../workspace/catalog/cycles';
import { ErrorBoundary } from '../core/layers/error-boundary';
import { AboutLauncher } from './about';
import { SettingsDialog, SettingsLoading } from './settings-dialog';
import OfflineSettings from './settings';
import { AdvancedSettings } from './advanced-settings';
import { PwaUpdateSettings, useUpdateNotification } from './pwa-update';
import { NotificationList } from './notifications';
import type { WorkspaceNotification } from './use-notifications';
import { PluginSettings } from './plugin-settings';
import { AppearanceSettings } from './appearance-settings';
import type { PluginControl } from '../core/layers/use-plugins';
import { SettingsIcon } from '../core/ui/settings-icon';

const SETTINGS_TABS = [
  { value: 'general', label: 'General' },
  { value: 'offline', label: 'Offline' },
  { value: 'plugins', label: 'Plugins' },
  { value: 'notifications', label: 'Notifications' },
] as const;
type SettingsTab = typeof SETTINGS_TABS[number]['value'];

export function SettingsLauncher({ gps, catalog, cycles, selection, onCycleChange, cycleNotice, plugins, onPluginChange, pluginError, notifications }: {
  gps: GpsController;
  notifications: WorkspaceNotification[];
  catalog: CatalogResponse;
  cycles: string[];
  selection: CycleSelection;
  onCycleChange: (selection: CycleSelection) => void;
  cycleNotice?: string | undefined;
  plugins: readonly PluginControl[];
  onPluginChange(id: string, loaded: boolean): void;
  pluginError?: string | undefined;
}) {
  const source = useSyncExternalStore(gps.subscribe, () => gps.getSnapshot().source);
  const [visible, setVisible] = usePersistentState('settings-open', false, isBoolean);
  const [opened, setOpened] = useState(visible);
  const [attempt, setAttempt] = useState(0);
  const [tab, setTab] = usePersistentState<SettingsTab>('settings-tab', 'general',
    (value): value is SettingsTab => SETTINGS_TABS.some(tab => tab.value === value));
  const [offlineOpened, setOfflineOpened] = useState(false);
  useEffect(() => {
    if (!visible || tab !== 'offline' || offlineOpened) return;
    // Let the dialog paint before preparing regional plans. Keep the controller
    // mounted afterward so tab changes and closing Settings cannot stop transfers.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(() => setOfflineOpened(true), 0);
    });
    return () => { cancelAnimationFrame(frame); clearTimeout(timer); };
  }, [visible, tab, offlineOpened]);
  const rasterDates = [...new Set(catalog.charts.map(chart => chart.revision))].sort();
  const updateNotification = useUpdateNotification();
  const retry = () => setAttempt(value => value + 1);
  return <>
    {source === 'xplane' && <strong className="sim-badge" title="Simulated position from X-Plane">SIM</strong>}
    <button type="button" className="ui-button ui-button--icon settings-button" aria-label="Settings and offline downloads"
      title="Settings and offline downloads" onClick={() => { retry(); setOpened(true); setVisible(true); }}>
      <SettingsIcon />
    </button>
    {opened && <SettingsDialog open={visible} onClose={() => setVisible(false)}>
      <TabList id="settings" label="Settings sections" tabs={SETTINGS_TABS} value={tab} onChange={setTab} className="settings-tabs" scrollable />
      <div className="settings-body panel-scroll" {...tabPanelProps('settings', 'general', tab)}>
        <section aria-labelledby="general-settings-title">
          <div className="settings-section-heading">
            <h3 id="general-settings-title">General</h3>
            <AboutLauncher />
          </div>
          <AppearanceSettings />
          <label className="settings-cycle"><span className="settings-field-title">FAA data cycle</span>
            <select className="ui-input" aria-describedby="cycle-description" value={selection}
              onChange={event => onCycleChange(event.target.value)}>
              <option value="latest">Default · Latest</option>
              {cycles.map(revision => <option key={revision} value={revision}>FAA {formatDate(revision)}</option>)}
            </select>
          </label>
          <p id="cycle-description">Browsing FAA {formatDate(catalog.revision)}. Default follows the latest available cycle.
            {' '}This applies to browsing. Offline downloads and updates check Latest; saved regions keep their edition until you update them.</p>
          {rasterDates.some(date => date !== catalog.revision) && <p>Raster charts use the {rasterDates.map(date => formatDate(date)).join(', ')} edition, still effective for this cycle.</p>}
          {cycleNotice && <p className="settings-cycle-notice" role="status">{cycleNotice}</p>}
        </section>
        <PwaUpdateSettings />
        {visible && tab === 'general' && <AdvancedSettings gps={gps} />}
      </div>
      <div className="settings-body panel-scroll" {...tabPanelProps('settings', 'offline', tab)}>
        <ErrorBoundary resetKey={attempt} fallback={error => <div>
          <p className="settings-error" role="alert">Offline settings unavailable: {error.message}</p>
          <button className="ui-button" type="button" onClick={retry}>Retry offline settings</button>
        </div>}>
          {offlineOpened ? <OfflineSettings catalog={catalog} open={visible && tab === 'offline'} /> : <SettingsLoading />}
        </ErrorBoundary>
      </div>
      <div className="settings-body panel-scroll" {...tabPanelProps('settings', 'plugins', tab)}>
        <PluginSettings plugins={plugins} onChange={onPluginChange} error={pluginError} />
      </div>
      <div className="settings-body panel-scroll" {...tabPanelProps('settings', 'notifications', tab)}>
        <NotificationList notices={updateNotification ? [...notifications, updateNotification] : notifications} />
      </div>
    </SettingsDialog>}
  </>;
}
