import { lazy, Suspense, useEffect, useId, useState } from 'react';
import type { RoutePlan } from '@zlayer/domain';
import type { AhrsLayer } from './layer';
import { ToolPanel } from '../../core/ui/tool-panel';
import { focusPanelTab } from '../../core/ui/edge-panels';
import { useModalDialog } from '../../core/ui/use-modal-dialog';
import '../../core/ui/confirmation-dialog.css';

const AhrsTool = lazy(() => import('./controls').then(module => ({ default: module.AhrsTool })));

function AhrsBody(props: { layer: AhrsLayer; route: RoutePlan; revision: string; visible: boolean }) {
  const [opened, setOpened] = useState(props.visible);
  useEffect(() => { if (props.visible) setOpened(true); }, [props.visible]);
  // Once opened, retain the tool while stowed so Background preserves sensors
  // and calibration. The lightweight tab shell remains mounted from startup.
  return props.visible || opened ? <Suspense fallback={<p role="status">Loading AHRS…</p>}>
    <AhrsTool {...props} />
  </Suspense> : null;
}

/** Sensor/recording policy belongs to AHRS; the panel host only defers the switch. */
export function AhrsPanel({ layer, route, revision }: { layer: AhrsLayer; route: RoutePlan; revision: string }) {
  const [stow, setStow] = useState<{ next: string | null; proceed: () => boolean } | null>(null);
  const dialog = useModalDialog(!!stow);
  const id = useId();
  const confirm = (mode: 'stop' | 'background') => {
    if (!stow) return;
    if (!stow.proceed()) { setStow(null); return; }
    if (mode === 'stop') layer.stop();
    const target = stow.next ?? 'ahrs';
    dialog.current?.close();
    setStow(null);
    focusPanelTab(target);
  };
  return <>
    <ToolPanel className="map-edge-ahrs" beforeStow={(next, proceed) => {
      if (layer.simulated.getSnapshot()) return true;
      setStow({ next, proceed }); return false;
    }}
      icon={<><circle cx="12" cy="12" r="9" /><path d="M3 12h5l2 2h4l2-2h5M12 3v3m-4 2h8" /></>}>
      {visible => <AhrsBody layer={layer} route={route} revision={revision} visible={visible} />}
    </ToolPanel>
    <dialog ref={dialog} className="confirmation-dialog ahrs-stow-dialog" role="alertdialog"
      aria-labelledby={`${id}-title`} aria-describedby={`${id}-description`}
      onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
      onKeyDown={event => event.stopPropagation()}
      onCancel={event => { event.preventDefault(); event.stopPropagation(); setStow(null); }}>
      <h2 id={`${id}-title`}>Stow AHRS?</h2>
      <p id={`${id}-description`}>Stop the instruments and recording; you'll need to calibrate again. Track-up may still use heading assistance. Background keeps the calibrated instruments running while stowed.</p>
      <div className="confirmation-actions ahrs-stow-actions">
        <button type="button" className="ui-button ui-button--primary ahrs-stow-stop" autoFocus onClick={() => confirm('stop')}>Stop</button>
        <button className="ui-button" type="button" onClick={() => confirm('background')}>Background</button>
        <button className="ui-button" type="button" onClick={() => setStow(null)}>Cancel</button>
      </div>
    </dialog>
  </>;
}
