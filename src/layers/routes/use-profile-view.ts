import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';

type Window = { start: number; end: number };
type Drag = { x: number; y: number; owner: 'pending' | 'profile' | 'navlog' };
const FULL: Window = { start: 0, end: 1 };
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
function bounded(start: number, span: number): Window {
  const size = clamp(span, 1 / 32, 1), left = clamp(start, 0, 1 - size);
  return { start: left, end: left + size };
}

/** View-only interaction: no route edits or terrain requests while navigating. */
export function useProfileView(width: number, left: number, right: number, onNavigate: () => void) {
  const svg = useRef<SVGSVGElement>(null), current = useRef(FULL), [view, setView] = useState(FULL);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const drag = useRef<Drag>({ x: 0, y: 0, owner: 'pending' });
  const update = useCallback((next: Window) => { onNavigate(); current.current = next; setView(next); }, [onNavigate]);
  const fraction = useCallback((clientX: number) => {
    const box = svg.current!.getBoundingClientRect();
    return clamp(((clientX - box.left) / box.width * width - left) / (right - left), 0, 1);
  }, [width, left, right]);
  const pan = useCallback((amount: number) => {
    const { start, end } = current.current;
    update(bounded(start + amount * (end - start), end - start));
  }, [update]);
  const zoom = useCallback((factor: number, anchor = .5) => {
    const { start, end } = current.current, size = clamp((end - start) / factor, 1 / 32, 1);
    update(bounded(start + (end - start - size) * anchor, size));
  }, [update]);
  const fit = useCallback(() => update(FULL), [update]);
  useEffect(() => {
    const element = svg.current!;
    const wheel = (event: WheelEvent) => {
      event.preventDefault(); event.stopPropagation();
      const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientWidth : 1;
      if (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) pan((event.deltaX || event.deltaY) * scale / (right - left));
      else zoom(Math.exp(-clamp(event.deltaY * scale, -300, 300) * .004), fraction(event.clientX));
    };
    // Keep a two-finger pinch on the plot even when its midpoint moves vertically.
    const touchStart = (event: TouchEvent) => {
      if (pointers.current.size > 1 && event.cancelable) event.preventDefault();
    };
    element.addEventListener('touchstart', touchStart, { passive: false });
    element.addEventListener('wheel', wheel, { passive: false });
    return () => {
      element.removeEventListener('touchstart', touchStart);
      element.removeEventListener('wheel', wheel);
    };
  }, [fraction, pan, zoom, right, left]);
  const pointerDown = (event: PointerEvent<SVGSVGElement>) => {
    if (event.button !== 0) return;
    if (!pointers.current.size) drag.current = { x: event.clientX, y: event.clientY, owner: 'pending' };
    else drag.current.owner = 'profile';
    if ((event.target as Element).closest('[role="button"]:not([data-profile-airspace])')) return;
    event.stopPropagation();
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const pointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const previous = pointers.current.get(event.pointerId);
    if (!previous) return;
    // Native NavLog scrolling can deliver a few pointer moves before pointercancel.
    // Wait for a horizontal drag so finger drift cannot shift the zoomed plot.
    const gesture = drag.current, touch = event.pointerType === 'touch';
    if (gesture.owner === 'pending') {
      const dx = Math.abs(event.clientX - gesture.x), dy = Math.abs(event.clientY - gesture.y);
      if (Math.hypot(dx, dy) > 4) gesture.owner = touch && dy >= dx ? 'navlog' : 'profile';
    }
    if (touch && gesture.owner !== 'profile') return;
    event.preventDefault(); event.stopPropagation();
    const before = [...pointers.current.values()];
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const after = [...pointers.current.values()];
    if (after.length === 1) {
      const box = event.currentTarget.getBoundingClientRect();
      pan(-(event.clientX - previous.x) / box.width * width / (right - left));
    } else if (after.length === 2) {
      const distance = (points: typeof after) => Math.hypot(points[1]!.x - points[0]!.x, points[1]!.y - points[0]!.y);
      const oldDistance = distance(before), newDistance = distance(after);
      if (oldDistance < 5 || newDistance < 5) return;
      const oldMid = fraction((before[0]!.x + before[1]!.x) / 2), newMid = fraction((after[0]!.x + after[1]!.x) / 2);
      const { start, end } = current.current, size = clamp((end - start) * oldDistance / newDistance, 1 / 32, 1);
      update(bounded(start + oldMid * (end - start) - newMid * size, size));
    }
  };
  const pointerEnd = (event: PointerEvent<SVGSVGElement>) => {
    pointers.current.delete(event.pointerId);
    if (event.type === 'pointercancel') onNavigate();
  };
  const keyDown = (event: KeyboardEvent<SVGSVGElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === '+' || event.key === '=') zoom(2);
    else if (event.key === '-') zoom(.5);
    else if (event.key === 'ArrowLeft') pan(-.15);
    else if (event.key === 'ArrowRight') pan(.15);
    else if (event.key === 'Home') fit();
    else return;
    event.preventDefault(); event.stopPropagation();
  };
  return { svg, view, zoom, fit, level: 1 / (view.end - view.start), handlers: {
    onPointerDown: pointerDown, onPointerMove: pointerMove, onPointerUp: pointerEnd,
    onPointerCancel: pointerEnd, onLostPointerCapture: pointerEnd, onKeyDown: keyDown,
    onClickCapture: (event: React.MouseEvent<SVGSVGElement>) => {
      if (drag.current.owner !== 'pending' && event.detail > 0) { event.preventDefault(); event.stopPropagation(); }
    },
  } };
}
