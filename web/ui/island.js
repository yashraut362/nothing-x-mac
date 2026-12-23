// The Dynamic Island on notched Macs. The native window stays still and
// transparent; this module springs the black shape inside it between the
// compact notch, the glance and the full controls.

import { createSpring } from './spring.js';
import { devicePortrait } from './device-art.js';

const DISMISS_DELAY_MS = 160;
const RESET_DELAY_MS = 420;

// Springs measured from open-source notch apps (boring.notch, DynamicNotchKit):
// a slightly bouncy open, a critically damped close that never dips into the
// camera housing, and a snappier spring for size changes while open.
export const SPRINGS = {
  open: { response: 0.42, damping: 0.8 },
  close: { response: 0.45, damping: 1 },
  resize: { response: 0.36, damping: 0.86 },
};

export function islandBattery({ connected, battery }) {
  if (!connected) return null;
  const parts = [battery.left, battery.right, battery.stereo].filter(Boolean);
  if (parts.length) {
    const level = Math.min(...parts.map((part) => part.level));
    const label = parts.length > 1 ? 'Lowest earbud battery'
      : battery.stereo ? 'Headphone battery' : battery.left ? 'Left earbud battery' : 'Right earbud battery';
    return { level, label };
  }
  return battery.case ? { level: battery.case.level, label: 'Case battery' } : null;
}

// The island's resting size for a presentation and the panel's measured body.
export function islandSize(presentation, body) {
  const { mode, headerHeight, compactWidth, panelWidth, panelMaxHeight } = presentation;
  if (mode === 'compact') return { width: compactWidth, height: headerHeight };
  const content = mode === 'preview' ? body.preview : body.full;
  return { width: panelWidth, height: headerHeight + Math.min(Math.max(content, 0), panelMaxHeight) };
}

export function springFor(previousMode, mode) {
  if (mode === 'compact') return SPRINGS.close;
  return previousMode === 'compact' ? SPRINGS.open : SPRINGS.resize;
}

