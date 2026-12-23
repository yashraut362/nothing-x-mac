// Popover view: renders device state from the earbud core (see platform/nx.js).

import { nx } from '../platform/nx.js';
import { setupUpdates } from './updates.js';
import { createDevicePicker } from './devices.js';
import { createIsland } from './island.js';
import { devicePortrait } from './device-art.js';
import { createPlacement } from './placement.js';
import { iconsFor } from './nothing-icons.js';

const LOW_BATTERY = 20;
// Created once the symbols arrive from the app shell.
let strengthControl = null;
let bassControl = null;
let quickSettings = null;
let spatialAudio = null;
let dualConnection = null;
let controls = null;
let equalizer = null;
let devicePicker = null;
let island = null;
let lastState = null;
let switchingTo = null;
let symbols = {};

// One switch at a time across mode buttons and intensity segments.
const switchLock = window.createSwitchLock({
  onToggle: (locked) => document.getElementById('noise-section').classList.toggle('busy', locked),
});

const $ = (sel) => document.querySelector(sel);

function applySymbols(symbols) {
  for (const el of document.querySelectorAll('[data-sym]')) {
    const url = symbols[el.dataset.sym];
    if (url) el.style.setProperty('--sym', `url("${url}")`);
  }
}

function renderHeader(state) {
  const connected = state.connected && !switchingTo;
  const mac = document.documentElement.dataset.platform === 'macos';
  const panel = $('#panel');
  const portrait = $('#device-portrait');
  const art = mac && connected ? devicePortrait(state.name, state.capabilities.model) : null;
  panel.classList.toggle('has-portrait', Boolean(art));
  portrait.hidden = !art;
  if (art && $('#island-shell').dataset.mode !== 'compact' && portrait.src !== art) {
    portrait.src = art;
  } else if (!art && portrait.hasAttribute('src')) {
    portrait.removeAttribute('src');
  }
  panel.classList.toggle('disconnected', !connected);
  panel.classList.toggle('switching', Boolean(switchingTo));
  $('#device-name').textContent = switchingTo ?? (state.connected ? state.name : mac ? 'Connect your earbuds' : 'No device');
  $('#device-status').textContent = switchingTo ? 'Connecting…' : state.connected ? 'Connected' : 'Not connected';
  $('#empty-message').textContent = switchingTo
    ? 'Opening the audio controls…'
    : mac ? 'Pair or reconnect your Nothing or CMF earbuds to get started.'
      : 'Connect your Nothing or CMF audio device in Bluetooth Settings.';
  $('#open-bluetooth').hidden = !mac || connected || Boolean(switchingTo);
  const bass = mac && state.capabilities.model === 'CMF Buds Pro 2' ? 'Ultra Bass' : 'Bass Enhance';
  $('#bass-title').textContent = bass;
  $('#bass-toggle').setAttribute('aria-label', bass);
}

function renderBattery(battery, caps) {
  const stereo = $('.bud[data-part="stereo"]');
  const neckband = caps.form === 'neckband';
  stereo.querySelector('.sym').hidden = neckband;
  stereo.querySelector('.neckband-icon').toggleAttribute('hidden', !neckband);
  stereo.querySelector('.bud-label').textContent = neckband ? 'Neckband' : 'Headphones';
  const caseIcon = caps.gestures?.caseSlots.length ? symbols.caseDial : symbols.case;
  if (caseIcon) $('.bud[data-part="case"] .bud-icon').style.setProperty('--sym', `url("${caseIcon}")`);
  const single = Boolean(battery.stereo) || (caps.ring === 'headphone' && !battery.left && !battery.right && !battery.case);
  for (const part of ['stereo', 'left', 'right', 'case']) {
    const el = $(`.bud[data-part="${part}"]`);
    const info = battery[part];
    // No case data (e.g. case closed or out of range): drop the column so the
    // buds sit centred. Missing buds stay visible but dimmed.
    el.hidden = part === 'stereo' ? !single : single || (part === 'case' && !info);
    el.classList.toggle('unavailable', !info);
    el.classList.toggle('charging', Boolean(info?.charging));
    el.querySelector('.pct').setAttribute('aria-label', info ? `${info.level}%${info.charging ? ', charging' : ''}` : 'Unavailable');
    el.classList.toggle('low', Boolean(info && !info.charging && info.level <= LOW_BATTERY));
    el.querySelector('.pct').textContent = info ? `${info.level}%` : '—';
    el.querySelector('.fill').style.width = info ? `${info.level}%` : '0';
    el.style.setProperty('--level', info ? info.level : 0);
  }
}

function renderNoiseMode(mode) {
  for (const btn of document.querySelectorAll('.option')) {
    btn.setAttribute('aria-checked', String(btn.dataset.mode === mode));
  }
}

function renderCapabilities(capabilities) {
  $('.option[data-mode="transparency"]').hidden = !capabilities.transparency;
}

function restoreNoiseControls() {
  if (!lastState) return;
  switchLock.sync(lastState.noisePending);
  renderNoiseMode(lastState.noiseMode);
  strengthControl.render(lastState);
}

