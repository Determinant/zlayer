import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react';

type PointerSession = {
  revision: number;
  pointerId: number;
  pointerType: string;
  sourceId: string | undefined;
  startX: number;
  startY: number;
  clientX: number;
  clientY: number;
  sourceBounds: DOMRect;
  axis: 'scrollLeft' | 'scrollTop';
  startScroll: number;
  maxScroll: number;
  mode: 'pending' | 'scrolling' | 'dragging';
  moved: boolean;
  longPressTimer?: number;
  animationFrame?: number;
  element: HTMLElement;
};

export type DragVisual = {
  sourceId: string;
  targetId: string;
  offsetX: number;
  offsetY: number;
  before: boolean;
};

type TokenMenu = {
  revision: number;
  entryId: string;
  ident: string;
  left: number;
  top?: number;
};

const DRAG_THRESHOLD_PX = 6;
const LONG_PRESS_MS = 450;
const MENU_WIDTH_PX = 176;
const AUTO_SCROLL_EDGE_PX = 34;
const AUTO_SCROLL_SPEED_PX = 600;

export function useEditorGestures(revision: number, onMoveEntry: (from: string, to: string) => void) {
  const [expanded, setExpanded] = useState(false);
  const [drag, setDrag] = useState<DragVisual>();
  const [scrolling, setScrolling] = useState(false);
  const [menu, setMenu] = useState<TokenMenu>();
  const formRef = useRef<HTMLFormElement>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const pointerSessionRef = useRef<PointerSession | undefined>(undefined);
  const suppressClickRef = useRef(false);

  const cancelPointer = () => {
    const session = pointerSessionRef.current;
    if (!session) return;
    pointerSessionRef.current = undefined;
    suppressClickRef.current = true;
    releasePointer(session);
    setDrag(undefined);
    setScrolling(false);
  };

  useEffect(() => {
    const editor = editorRef.current;
    // Keep native scrolling and momentum until a hold has activated the drag.
    // A non-passive touch listener is necessary: changing touch-action after
    // pointerdown cannot change ownership of an in-progress gesture on iOS.
    const touchMove = (event: TouchEvent) => {
      const session = pointerSessionRef.current;
      if (!session || session.pointerType !== 'touch') return;
      if (event.touches.length !== 1) { cancelPointer(); return; }
      if (session.mode === 'dragging') {
        if (event.cancelable) event.preventDefault();
        else cancelPointer();
      }
    };
    editor?.addEventListener('touchmove', touchMove, { passive: false });
    return () => editor?.removeEventListener('touchmove', touchMove);
  }, []);

  useEffect(() => {
    if (!menu) return;
    menuButtonRef.current?.focus();
    const closeOnPointerDown = (event: PointerEvent) => {
      if (!formRef.current?.contains(event.target as Node)) setMenu(undefined);
    };
    const closeOnKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setMenu(undefined);
        inputRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', closeOnPointerDown);
    document.addEventListener('keydown', closeOnKeyDown);
    return () => {
      document.removeEventListener('pointerdown', closeOnPointerDown);
      document.removeEventListener('keydown', closeOnKeyDown);
    };
  }, [menu]);

  useEffect(() => {
    setDrag(undefined);
    setScrolling(false);
    setMenu(undefined);
    const secondPointer = (event: PointerEvent) => {
      const session = pointerSessionRef.current;
      if (session && session.pointerId !== event.pointerId) cancelPointer();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && pointerSessionRef.current) {
        event.preventDefault();
        cancelPointer();
      }
    };
    document.addEventListener('pointerdown', secondPointer);
    document.addEventListener('keydown', escape);
    window.addEventListener('blur', cancelPointer);
    return () => {
      document.removeEventListener('pointerdown', secondPointer);
      document.removeEventListener('keydown', escape);
      window.removeEventListener('blur', cancelPointer);
      const session = pointerSessionRef.current;
      pointerSessionRef.current = undefined;
      if (session) {
        suppressClickRef.current = true;
        releasePointer(session);
      }
    };
  }, [revision]);

  const openMenu = (
    entryId: string,
    ident: string,
    element: HTMLButtonElement,
  ) => {
    // Touch contextmenu events can arrive while the finger is still holding.
    if (pointerSessionRef.current?.pointerType === 'touch') return;
    const formBounds = formRef.current?.getBoundingClientRect();
    const tokenBounds = element.getBoundingClientRect();
    const naturalLeft = formBounds ? tokenBounds.left - formBounds.left : 0;
    const maximumLeft = Math.max(0, (formBounds?.width ?? MENU_WIDTH_PX) - MENU_WIDTH_PX);
    setMenu({
      revision,
      entryId,
      ident,
      left: Math.min(maximumLeft, Math.max(0, naturalLeft)),
      ...(expanded && formBounds ? { top: tokenBounds.bottom - formBounds.top + 3 } : {}),
    });
  };

  const clickToken = (event: ReactMouseEvent<HTMLButtonElement>, entryId: string, ident: string) => {
    event.stopPropagation();
    if (event.detail !== 0 && suppressClickRef.current) { event.preventDefault(); return; }
    openMenu(entryId, ident, event.currentTarget);
  };

  const captureClick = (event: ReactMouseEvent<HTMLElement>) => {
    // A released pan can click the strip itself instead of the starting chip.
    // Suppress it before it reaches either the input-focus or button handlers.
    if (event.detail !== 0 && suppressClickRef.current) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const updateDrag = (session: PointerSession) => {
    if (session.sourceId === undefined) return;
    const editor = editorRef.current;
    const target = nearestEntry(editor, session);
    const targetId = target?.entryId ?? session.sourceId;
    const delta = (editor?.[session.axis] ?? 0) - session.startScroll;
    setDrag({
      sourceId: session.sourceId,
      targetId,
      offsetX: session.clientX - session.startX + (session.axis === 'scrollLeft' ? delta : 0),
      offsetY: session.axis === 'scrollTop' ? session.clientY - session.startY + delta : 0,
      before: target?.before ?? false,
    });
  };

  const startDrag = (session: PointerSession) => {
    session.mode = 'dragging';
    suppressClickRef.current = true;
    clearLongPressTimer(session);
    session.element.setPointerCapture(session.pointerId);
    setMenu(undefined);
    updateDrag(session);
    let lastFrame: number | undefined;
    const tick = (time: number) => {
      if (pointerSessionRef.current !== session) return;
      const elapsed = lastFrame === undefined ? 0 : Math.min(32, time - lastFrame);
      lastFrame = time;
      const editor = editorRef.current;
      const previousScroll = editor?.[session.axis];
      if (session.moved) autoScrollEditor(editor, session, elapsed);
      if (editor?.[session.axis] !== previousScroll) updateDrag(session);
      session.animationFrame = window.requestAnimationFrame(tick);
    };
    session.animationFrame = window.requestAnimationFrame(tick);
  };

  const beginPointer = (
    event: ReactPointerEvent<HTMLElement>,
    entryId?: string,
  ) => {
    if (event.button !== 0 || event.isPrimary === false || pointerSessionRef.current) return;
    suppressClickRef.current = false;
    // Chips start their own session before bubbling here. Gaps can pan with a
    // mouse, while fields and approach controls keep their native interaction.
    if (entryId === undefined && (event.pointerType === 'touch' ||
      (event.target as Element).closest('input, textarea, select, button, a, [contenteditable]'))) return;
    const element = event.currentTarget;
    const bounds = (element.closest<HTMLElement>('[data-route-entry]') ?? element).getBoundingClientRect();
    setMenu(undefined);
    if (event.pointerType !== 'touch') {
      event.preventDefault();
      element.setPointerCapture(event.pointerId);
    }
    const editor = editorRef.current!;
    const axis = expanded ? 'scrollTop' : 'scrollLeft';
    const session: PointerSession = {
      revision,
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      sourceId: entryId,
      startX: event.clientX,
      startY: event.clientY,
      clientX: event.clientX,
      clientY: event.clientY,
      sourceBounds: bounds, axis, startScroll: editor[axis],
      maxScroll: Math.max(0, expanded ? editor.scrollHeight - editor.clientHeight : editor.scrollWidth - editor.clientWidth),
      mode: 'pending',
      moved: false,
      element,
    };
    if (entryId !== undefined) {
      session.longPressTimer = window.setTimeout(() => {
        if (pointerSessionRef.current !== session || session.mode !== 'pending') return;
        if (editorRef.current?.[axis] !== session.startScroll) {
          session.mode = 'scrolling';
          suppressClickRef.current = true;
          return;
        }
        startDrag(session);
      }, LONG_PRESS_MS);
    }
    pointerSessionRef.current = session;
  };

  const movePointer = (event: ReactPointerEvent<HTMLElement>) => {
    const session = pointerSessionRef.current;
    if (!session || session.revision !== revision || session.pointerId !== event.pointerId) return;
    session.clientX = event.clientX;
    session.clientY = event.clientY;
    const distance = Math.hypot(
      event.clientX - session.startX,
      event.clientY - session.startY,
    );
    if (distance >= DRAG_THRESHOLD_PX) session.moved = true;
    if (session.mode === 'pending') {
      if (!session.moved) return;
      clearLongPressTimer(session);
      session.mode = 'scrolling';
      suppressClickRef.current = true;
    }
    if (session.mode === 'scrolling') {
      if (session.pointerType === 'touch') return;
      event.preventDefault();
      setScrolling(true);
      const editor = editorRef.current;
      const shift = session.axis === 'scrollTop' ? session.startY - session.clientY : session.startX - session.clientX;
      if (editor) editor[session.axis] = Math.max(0, Math.min(session.maxScroll, session.startScroll + shift));
      return;
    }
    event.preventDefault();
    updateDrag(session);
  };

  const finishPointer = (
    event: ReactPointerEvent<HTMLElement>,
    cancelled: boolean,
  ) => {
    const session = pointerSessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    pointerSessionRef.current = undefined;
    releasePointer(session);
    if (cancelled) suppressClickRef.current = true;
    if (!cancelled && session.revision === revision && session.mode === 'dragging' && session.sourceId !== undefined) {
      // Pointerup can carry a newer position than the last delivered move.
      session.clientX = event.clientX;
      session.clientY = event.clientY;
      const target = nearestEntry(editorRef.current, session);
      if (target && target.entryId !== session.sourceId) onMoveEntry(session.sourceId, target.entryId);
    }
    setDrag(undefined);
    setScrolling(false);
  };

  return { expanded, setExpanded, drag, scrolling, menu: menu?.revision === revision ? menu : undefined, setMenu, formRef, editorRef, inputRef, menuButtonRef,
    openMenu, clickToken, captureClick, beginPointer, movePointer, finishPointer };
}

