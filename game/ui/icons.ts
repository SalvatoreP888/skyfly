const drawings = {
  drift: '<path d="M3 18h3c7 0 7-12 15-12m-5-3 5 3-3 5"/><path d="M3 12h2m-2-5h6"/>',
  horizon: '<path d="m2 11 7 1 3 3 3-3 7-1M5 18h14M12 5v4"/>',
  check: '<path d="m4 12 5 5L20 6"/>',
  replay: '<path d="M4 10a8.5 8.5 0 1 1 1 7M4 5v5h5"/><path d="m10 8 6 4-6 4z"/>',
  atlas: '<path d="M4 8 7 3h10l3 5v8l-4 5H8l-4-5Z"/><path d="m4 8 3.5 5h9L20 8M6 9h12M9 18h6"/>',
  hammer:
    '<path d="m12 7 5-5 5 5-5 5m-1 0-4 4-5-5 4-4m-2 7L3 20l-1-2 6-6M16 3l5 5m-12 2 5 5"/><circle cx="14.5" cy="8.5" r="2.5"/>',
  plus: '<path d="M5 12h14M12 5v14"/>',
  minus: '<path d="M5 12h14"/>',
  save: '<path d="M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5"/>',
  mark: '<path d="M6 3h12v18l-6-4-6 4z"/>',
  hide: '<path d="M3 3l18 18M10 5c5-1 9 2 12 7-1 2-2 3-4 5M5 7q-2 2-3 5 4 8 13 7M9 10a3 3 0 0 0 5 5"/>',
  mouse: '<rect x="5" y="2" width="14" height="20" rx="7"/><path d="M12 6v4"/>',
  pause: '<path d="M6 4h4v16H6zM14 4h4v16h-4z" fill="currentColor" stroke="none"/>',
  play: '<path d="m6 4 13 8-13 8z" fill="currentColor"/>',
  sound: '<path d="M3 9h4l5-5v16l-5-5H3zM16 8q4 4 0 8m3-11q7 7 0 14"/>',
  mute: '<path d="M3 9h4l5-5v16l-5-5H3zM16 9l6 6m0-6-6 6"/>',
  full: '<path d="M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5"/>',
  small: '<path d="M4 9h5V4m6 0v5h5M4 15h5v5m11-5h-5v5"/>',
  left: '<path d="m15 5-7 7 7 7"/>',
  right: '<path d="m9 5 7 7-7 7"/>',
  pin: '<path d="M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="2.8"/>',
  keys: '<rect x="1" y="5" width="22" height="14" rx="2"/><path d="M5 9h.5m4 0h.5m4 0h.5m4 0h.5M5 12h.5m4 0h.5m4 0h.5m4 0h.5M8 15h8"/>',
  game: '<path d="M7 6h10q3 0 4 4l1 6c.5 3-2 4-4 2l-3-3H9l-3 3c-2 2-5 1-4-2l1-6q1-4 4-4Z"/><path d="M6 11h4m-2-2v4m7-1h.1m2.4-2h.1"/>',
  settings:
    '<path d="M3 6h4m4 0h10M3 12h10m4 0h4M3 18h4m4 0h10"/><circle cx="9" cy="6" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="9" cy="18" r="2"/>',
  camera: '<path d="M3 7h4l2-3h6l2 3h4v13H3z"/><circle cx="12" cy="13" r="4"/>',
  power: '<path d="M12 2v10M6 5.5a9 9 0 1 0 12 0"/>',
  arrow: '<path d="M3 12h17m-7-7 7 7-7 7"/>',
  close: '<path d="M5 5l14 14M19 5 5 19"/>',
  rise: '<path d="m5 12 7-7 7 7m-14 7 7-7 7 7"/>',
  descend: '<path d="m5 5 7 7 7-7M5 18h14"/>',
  brake: '<path d="M6 5a9 9 0 0 0 0 14M18 5a9 9 0 0 1 0 14"/><circle cx="12" cy="12" r="5"/>',
  roll: '<path d="M19 6A9 9 0 1 0 21 15M19 2v5h-5m-2 5-7-1m7 1 7-1m-7 1V9"/>',
  boost: '<path d="m5 5 7 7-7 7m7-14 7 7-7 7" stroke-width="2.6"/>',
  reset: '<path d="M3 11a9 9 0 1 1 3 8M2 4v7h7"/>',
  back: '<path d="M21 12H4l7-7m-7 7 7 7"/>',
  compass: '<path d="m12 2 8 19-8-5-8 5Z"/>',
  map: '<path d="m3 5 6-2 6 3 6-2v15l-6 2-6-3-6 2ZM9 3v15m6-12v15"/>',
}
export type Icon = keyof typeof drawings
export function icon(name: Icon) {
  return (
    '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
    drawings[name] +
    '</svg>'
  )
}
// Hand-lettered, extended italic wordmark.
export const logo = `<svg aria-hidden="true" viewBox="0 0 498 83" fill="currentColor">
 <g transform="translate(20 1) skewX(-14)">
 <path d="M82 0H16L1 15v23l10 10h46v12H0v19h66l15-15V42L70 31H25V19h57Z"/>
 <path d="M91 0h24v30h6L145 0h22l-32 39 36 40h-28l-23-30h-5v30H91Z"/>
 <path d="M174 0h27l18 29 21-29h25l-35 49v30h-24V49Z"/>
 <path d="M272 0h73v20h-49v13h41v19h-41v27h-24Z"/>
 <path d="M353 0h24v59h37v20h-61Z"/>
 <path d="M388 0h28l19 29 20-29h25l-35 49v30h-24V49Z"/>
 </g>
</svg>`
export const mark = `<svg viewBox="0 0 54 32" fill="currentColor" aria-hidden="true">
<path d="M0 1h12l15 16L42 1h12L27 31Z"/><path fill="var(--accent)" d="M18 1h18l-9 10z"/></svg>`
