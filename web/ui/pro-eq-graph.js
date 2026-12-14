import { DRIVER, validBands } from '../core/pro-eq.js';

const left = 30, top = 9, width = 336, height = 96;
const xAt = hz => left + width * Math.log10(hz / 20) / 3;
const yAt = gain => top + height * (12 - gain) / 24;
const angular = hz => 2 * Math.PI * hz / 48000;

// Response of cascaded peaking filters at a nominal 48 kHz. Each driver is plotted separately.
export function responseAt(bands, hz) {
  const w = angular(hz);
  return bands.reduce((db, b) => {
    const centre = angular(b.frequency);
    const delta = (Math.cos(w) - Math.cos(centre)) ** 2;
    const widthTerm = (Math.sin(centre) * Math.sin(w) / (2 * b.q)) ** 2;
    const gain = 10 ** (b.gain / 20);
    return db + 10 * Math.log10((delta + widthTerm * gain) / (delta + widthTerm / gain));
  }, 0);
}

export function createEqGraph(svg, { begin, move, end }) {
  const marks = svg.querySelector('.eq-points');
  let drag;
  svg.addEventListener('pointerdown', event => {
    const { driver, index } = event.target.dataset;
    if (!driver || drag || !begin(driver, Number(index))) return;
    event.preventDefault();
    document.activeElement?.blur();
    drag = { driver, index: Number(index), pointer: event.pointerId };
    svg.setPointerCapture(event.pointerId);
  });
  svg.addEventListener('pointermove', event => {
    if (drag?.pointer !== event.pointerId) return;
    const matrix = svg.getScreenCTM();
    if (!matrix) return;
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    const range = DRIVER[drag.driver];
    const hz = Math.round(20 * 10 ** (3 * (point.x - left) / width));
    const gain = Math.round((12 - 24 * (point.y - top) / height) * 2) / 2;
    move(drag.driver, drag.index, Math.max(range.min, Math.min(range.max, hz)), Math.max(-6, Math.min(6, gain)));
  });
  svg.addEventListener('lostpointercapture', () => { if (drag) { drag = null; end(); } });

  return profile => {
    marks.replaceChildren();
    for (const driver of Object.keys(DRIVER)) {
      const bands = profile[driver];
      const path = svg.querySelector('.eq-response.' + driver);
      let d = '';
      if (validBands(driver, bands) && bands.every(b => b.type === 1)) {
        for (let i = 0; i <= 200; i++) {
          const hz = 20 * 10 ** (3 * i / 200);
          d += (i ? 'L' : 'M') + xAt(hz).toFixed(2) + ' ' + yAt(responseAt(bands, hz)).toFixed(2);
        }
      }
      path.setAttribute('d', d);
      path.classList.toggle('bypassed', driver === 'precision' && !profile.precisionEnabled);
      profile[driver].forEach((b, index) => {
        if (!validBands(driver, [b])) return;
        const dot = document.createElementNS(svg.namespaceURI, 'circle');
        dot.setAttribute('cx', xAt(b.frequency));
        dot.setAttribute('cy', yAt(b.gain));
        dot.setAttribute('r', '5');
        dot.setAttribute('class', 'eq-dot ' + driver);
        dot.dataset.driver = driver;
        dot.dataset.index = index;
        marks.append(dot);
      });
    }
  };
}
