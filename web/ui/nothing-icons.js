// Icons for the macOS UI, redrawn as vectors after the ones in Nothing's phone
// app: round-capped strokes, with dots standing in for the quiet parts.
// Keys match the shell's system symbols (src-tauri/src/platform/macos.rs), so
// anything not drawn here keeps its SF Symbol.

const CENTER = 12;

const dot = (x, y, r = 1.15) => `<circle cx="${+x.toFixed(2)}" cy="${+y.toFixed(2)}" r="${r}" fill="#000" stroke="none"/>`;
const line = (d, width = 2) => `<path d="${d}" stroke-width="${width}"/>`;
const ring = (x, y, r, width = 2) => `<circle cx="${x}" cy="${y}" r="${r}" stroke-width="${width}"/>`;

function icon(body, width = 24, height = 24) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" fill="none" stroke="#000" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

// A point on the noise dial. Steps run clockwise from 0 (lower left) to 8
// (lower right), 30 degrees apart.
function dial(step, radius = 10) {
  const angle = ((150 + step * 30) * Math.PI) / 180;
  return [CENTER + radius * Math.cos(angle), 13 + radius * Math.sin(angle)];
}

// The noise dial with a solid arc up to `solid` and dots for the rest.
function noiseDial(solid) {
  const [x1, y1] = dial(0);
  const [x2, y2] = dial(solid);
  const arc = solid > 0
    ? line(`M${x1.toFixed(2)} ${y1.toFixed(2)}A10 10 0 ${solid > 6 ? 1 : 0} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`)
    : '';
  let dots = '';
  for (let step = solid > 0 ? solid + 1 : 0; step <= 8; step += 1) dots += dot(...dial(step), 1.2);
  return icon(arc + dots + dot(CENTER, 13, 2.1));
}

function gear() {
  let teeth = '';
  for (let i = 0; i < 12; i += 1) {
    const a = (i * Math.PI) / 6;
    const at = (r) => `${(CENTER + r * Math.cos(a)).toFixed(2)} ${(CENTER + r * Math.sin(a)).toFixed(2)}`;
    teeth += `M${at(8)}L${at(10.8)}`;
    if (i % 4 === 0) teeth += `M${at(2.2)}L${at(7.6)}`;
  }
  return icon(ring(CENTER, CENTER, 7.7, 1.8) + ring(CENTER, CENTER, 2, 1.6) + line(teeth, 1.8));
}

// Gestures, as taps (dots) and holds (a dot with a tail).
const TAP = {
  single: icon(dot(12, 12, 3)),
  double: icon(dot(7.5, 7.5, 3) + dot(16.5, 16.5, 3)),
  triple: icon(dot(5, 5, 3) + dot(12, 12, 3) + dot(19, 19, 3)),
  hold: icon(dot(4.5, 12, 3.2) + line('M4.5 12H21.5', 3)),
  doubleHold: icon(dot(3.4, 12, 3) + dot(12, 12, 3) + line('M12 12H22', 3)),
  rotate: icon(line('M20.5 12A8.5 8.5 0 1 1 16.5 4.8M16.9 1.2V5.2H12.9') + dot(12, 12, 2.2)),
};

const CHEVRON = icon(
  [[1.2, 1.2], [3.3, 3.3], [5.4, 5.4], [7.5, 7.5], [5.4, 9.6], [3.3, 11.7], [1.2, 13.8]].map(([x, y]) => dot(x, y, 1)).join(''),
  9, 15,
);

// Pop-up menus draw their arrow as a background, which can't pick up the text
// colour the way a mask does, so this one carries its own grey.
const MENU_CHEVRON = icon(
  [[1.2, 1.2], [3.3, 3.3], [5.4, 5.4], [7.5, 7.5], [9.6, 5.4], [11.7, 3.3], [13.8, 1.2]].map(([x, y]) => dot(x, y, 1)).join(''),
  15, 9,
).replaceAll('%23000', '%238e8e93');

