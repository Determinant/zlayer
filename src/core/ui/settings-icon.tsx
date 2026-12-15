/** Shared application settings glyph. The button supplies its accessible name. */
export function SettingsIcon({ size = 22 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"
    strokeLinejoin="round" aria-hidden="true" focusable="false">
    <path d="M10.19 5.24 10.26 2.15 13.74 2.15 13.81 5.24 15.5 5.94 17.74 3.81 20.19 6.26
      18.06 8.5 18.76 10.19 21.85 10.26 21.85 13.74 18.76 13.81 18.06 15.5 20.19 17.74
      17.74 20.19 15.5 18.06 13.81 18.76 13.74 21.85 10.26 21.85 10.19 18.76 8.5 18.06
      6.26 20.19 3.81 17.74 5.94 15.5 5.24 13.81 2.15 13.74 2.15 10.26 5.24 10.19
      5.94 8.5 3.81 6.26 6.26 3.81 8.5 5.94Z" />
    <circle cx="12" cy="12" r="3" />
  </svg>;
}