function render(state) {
  lastState = state;
  island?.render(state);
  devicePicker?.render(state.address ?? null);
  renderHeader(state);
  renderBattery(state.battery, state.capabilities);
  const locked = state.capabilities.pro && state.flatEq !== false;
  $('.option[data-mode="transparency"]').disabled = Boolean(locked);
  const flatStatus = $('#flat-eq-status');
  flatStatus.hidden = !locked;
  flatStatus.textContent = state.flatEq ? 'Flat EQ is on. Use the left earcup switch to restore Transparency, EQ and Spatial Audio.' : 'Reading the Flat EQ switch…';
  renderCapabilities(state.capabilities);
  switchLock.sync(state.noisePending);
  renderNoiseMode(state.noiseMode);
  strengthControl.render(state);
  bassControl.render(state);
  quickSettings.render(state);
  spatialAudio.render(state);
  dualConnection.render(state);
  controls.render(state);
  equalizer.render(state);
}

// Per-platform touches the stylesheet can't do on its own. The Windows look
// (styles.windows.css) keys off data-platform.
// The app's own version, next to the firmware version in Quick Settings.
function renderAppVersion(appVersion) {
  $('#qs-app-version').textContent = `App version ${appVersion}`;
}

function applyPlatform(platform, appName) {
  document.documentElement.dataset.platform = platform;
  document.title = appName;
  for (const attr of ['title', 'aria-label']) $('#quit').setAttribute(attr, `Quit ${appName}`);

  // Windows flyouts keep their buttons in a bar along the bottom.
  if (platform === 'windows') $('#view-main footer').append($('.header-actions'));
  // macOS keeps the main view to the device and its listening controls: the
  // earbud controls join the toolbar and the credit moves to Quick Settings.
  if (platform === 'macos') {
    $('.header-actions').prepend($('#gesture-shortcut'));
    $('#view-settings').append($('#made-by-link'));
  }
}

async function main() {
  const { accent, symbols: systemSymbols, device, platform, appName, appVersion, island: initialIsland } = await nx.init();
  applyPlatform(platform, appName);
  renderAppVersion(appVersion);
  if (platform !== 'macos') document.documentElement.style.setProperty('--accent', accent);
  nx.onPanelShown(({ accent }) => {
    if (platform !== 'macos') document.documentElement.style.setProperty('--accent', accent);
  });
  symbols = iconsFor(platform, systemSymbols);
  applySymbols(symbols);
  if (platform === 'macos') {
    document.documentElement.style.setProperty('--chevron', `url("${symbols.chevron}")`);
    document.documentElement.style.setProperty('--menu-chevron', `url("${symbols.menuChevron}")`);
  }

  strengthControl = window.createStrengthControl({
    symbols,
    lock: switchLock,
    onChange: (strength) => {
      if (!nx.setAncStrength(strength)) restoreNoiseControls();
    },
  });
  bassControl = window.createBassControl({
    symbols,
    onChange: (change) => nx.setBass(change),
  });
  const views = window.createViews({ mainId: 'view-main', onDismiss: platform === 'macos' ? nx.dismiss : null });
  quickSettings = window.createQuickSettings({ api: nx, views });
  spatialAudio = window.createSpatialAudioTile({ api: nx, views });
  dualConnection = window.createDualConnectionTile({ api: nx, symbols });
  controls = window.createControls({ api: nx, views, symbols });
  equalizer = window.createEqualizer({ api: nx, views, symbols });

  if (platform === 'macos') {
    island = createIsland({ api: nx, views, initial: initialIsland ?? null });
    nx.onIsland(() => {
      if (lastState) renderHeader(lastState);
    });
    createPlacement({ api: nx, views }).start(initialIsland ?? null);
    $('#open-bluetooth').addEventListener('click', () => nx.openBluetoothSettings());
    devicePicker = createDevicePicker({
      api: nx, views, symbol: symbols.headphones,
      onChange: (name) => {
        switchingTo = name;
        if (lastState) renderHeader(lastState);
      },
    });
  }
  render(device);
  nx.onDeviceState(render);

  $('#noise-options').addEventListener('click', (e) => {
    const btn = e.target.closest('.option');
    if (!btn || switchLock.locked || btn.getAttribute('aria-checked') === 'true') return;
    switchLock.lock(); // no more changes until the buds confirm this one
    renderNoiseMode(btn.dataset.mode);
    if (!nx.setNoiseMode(btn.dataset.mode)) restoreNoiseControls();
  });

  $('#quit').addEventListener('click', () => nx.quit());
  setupUpdates(nx);

  // The glance shows the device row: picture, name and battery. The
  // full panel keeps growing for settings and other pages.
  const panel = $('#panel');
  const glance = ['#device-portrait', '.device-badge', '.header-text', '.battery'];
  let lastHeight;
  let lastPreview;
  const sizePanel = new ResizeObserver(() => {
    const bounds = panel.getBoundingClientRect();
    const height = Math.ceil(bounds.height);
    let preview = height;
    if (!panel.classList.contains('disconnected') && views.isOpen('view-main')) {
      const bottom = Math.max(...glance.map((sel) => {
        const el = $(`#view-main ${sel}`);
        return el?.getClientRects().length ? el.getBoundingClientRect().bottom : 0;
      }));
      if (bottom > bounds.top) preview = Math.min(height, Math.ceil(bottom - bounds.top + 20));
    }
    if (height === lastHeight && preview === lastPreview) return;
    lastHeight = height;
    lastPreview = preview;
    island?.setBody(height, preview);
    nx.setHeight(height, preview);
  });
  sizePanel.observe(panel);
  for (const view of document.querySelectorAll('#panel > .view')) sizePanel.observe(view);
}

main();