const NOTHING_ICONS = {
  anc: noiseDial(8),
  transparency: noiseDial(0),
  off: icon(line('M3.7 3.7L20.3 20.3M10 3.1A9.2 9.2 0 0 1 21 13.9M2.9 10.2A9.2 9.2 0 0 0 5.6 18.6')),
  ancLow: noiseDial(2),
  ancMid: noiseDial(4),
  ancHigh: noiseDial(8),
  equalizer: icon(
    dot(1.7, 13) + dot(1.7, 17.2)
    + line('M5.8 8.7V15.3M9.9 10.9V19.4M14.1 4.6V13.1M18.2 8.7V15.3')
    + dot(22.3, 6.8) + dot(22.3, 11)
  ),
  gestures: icon(
    line('M1.6 6.9C1.6 3.6 3.6 1.6 6.6 1.6', 1.8) + dot(9.5, 1.7, 1.3) + dot(1.6, 9.9, 1.3)
    + line('M9 22.4L3 13.8C2.2 12.5 3.6 11.3 4.8 12.3L7.4 14.5C8 15 8.5 14.7 8.5 14V6.7A1.6 1.6 0 0 1 11.7 6.7V13.6'
      + 'M11.7 10.4C13.3 9.7 14.8 10.5 14.8 12.1V15.4M14.8 11.8C16.4 11.2 17.9 12 17.9 13.6V16.8M17.9 13.4C19.6 12.9 21.3 14 21.3 15.9V22.6', 1.8)
  ),
  settings: gear(),
  back: icon(line('M21.5 12H3M12 3L3 12L12 21', 2.4)),
  popUpChevrons: CHEVRON,
  chevron: CHEVRON,
  menuChevron: MENU_CHEVRON,
  qsInEar: icon(
    line('M17.7 7.7A6 6 0 0 0 5.7 8.2C5.7 13 9.8 13.7 11 17.7C11.7 20.1 12.8 21.3 14.6 21.3C16.7 21.3 17.8 20 17.8 18V16.2')
    + ring(11.8, 8.3, 2.5, 1.9)
    + dot(3, 1.9, 1) + dot(1.6, 5, 1) + dot(1.1, 8.3, 1) + dot(1.6, 11.6, 1) + dot(3, 14.7, 1)
    + dot(21.9, 5, 1) + dot(22.7, 8.3, 1) + dot(21.9, 11.6, 1)
  ),
  qsSpatial: icon(
    '<path d="M12 4.6L14 7A6.2 6.2 0 1 1 10 7Z" fill="#000" stroke="none"/>'
    + line('M7.6 2.5L9.2 2M14.8 2L16.4 2.5M1.5 15.8L2.2 17.5M4.3 20.4L5.7 21.4M22.5 15.8L21.8 17.5M19.7 20.4L18.3 21.4')
  ),
  qsDual: icon(
    line('M12 3L22 9L12 15L2 9ZM12 9L22 15L12 21L2 15Z', 1.9) + dot(12, 6.3, 1) + dot(12, 17.7, 1)
  ),
  qsFind: icon(
    line('M12 22L5.4 13.9C4.6 12.7 4.2 11.3 4.2 9.8A7.8 7.8 0 0 1 19.8 9.8C19.8 11.3 19.4 12.7 18.6 13.9Z')
    + ring(12, 9.6, 2.7)
  ),
  // The Buds Pro 2 case: a square lid with the dial in its corner.
  caseDial: icon(
    '<rect x="2" y="2" width="20" height="20" rx="5" stroke-width="1.9"/>'
    + ring(8, 8, 3.2, 1.8) + dot(14.2, 17.4, .9) + dot(17.6, 17.4, 1.4)
  ),
  bassWave: icon(line('M2 2V12', 2.4), 4, 14),
  gesture_doubleTap: TAP.double,
  gesture_tripleTap: TAP.triple,
  gesture_tapHold: TAP.hold,
  gesture_doubleTapHold: TAP.doubleHold,
  gesture_press: TAP.single,
  gesture_doublePress: TAP.double,
  gesture_triplePress: TAP.triple,
  gesture_pressHold: TAP.hold,
  gesture_rotate: TAP.rotate,
  gesture_answer: TAP.double,
  gesture_hangUp: TAP.triple,
};

// The shell's symbols with this platform's own icons on top.
export function iconsFor(platform, symbols) {
  return platform === 'macos' ? { ...symbols, ...NOTHING_ICONS } : { ...symbols, caseDial: symbols.case };
}