export function createIsland({ api, views, initial }) {
  const shell = document.getElementById('island-shell');
  const island = document.getElementById('island');
  const shape = island.querySelector('.island-body');
  const flares = island.querySelectorAll('.island-flare');
  const panel = document.getElementById('panel');
  const trigger = document.getElementById('island-trigger');
  const art = document.getElementById('island-art');
  const artSlot = document.getElementById('island-art-slot');
  const glyph = trigger.querySelector('.island-glyph');
  const indicator = trigger.querySelector('.island-indicator');
  const ring = trigger.querySelector('.island-ring');
  const portrait = document.getElementById('device-portrait');
  const batteryRow = panel.querySelector('.battery');
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let presentation = null;
  let snapshot;
  let body = { full: 0, preview: 0 };
  let dismissTimer;
  let resetTimer;
  let spring = null;
  let frame = 0;
  let lastFrame = 0;
  let reported = '';
  let open = 0;
  // Where the shared pieces sit when compact (home) and in the device row
  // (away), relative to the island's top centre. Measured when layout
  // changes, never per frame.
  let geometry = null;

  function request(mode) {
    clearTimeout(dismissTimer);
    api.setIslandMode(mode);
  }

  function measure() {
    if (!presentation) { geometry = null; return; }
    const cx = window.innerWidth / 2;
    const top = presentation.headerHeight;
    const left = -panel.offsetWidth / 2;
    const rect = (el) => {
      const r = el.getBoundingClientRect();
      return { x: r.left - cx, y: r.top, w: r.width, h: r.height };
    };
    const inRow = (el) => Boolean(el && !el.hidden && el.offsetParent === panel && views.isOpen('view-main'));
    geometry = {
      art: artSlot.hidden ? null : rect(artSlot),
      ring: rect(ring),
      portrait: inRow(portrait) ? {
        x: left + portrait.offsetLeft, y: top + portrait.offsetTop, w: portrait.offsetWidth, h: portrait.offsetHeight,
      } : null,
      battery: inRow(batteryRow) ? {
        x: left + batteryRow.offsetLeft + batteryRow.offsetWidth / 2, y: top + batteryRow.offsetTop + 18,
      } : null,
    };
  }

  // One continuous component: the compact buds become the device picture,
  // the battery ring flows into the battery row and the controls resolve
  // around them, all on the island's own spring.
  function morph() {
    if (!presentation) return; // without an island the panel is always shown
    const p = Math.min(Math.max(open, 0), 1);
    const fade = (from, to) => Math.min(Math.max((p - from) / (to - from), 0), 1);
    const g = geometry;
    if (g?.art) {
      const scale = g.art.w / art.offsetWidth;
      if (g.portrait) {
        const s = scale + (g.portrait.w / art.offsetWidth - scale) * p;
        art.style.transform = `translate(${(g.portrait.x - g.art.x) * p}px, ${(g.portrait.y - g.art.y) * p}px) scale(${s})`;
        art.style.opacity = '1';
      } else {
        art.style.transform = `scale(${scale})`;
        art.style.opacity = String(1 - fade(0, .35));
      }
    }
    if (g?.ring && g.battery) {
      const dx = (g.battery.x - (g.ring.x + g.ring.w / 2)) * p;
      const dy = (g.battery.y - (g.ring.y + g.ring.h / 2)) * p;
      ring.style.transform = `translate(${dx}px, ${dy}px) scale(${1 + 1.25 * p})`;
    } else {
      ring.style.transform = '';
    }
    ring.style.opacity = String(1 - fade(.05, .5));
    indicator.style.opacity = glyph.style.opacity = String(1 - fade(0, .3));
    const content = fade(.18, .8);
    panel.style.opacity = String(content);
    panel.style.transform = content < 1 ? `translateY(${(content - 1) * 10}px)` : '';
    panel.style.filter = content < 1 ? `blur(${(1 - content) * 6}px)` : '';
    panel.style.visibility = p > 0 ? '' : 'hidden';
  }

  function paint({ width, height }) {
    const { compactWidth, panelWidth, headerHeight } = presentation;
    const w = Math.max(width, compactWidth);
    const h = Math.max(height, headerHeight);
    island.style.width = `${w}px`;
    island.style.height = `${h}px`;
    // 0 at the notch, 1 at full width; drives the corner radii, shadow and morph.
    open = Math.min(Math.max((w - compactWidth) / (panelWidth - compactWidth), 0), 1.1);
    const k = Math.min(open, 1);
    const flare = `${(6 + 8 * k).toFixed(2)}px`;
    const radius = `${(10 + 24 * k).toFixed(2)}px`;
    for (const el of flares) el.style.width = el.style.height = flare;
    shape.style.inset = `0 ${flare}`;
    shape.style.borderRadius = `0 0 ${radius} ${radius}`;
    shape.style.boxShadow = k > 0 ? `0 18px 40px -10px rgb(0 0 0 / ${(0.6 * k).toFixed(3)})` : '';
    morph();
  }

  function refresh() {
    measure();
    if (presentation) morph();
  }

  function tick(now) {
    const seconds = Math.min((now - lastFrame) / 1000, 0.1);
    lastFrame = now;
    const settled = spring.step(seconds);
    paint(spring.value);
    frame = settled ? 0 : requestAnimationFrame(tick);
  }

  function settle(previousMode) {
    if (!presentation) return;
    const target = islandSize(presentation, body);
    const key = `${target.width}x${target.height}`;
    if (key !== reported) {
      reported = key;
      api.setIslandHit(target.width, target.height);
    }
    if (!spring || reduceMotion.matches) {
      spring ??= createSpring(target);
      spring.jump(target);
      cancelAnimationFrame(frame);
      frame = 0;
      paint(target);
      return;
    }
    const current = spring.target;
    if (current.width === target.width && current.height === target.height) return;
    spring.retarget(target, springFor(previousMode ?? presentation.mode, presentation.mode));
    if (!frame) {
      lastFrame = performance.now();
      frame = requestAnimationFrame(tick);
    }
  }

  function render(state) {
    snapshot = state;
    const charge = islandBattery(state);
    trigger.dataset.connected = String(state.connected);
    trigger.dataset.noise = state.connected ? state.noiseMode ?? '' : '';
    trigger.classList.toggle('low-battery', Boolean(charge && charge.level <= 20));
    trigger.style.setProperty('--level', charge ? charge.level : 0);

    const picture = state.connected ? devicePortrait(state.name, state.capabilities?.model) : null;
    trigger.classList.toggle('has-art', Boolean(picture));
    if (picture && art.getAttribute('src') !== picture) art.src = picture;
    artSlot.hidden = !picture;
    requestAnimationFrame(refresh);

    const action = presentation?.mode === 'expanded' ? 'Collapse Nothing X' : 'Open Nothing X';
    const device = state.connected ? state.name : '';
    const detail = charge ? `${charge.label} ${charge.level}%` : '';
    trigger.setAttribute('aria-label', [action, device, detail].filter(Boolean).join(', '));
  }

  function update(next) {
    const previous = presentation;
    presentation = next;
    clearTimeout(dismissTimer);
    clearTimeout(resetTimer);
    shell.classList.toggle('physical-notch', Boolean(next));
    trigger.hidden = !next;
    panel.inert = next?.mode === 'compact';
    if (next) {
      shell.dataset.mode = next.mode;
      shell.style.setProperty('--island-header', `${next.headerHeight}px`);
      shell.style.setProperty('--island-compact', `${next.compactWidth}px`);
      shell.style.setProperty('--island-notch', `${next.notchWidth}px`);
      shell.style.setProperty('--island-panel', `${next.panelWidth}px`);
      shell.style.setProperty('--island-panel-max-height', `${next.panelMaxHeight}px`);
      trigger.setAttribute('aria-expanded', String(next.mode !== 'compact'));
      if (next.mode === 'compact' && previous && previous.mode !== 'compact') {
        resetTimer = setTimeout(views.reset, RESET_DELAY_MS);
      }
      if (next.mode !== 'compact' && previous?.mode === 'compact') views.reset();
      if (next.mode === 'expanded' && previous?.mode !== 'expanded') {
        // A click on an existing control pins the preview without stealing
        // focus from that control.
        // The ring is for keyboard focus; here it would sit over the toolbar.
        if (!panel.contains(document.activeElement)) trigger.focus({ preventScroll: true, focusVisible: false });
      }
      measure();
      settle(previous?.mode);
      morph();
    } else {
      delete shell.dataset.mode;
      cancelAnimationFrame(frame);
      frame = 0;
      for (const el of [island, shape, panel, ...flares]) el.removeAttribute('style');
      spring = null;
      // The app shell forgets the island's size with the island.
      reported = '';
    }
    if (snapshot) render(snapshot);
  }

  // The glance opens on a click, never on hover, so reaching for the menu bar
  // or the top of a window doesn't pop it open. Leaving it closes it again.
  // The app shell reports when the pointer crosses the island's edge: the
  // window ignores the mouse outside it, so the page can't see that itself.
  api.onIslandHover((inside) => {
    clearTimeout(dismissTimer);
    if (!inside && presentation?.mode === 'preview') {
      dismissTimer = setTimeout(() => request('compact'), DISMISS_DELAY_MS);
    }
  });
  const NEXT_MODE = { compact: 'preview', preview: 'expanded', expanded: 'compact' };
  trigger.addEventListener('click', () => {
    if (presentation) request(NEXT_MODE[presentation.mode]);
  });
  panel.addEventListener('pointerdown', (event) => {
    if (event.button === 0 && presentation?.mode === 'preview') request('expanded');
  }, { capture: true });

  update(initial);
  api.onIsland(update);
  return {
    render,
    // The panel's natural height, and how much of it the glance shows.
    setBody(full, preview) {
      if (body.full === full && body.preview === preview) { refresh(); return; }
      body = { full, preview };
      measure();
      settle();
      morph();
    },
  };
}
