import { devicePortrait } from './device-art.js';

export function createDevicePicker({ api, views, symbol, onChange }) {
  const trigger = document.getElementById('my-devices');
  const list = document.getElementById('devices-list');
  const feedback = document.getElementById('devices-feedback');
  let choices = [];
  let selected = null;
  let requested = null;
  let active = null;
  let error = '';

  function paint() {
    const focused = document.activeElement?.dataset.address;
    const target = requested ?? selected;
    const pending = target === active ? null : choices.find((device) => device.address === target);

    list.replaceChildren(...choices.map(({ name, address }) => {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'device-option';
      button.dataset.address = address;
      if (address === active) button.setAttribute('aria-current', 'true');

      const portrait = devicePortrait(name);
      const icon = document.createElement(portrait ? 'img' : 'i');
      icon.setAttribute('aria-hidden', 'true');
      if (portrait) {
        icon.className = 'device-option-art';
        icon.alt = '';
        icon.loading = 'lazy';
        icon.decoding = 'async';
        icon.src = portrait;
      } else {
        icon.className = 'sym';
        if (symbol) icon.style.setProperty('--sym', `url("${symbol}")`);
      }
      const label = document.createElement('span');
      label.className = 'device-option-name';
      label.textContent = name;
      const status = document.createElement('span');
      status.className = 'device-option-status';
      status.textContent = pending?.address === address ? 'Connecting…' : address === active ? 'Active' : 'Available';
      button.append(icon, label, status);
      item.append(button);
      if (focused === address) button.dataset.restoreFocus = '';
      return item;
    }));
    const restore = list.querySelector('[data-restore-focus]');
    if (restore) {
      delete restore.dataset.restoreFocus;
      restore.focus({ preventScroll: true });
    }

    feedback.textContent = error || (!choices.length ? 'Connect Nothing or CMF audio in Bluetooth Settings.' : '');
    feedback.hidden = !feedback.textContent;
    onChange(pending?.name ?? null);
  }

  trigger.hidden = false;
  trigger.addEventListener('click', () => views.open('view-devices', trigger));
  document.getElementById('devices-back').addEventListener('click', () => views.back());
  list.addEventListener('click', async (event) => {
    const address = event.target.closest('button')?.dataset.address;
    if (!address || address === active || requested) return;
    error = '';
    requested = address;
    paint();
    try {
      if (!await api.selectDevice(address)) error = 'This device is unavailable. Reconnect it in Bluetooth Settings.';
    } catch {
      error = 'Couldn’t switch devices. Try again.';
    } finally {
      requested = null;
      paint();
    }
  });

  api.watchDevices((snapshot) => {
    choices = snapshot.devices;
    selected = snapshot.selected;
    paint();
  }).catch(() => {
    error = 'Couldn’t load devices.';
    paint();
  });

  return {
    render(address) {
      if (address !== active) {
        active = address;
        paint();
      }
    },
  };
}