function releasePointer(session: PointerSession): void {
  clearLongPressTimer(session);
  if (session.animationFrame !== undefined) window.cancelAnimationFrame(session.animationFrame);
  if (session.element.hasPointerCapture(session.pointerId)) session.element.releasePointerCapture(session.pointerId);
}

function clearLongPressTimer(session: PointerSession): void {
  if (session.longPressTimer === undefined) return;
  window.clearTimeout(session.longPressTimer);
  delete session.longPressTimer;
}

function nearestEntry(editor: HTMLElement | null, session: PointerSession): { entryId: string; before: boolean } | undefined {
  if (!editor) return undefined;
  const ordered = [...editor.querySelectorAll<HTMLElement>('[data-route-entry]')];
  if (!ordered.length) return undefined;
  const sourceIndex = ordered.findIndex(element => element.dataset.routeEntry === session.sourceId);
  const vertical = session.axis === 'scrollTop';
  const delta = editor[session.axis] - session.startScroll;
  return ordered.reduce<{ entryId: string; row: number; distance: number; before: boolean }>((nearest, element, index) => {
    // Compare with the source's original slot, not its translated preview.
    const source = index === sourceIndex;
    const rect = source ? session.sourceBounds : element.getBoundingClientRect();
    const left = rect.left - (source && !vertical ? delta : 0);
    const top = rect.top - (source && vertical ? delta : 0);
    const row = vertical ? Math.max(top - session.clientY, session.clientY - top - element.offsetHeight, 0) : 0;
    const distance = Math.max(left - session.clientX, session.clientX - left - element.offsetWidth, 0);
    return row < nearest.row || row === nearest.row && distance < nearest.distance
      ? { entryId: element.dataset.routeEntry!, row, distance, before: index < sourceIndex }
      : nearest;
  }, { entryId: '', row: Infinity, distance: Infinity, before: false });
}

function autoScrollEditor(editor: HTMLElement | null, session: PointerSession, elapsed: number): void {
  if (!editor) return;
  const { clientX, clientY, axis } = session;
  const { left, right, top, bottom } = editor.getBoundingClientRect();
  const vertical = axis === 'scrollTop';
  if (vertical ? clientX < left || clientX > right : clientY < top || clientY > bottom) return;
  const start = vertical ? clientY - top : clientX - left;
  const end = vertical ? bottom - clientY : right - clientX;
  const edge = Math.min(AUTO_SCROLL_EDGE_PX, (start + end) / 2);
  if (edge <= 0 || Math.min(start, end) >= edge) return;
  const speed = Math.min(1, 1 - Math.min(start, end) / edge) * AUTO_SCROLL_SPEED_PX;
  // A translated chip can enlarge the scroll area. Stop at the original content end.
  editor[axis] = Math.max(0, Math.min(session.maxScroll,
    editor[axis] + (start < end ? -1 : 1) * speed * elapsed / 1000));
}
