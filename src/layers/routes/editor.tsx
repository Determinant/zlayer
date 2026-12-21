import { RouteEntry, RouteToken } from './editor-tokens';
import { routeEntryComposition } from './composition';
import { expandRouteEntry, routeEntryExpansion } from './expansion';
import { RouteCompositionPanel } from './composition-panel';
import { RadialStationPicker } from './identification-picker';
import { parseRadialDefinition } from '@zlayer/domain';
import { routePointKey } from './selection';
import {
  Fragment,
  useEffect,
  useMemo,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';

import type { RouteApproach, RouteTerminal, RouteEntry as DraftEntry, RoutePlan, RouteWaypoint } from '@zlayer/domain';
import type { CatalogResponse, GeoPointFeature, NavigationData } from '@zlayer/contracts';

import { RouteMenu } from './menu';
import { routeTokenStates } from './waypoint-style';
import { useEditorInput } from './use-editor-input';
import { useBackDismiss } from '../../core/ui/pwa-back';
import { backspaceRouteTokenIndex } from './entry';
import { EMPTY_ROUTE_DRAFT, moveRouteEntry, setRouteApproach, setRouteDeparture, setRouteArrival, type RouteDraft } from './draft';
import type { RouteLoadStatus } from './use-plan';
import type { RouteAirportStations } from './use-references';
import { useEditorGestures } from './use-editor-gestures';
import type { DirectToAction } from './direct-to';
import { DirectToIcon } from './direct-to-icon';
import { RouteApproachPicker } from './approach-picker';
import { RouteTerminalPicker } from './terminal-picker';
import type { RouteMapPreview } from './map-preview';
import type { ProcedureSelection } from '../plates/data';

export type RouteEditorProps = {
  plan: RoutePlan; catalog: CatalogResponse; status: RouteLoadStatus;
  navigationData?: NavigationData | undefined;
  airportStations?: RouteAirportStations | undefined;
  navlogOpen: boolean; navlogId: string; onToggleNavlog(): void;
  update: React.Dispatch<React.SetStateAction<RouteDraft>>;
  onFit(): void;
  onDirectTo?: DirectToAction | undefined;
  onApproachPreview?: ((preview: RouteMapPreview | undefined) => void) | undefined;
  onOpenPlate?: ((selection: ProcedureSelection) => void) | undefined;
  onIdentify?: ((feature: GeoPointFeature, pointId?: string) => void) | undefined;
  tools: ReactNode;
};

type EditorPanel =
  | { kind: 'composition' | 'identify'; entry: DraftEntry }
  | { kind: 'approach' | 'departure' | 'arrival'; entry: DraftEntry; point: RouteWaypoint };

export function RouteEditor({
  plan, catalog, navigationData, airportStations, status, navlogOpen, navlogId, onToggleNavlog,
  update, onFit, onDirectTo, onApproachPreview, onOpenPlate, onIdentify, tools,
}: RouteEditorProps) {
  const revision = plan.revision;
  const { expanded, setExpanded, drag, scrolling, menu, setMenu, formRef, editorRef, inputRef, menuButtonRef,
    openMenu, clickToken, captureClick, beginPointer, movePointer, finishPointer } =
    useEditorGestures(revision, (from, to) => update(current => moveRouteEntry(current, from, to)));
  const { entry, inlineEdit, resetInput, changeEntry, commitEntry, editInline, removeToken, focusToken, scrollTargetRef } =
    useEditorInput(plan, update, inputRef, editorRef, expanded, () => setMenu(undefined));
  const [panel, setPanel] = useState<EditorPanel>();
  useBackDismiss(expanded && !menu && !panel, editorRef, () => setExpanded(false));
  useEffect(() => {
    if (!expanded) return;
    const dismiss = (event: Event) => {
      if (!formRef.current?.contains(event.target as Node)) setExpanded(false);
    };
    document.addEventListener('pointerdown', dismiss, true);
    document.addEventListener('focusin', dismiss);
    return () => {
      document.removeEventListener('pointerdown', dismiss, true);
      document.removeEventListener('focusin', dismiss);
    };
  }, [expanded]);
  const approachPicker = panel && 'point' in panel ? panel : undefined;
  const compositionEntry = panel?.kind === 'composition' ? panel.entry : undefined;
  const identificationEntry = panel?.kind === 'identify' ? panel.entry : undefined;
  const activeIdentification = identificationEntry && plan.entries.find(value => value.id === identificationEntry.id && value.text === identificationEntry.text &&
    !plan.waypoints.some(point => point.source.entryId === value.id));
  const tokenStates = useMemo(() => routeTokenStates(plan), [plan]);
  const canFit = plan.waypoints.length > 0;
  const directToPoint = menu && plan.waypoints.find(point => point.edit?.entryId === menu.entryId);
  const menuEntry = menu && plan.entries.find(entry => entry.id === menu.entryId);
  const identificationPoint = menuEntry && plan.waypoints.find(point => point.source.entryId === menuEntry.id);
  const menuComposition = menuEntry && routeEntryComposition(plan, menuEntry.id);
  const activeComposition = useMemo(() => compositionEntry && plan.entries.includes(compositionEntry)
    ? routeEntryComposition(plan, compositionEntry.id) : undefined, [plan, compositionEntry]);
  const compositionExpansion = useMemo(() => compositionEntry && activeComposition
    ? routeEntryExpansion(plan, compositionEntry.id) : undefined, [plan, compositionEntry, activeComposition]);
  const expansionProblem = compositionExpansion ? undefined : activeComposition?.procedures.length
    ? 'Procedures cannot be expanded into ordinary waypoints without losing their published paths and restrictions.'
    : 'Expansion requires a complete resolved route item. Review the unresolved sections above.';
  const canChooseProcedure = directToPoint?.layer === 'airports';
  const activePicker = approachPicker && plan.entries.includes(approachPicker.entry) &&
    plan.waypoints.some(point => point.edit?.entryId === approachPicker.entry.id && point.layer === 'airports' &&
      point.feature.id === approachPicker.point.feature.id) ? approachPicker : undefined;

  useEffect(() => {
    if (panel && !activePicker && !activeIdentification && !activeComposition) setPanel(undefined);
  }, [panel, activePicker, activeIdentification, activeComposition]);

  const chooseProcedure = (kind: 'approach' | 'departure' | 'arrival', entry: DraftEntry, point: RouteWaypoint) => {
    setMenu(undefined);
    focusToken(entry.id);
    setPanel({ kind, entry, point });
  };
  const finishProcedureChange = (entry: DraftEntry) => {
    setMenu(undefined);
    setPanel(undefined);
    requestAnimationFrame(() => focusToken(entry.id));
  };
  const changeApproach = (entry: DraftEntry, approach: RouteApproach | undefined) => {
    update(draft => setRouteApproach(draft, entry, approach));
    finishProcedureChange(entry);
  };
  const changeArrival = (entry: DraftEntry, arrival: RouteTerminal | undefined) => {
    update(draft => setRouteArrival(draft, entry, arrival));
    finishProcedureChange(entry);
  };
  const changeDeparture = (entry: DraftEntry, departure: RouteTerminal | undefined) => {
    update(draft => setRouteDeparture(draft, entry, departure));
    finishProcedureChange(entry);
  };

  return (
    <form
      className="route-input"
      ref={formRef}
      onClickCapture={event => {
        if ((event.target as Element).closest('.route-menu, .route-tools')) setExpanded(false);
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (entry || inlineEdit) commitEntry();
        else if (canFit) onFit();
      }}
    >
      <RouteMenu plan={plan} catalog={catalog} airportStations={airportStations} navlogOpen={navlogOpen} navlogId={navlogId} onToggleNavlog={onToggleNavlog}
        onOpen={() => setMenu(undefined)} onLoadRoute={draft => {
        resetInput();
        setMenu(undefined);
        update(draft);
      }} onClear={() => {
        resetInput();
        setMenu(undefined);
        update(EMPTY_ROUTE_DRAFT);
        requestAnimationFrame(() => inputRef.current?.focus());
      }} />
      <div
        className={`route-editor${expanded ? ' is-expanded' : ''}${scrolling ? ' is-scrolling' : ''}`}
        ref={editorRef}
        title="Drag to scroll · Hold to reorder"
        onPointerDown={(event) => beginPointer(event)}
        onPointerMove={movePointer}
        onPointerUp={(event) => finishPointer(event, false)}
        onPointerCancel={(event) => finishPointer(event, true)}
        onLostPointerCapture={(event) => finishPointer(event, true)}
        onClickCapture={captureClick}
        onFocus={event => { if (event.target === inputRef.current) setExpanded(true); }}
        onClick={() => { setExpanded(true); inputRef.current?.focus(); }}
        onKeyDown={event => { if (event.key === 'Escape' && !drag) setExpanded(false); }}
      >
        <ol className="route-token-list" aria-label="Route entries">
          {plan.entries.map((item, tokenIndex) => {
            const token = item.text;
            const tokenState = tokenStates[tokenIndex]!;
            const { waypoint } = tokenState;
            const ident = waypoint?.ident ?? token;
            const replacing = inlineEdit?.entryId === item.id && inlineEdit.mode === 'replace';
            return (
              <Fragment key={item.id}>
                {inlineEdit?.entryId === item.id && (
                  <li className="route-inline-entry" data-route-entry={replacing ? item.id : undefined}>
                    <RouteEntry
                      ref={inputRef}
                      value={entry}
                      placeholder={replacing ? `Replace ${ident}` : `Add before ${ident}`}
                      ariaLabel={replacing ? `Replace route item ${ident}` : `Add waypoint before ${ident}`}
                      onChange={changeEntry}
                      onKeyDown={(event) => {
                        if (event.key === 'Escape') {
                          event.preventDefault();
                          resetInput();
                        }
                      }}
                      onBlur={() => commitEntry()}
                    />
                  </li>
                )}
                {!replacing && <RouteToken
                  entryId={item.id}
                  ident={ident}
                  approach={item.approach}
                  arrival={item.arrival}
                  onChooseArrival={waypoint?.layer === 'airports' ? () => chooseProcedure('arrival', item, waypoint) : undefined}
                  onRemoveArrival={() => changeArrival(item, undefined)}
                  departure={item.departure}
                  onChooseDeparture={waypoint?.layer === 'airports' ? () => chooseProcedure('departure', item, waypoint) : undefined}
                  onRemoveDeparture={() => changeDeparture(item, undefined)}
                  onChooseApproach={waypoint?.layer === 'airports' ? () => chooseProcedure('approach', item, waypoint) : undefined}
                  onRemoveApproach={() => changeApproach(item, undefined)}
                  {...tokenState}
                  pending={status === 'loading'}
                  drag={drag}
                  onPointerDown={(event) => beginPointer(event, item.id)}
                  onClick={(event) => clickToken(event, item.id, ident)}
                  onOpenMenu={(element) => openMenu(item.id, ident, element)}
                />}
              </Fragment>
            );
          })}
        </ol>
        {!inlineEdit && (
          <RouteEntry
            ref={inputRef}
            value={entry}
            placeholder={plan.entries.length === 0 ? 'KSFO SSTIK5 SUSEY EBAYE BURGL IRNMN2 KLAX' : expanded ? 'Waypoint' : ''}
            ariaLabel="Add route waypoint"
            onChange={changeEntry}
            onKeyDown={(event) => {
              const tokenIndex = backspaceRouteTokenIndex(
                event.key,
                entry,
                plan.tokens.length,
              );
              if (tokenIndex !== undefined) {
                event.preventDefault();
                removeToken(plan.entries[tokenIndex]!.id);
              }
              if (event.key === 'Escape') resetInput();
            }}
            onBlur={() => commitEntry()}
          />
        )}
      </div>

      <div className="route-tools" onPointerDown={() => setMenu(undefined)}>
        {tools}
      </div>

      {menu && (
        <div
          className="route-token-menu"
          style={{ left: menu.left, top: menu.top, maxHeight: menu.top === undefined ? undefined :
            `max(0px, calc(var(--safe-height) - var(--topbar-height) - ${menu.top + 16}px))` } as CSSProperties}
          role="menu"
          aria-label={`${menu.ident} actions`}
          onKeyDown={event => {
            if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')];
            const at = items.indexOf(document.activeElement as HTMLButtonElement);
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
              : (at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
            items[next]?.focus();
          }}
        >
          <span>{menu.ident}</span>
          {menuComposition && menuEntry && <button ref={menuButtonRef} type="button" role="menuitem"
            onClick={() => { setMenu(undefined); setPanel({ kind: 'composition', entry: menuEntry }); }}>Show composition</button>}
          {onDirectTo && directToPoint && <button ref={menuComposition ? undefined : menuButtonRef} type="button" className="route-menu-direct-to" role="menuitem"
            onClick={() => {
              onDirectTo(directToPoint.feature, directToPoint);
              setMenu(undefined);
              resetInput();
                    inputRef.current?.focus();
            }}><DirectToIcon />Direct to</button>}
          {canChooseProcedure && menuEntry && directToPoint && <button type="button" role="menuitem"
            ref={menuComposition || onDirectTo && directToPoint ? undefined : menuButtonRef}
            onClick={() => chooseProcedure('approach', menuEntry, directToPoint)}>
            {menuEntry.approach ? 'Change approach…' : 'Choose approach…'}
          </button>}
          {menuEntry?.approach && <button type="button" role="menuitem" className="route-menu-remove"
            onClick={() => changeApproach(menuEntry, undefined)}>Remove approach</button>}
          {canChooseProcedure && menuEntry && directToPoint && <button type="button" role="menuitem"
            onClick={() => chooseProcedure('departure', menuEntry, directToPoint)}>
            {menuEntry.departure ? 'Change SID…' : 'Choose SID…'}
          </button>}
          {canChooseProcedure && menuEntry && directToPoint && <button type="button" role="menuitem"
            onClick={() => chooseProcedure('arrival', menuEntry, directToPoint)}>
            {menuEntry.arrival ? 'Change STAR…' : 'Choose STAR…'}
          </button>}
          {menuEntry?.arrival && <button type="button" role="menuitem" className="route-menu-remove"
            onClick={() => changeArrival(menuEntry, undefined)}>Remove STAR</button>}
          {menuEntry?.departure && <button type="button" role="menuitem" className="route-menu-remove"
            onClick={() => changeDeparture(menuEntry, undefined)}>Remove SID</button>}
          <button
            ref={menuComposition || onDirectTo && directToPoint || canChooseProcedure ? undefined : menuButtonRef}
            type="button"
            className="route-menu-add"
            role="menuitem"
            onClick={() => editInline(menu.entryId, 'insert')}
          >
            Add waypoint before
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => editInline(menu.entryId, 'replace')}
          >
            Replace route item
          </button>
          {onIdentify && identificationPoint && <button type="button" role="menuitem" onClick={() => {
            setMenu(undefined); setPanel(undefined);
            onIdentify(identificationPoint.feature, routePointKey(identificationPoint));
          }}>Identify point…</button>}
          {menuEntry && !identificationPoint && parseRadialDefinition(menuEntry.text) &&
            <button type="button" role="menuitem" onClick={() => { setMenu(undefined); setPanel({ kind: 'identify', entry: menuEntry }); }}>Choose reference point…</button>}
          <button
            type="button"
            className="route-menu-remove"
            role="menuitem"
            onClick={() => removeToken(menu.entryId)}
          >
            Remove route item
          </button>
        </div>
      )}
      {compositionEntry && activeComposition && <RouteCompositionPanel ident={compositionEntry.text} composition={activeComposition}
        expansionProblem={expansionProblem}
        onExpand={compositionExpansion ? () => {
          const id = compositionEntry.id;
          const previous = plan.entries[plan.entries.indexOf(compositionEntry) - 1];
          scrollTargetRef.current = id;
          update(current => expandRouteEntry(current, plan, id));
          setPanel(undefined);
          requestAnimationFrame(() => {
            if (!focusToken(id) && !(previous && focusToken(previous.id))) inputRef.current?.focus();
          });
        } : undefined}
        onClose={(restoreFocus = true) => {
          setPanel(undefined);
          if (restoreFocus) requestAnimationFrame(() => focusToken(compositionEntry.id));
        }} />}
      {activeIdentification && <RadialStationPicker plan={plan} entry={activeIdentification} data={navigationData}
        catalog={catalog} update={update} onPreviewChange={onApproachPreview}
        onClose={(restoreFocus = true) => { setPanel(undefined);
          if (restoreFocus) requestAnimationFrame(() => focusToken(activeIdentification.id)); }} />}
      {activePicker?.kind === 'approach' && <RouteApproachPicker ident={activePicker.point.ident} feature={activePicker.point.feature}
        navigationData={navigationData}
        resource={catalog.procedures} selected={activePicker.entry.approach}
        routeResource={catalog.terminalProcedures} revision={catalog.revision}
        arrival={plan.waypoints.find(point => point.edit?.entryId === activePicker.entry.id)?.approachArrival}
        onClose={(restoreFocus = true) => {
          setPanel(undefined);
          if (restoreFocus) requestAnimationFrame(() => focusToken(activePicker.entry.id));
        }} onOpenPlate={onOpenPlate} onPreviewChange={onApproachPreview}
        onSelect={approach => changeApproach(activePicker.entry, approach)} />}
      {activePicker && activePicker.kind !== 'approach' && <RouteTerminalPicker kind={activePicker.kind} ident={activePicker.point.ident} feature={activePicker.point.feature}
        navigationData={navigationData} resource={catalog.procedures} selected={activePicker.entry[activePicker.kind]}
        routeResource={catalog.terminalProcedures} revision={catalog.revision} onOpenPlate={onOpenPlate} onPreviewChange={onApproachPreview}
        onClose={(restoreFocus = true) => {
          setPanel(undefined);
          if (restoreFocus) requestAnimationFrame(() => focusToken(activePicker.entry.id));
        }} onSelect={selection => activePicker.kind === 'arrival' ? changeArrival(activePicker.entry, selection) : changeDeparture(activePicker.entry, selection)} />}
    </form>
  );
}
