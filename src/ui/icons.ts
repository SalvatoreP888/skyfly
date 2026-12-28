// Consistent custom line glyphs used on touch and desktop.
const paths: Record<string, string> = {
  fly: '<path fill="currentColor" stroke="none" d="m2 13 1.2-.6 3.4 2.1 5-2.7-7-6.1L7 4.6l10 4.6 3-1.5c2.6-1.2 3.4 1.2 1 2.5L5 18.5 2 13Zm1 7h18v1.8H3Z"/>',
  plane:
    '<path fill="currentColor" stroke="none" d="M12 1c1 0 1.65.88 1.65 2.25V9l8.79 5.1v2.43l-8.79-2.8v5.22l3 2v1.74l-4.65-1.2-4.65 1.2v-1.74l3-2.1v-5.12l-8.79 2.8v-2.43L10.35 9V3.25C10.35 1.88 11 1 12 1Z"/>',
  suit: '<circle cx="12" cy="4" r="2.05" fill="currentColor" stroke="none"/><path fill="currentColor" stroke="none" d="M9.6 6.4 14.4 6.4C15 6.4 15.5 6.6 15.9 7L19.2 9.6 17.9 13.6 16.4 13.2 16.7 10.6 15.1 8.9 14.5 12.9 14.95 18 16 20.4 15.6 21.7 13.35 21.7 12.65 18 12.4 13.6 12 12.9 11.6 13.6 11.35 18 10.65 21.7 8.4 21.7 8 20.4 9.05 18 9.5 12.9 8.9 8.9 7.3 10.6 7.6 13.2 6.1 13.6 4.8 9.6 8.1 7C8.5 6.6 9 6.4 9.6 6.4Z"/>',
  steer: '<rect x="5" y="2.2" width="14" height="19.6" rx="7"/><path d="M12 6v4M5 11.7h14"/>',
  free: '<circle cx="12" cy="12" r="9.1"/><path d="m16 8-2.2 5.8L8 16l2.2-5.8Z"/>',
  takeoff: '<path d="M8 3 4 21h16L16 3M12 4v2m0 4v2m0 4v3"/>',
  approach: '<path d="m3 6 3 4 5 1-2-8 2 .6 4.5 8.5L21 14q2 1 .5 2.5L4.8 12 2 7ZM3 21h18"/>',
  course:
    '<path d="M5 21V3m0 1q4-3 8 0t8 0v10q-4 3-8 0t-8 0"/><path fill="currentColor" stroke="none" d="M5 8q4-2 8 1v5q-4-3-8 0Zm8 1V4q4 3 8 0v5q-4 3-8 0Z"/>',
  prev: '<path d="m14.5 6-6 6 6 6"/>',
  next: '<path d="m9.5 6 6 6-6 6"/>',
  help: '<path d="M9 6h6c4-2 5 2 6 6s1 7-1 7c-1.4 0-2-1.2-4-3H8c-2 1.8-2.6 3-4 3-2 0-2-3-1-7s2-8 6-6ZM6 11h4m-2-2v4m7-1h.15M18 10h.15"/>',
  volume: '<path d="M3 9h4l5-4v14l-5-4H3Zm13 0q2.5 3 0 6m3-9q5 6 0 12"/>',
  mute: '<path d="M3 9h4l5-4v14l-5-4H3Zm13 1 5 5m0-5-5 5"/>',
  settings:
    '<path d="M4 7h9m4 0h3M4 17h3m4 0h9"/><circle cx="15" cy="7" r="2.4"/><circle cx="9" cy="17" r="2.4"/>',
  pause: '<path stroke-width="3.5" d="M8.5 5.5v13m7-13v13"/>',
  resume: '<path fill="currentColor" d="m7 4 13 8-13 8Z"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  camera: '<path d="M3 8h4l2-3h6l2 3h4v11H3Z"/><circle cx="12" cy="13" r="3.2"/>',
  map: '<path d="m3 5 6-2 6 2 6-2v16l-6 2-6-2-6 2Zm6-2v16m6-14v16"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 1v3m0 16v3M1 12h3m16 0h3M4 4l2 2m12 12 2 2M4 20l2-2M18 6l2-2"/>',
  sunset: '<path d="M2 16h20M5 20h14M6 16a6 6 0 0 1 12 0M12 4v2M4 8l2 2m12 0 2-2"/>',
  pin: '<path d="M19.5 10c0 5.2-7.5 12-7.5 12S4.5 15.2 4.5 10a7.5 7.5 0 1 1 15 0Z"/><circle cx="12" cy="10" r="2.4"/>',
  reset: '<path d="M4 11a8 8 0 1 1 1 5M4 5v6h6"/>',
  home: '<path d="m3 10 9-7 9 7v10H3Zm4 10v-6h10v6"/>',
  full: '<path d="M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5"/>',
  check: '<path d="m5 12 5 5 9-10"/>',
  keys: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M6 9h.1M10 9h.1M14 9h.1M18 9h.1M6 12h.1m4 0h.1m4 0h.1m4 0h.1M8 15h8"/>',
  touch: '<path d="M7 10V5a2 2 0 1 1 4 0v7-3q2-2 4 0v3-2q2-2 4 .4v3.7c0 8.4-10 10-14 3L2 12q1-3 5 1Z"/>',
}
export const icon = (name: string) =>
  `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${paths[name] || ''}</svg>`
export const crest = `<svg class="crest" viewBox="0 0 96 35" fill="currentColor" aria-hidden="true">
<path d="M31 20a17 17 0 1 1 34 0H31ZM33 23h30l-3 4H36Zm5 7h20l-4 4H42ZM1 9h26l-1 5H7Zm8 8h17l1 5h-12Zm8 8h11l3 5h-8ZM95 9H69l1 5h19Zm-8 8H70l-1 5h12Zm-8 8H68l-3 5h8Z"/></svg>`
