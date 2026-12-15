/** Direction of wind motion relative to an aircraft pointing up. */
export function WindArrow({ direction, className }: {
  direction: 'head' | 'tail' | 'left' | 'right' | 'cross'; className: string;
}) {
  const rotation = { head: 0, tail: 180, left: 90, right: -90, cross: 0 }[direction];
  return <svg className={className} viewBox="0 0 24 24" aria-hidden="true" focusable="false"
    fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <path transform={`rotate(${rotation} 12 12)`} d={direction === 'cross'
      ? 'M3 12h18M8 7l-5 5 5 5M16 7l5 5-5 5' : 'M12 3v18M5 14l7 7 7-7'} />
  </svg>;
}
