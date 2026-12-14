import { DRIVER, deviceProfile, validProfile, sameBands } from '../core/pro-eq.js';
import { ProPresets, parseProQr } from '../core/pro-presets.js';
import { createEqGraph } from './pro-eq-graph.js';

const drivers = Object.keys(DRIVER);
const driverLabel = { main: 'Main', precision: 'Precision' };
const numberText = value => Number.isFinite(value) ? String(Number(value.toPrecision(7))) : '';

function matches(draft, actual) {
  return draft && actual && draft.precisionEnabled === actual.precisionEnabled
    && (draft.preamp === null || draft.preamp === actual.preamp)
    && drivers.every(k => sameBands(draft[k], actual[k]));
}

export function createProEqEditor(api, { platform }) {
  const $ = id => document.getElementById(id);
  const panel = $('driver-editor');
  const library = new ProPresets(window.localStorage);
  const picker = $('eq-saved');
  const name = $('eq-name');
  const location = platform === 'macos' ? 'this Mac' : 'this PC';
  $('eq-import').hidden = platform !== 'macos';
  let state, base, draft, actual;
  let applying = false, importing = false, session = 0;
  let notice = '', libraryError = '', entries = [];
  const undo = [], redo = [];
  const busy = () => Boolean(state?.proEq.pending || applying || importing);
  const dirty = () => draft && (!validProfile(draft) || !matches(draft, base));
  const aligned = () => actual && matches(base, actual);
  const selected = () => entries.find(p => p.id === picker.value);

  function remember() {
    undo.push(structuredClone(draft));
    if (undo.length > 50) undo.shift();
    redo.length = 0;
    notice = '';
  }

  function adopt(value) {
    base = structuredClone(value);
    draft = structuredClone(value);
    undo.length = redo.length = 0;
  }

  function action(fn) {
    try { fn(); } catch (error) { notice = error.message; }
    paint();
  }

  function list(selectedId) {
    try {
      entries = library.list();
      const placeholder = new Option(entries.length ? 'Choose a preset' : 'No saved presets', '');
      placeholder.disabled = true;
      placeholder.selected = true;
      picker.replaceChildren(placeholder, ...entries.map(p => new Option(p.name, p.id)));
      if (selectedId) picker.value = selectedId;
      picker.disabled = !entries.length;
      name.value = '';
      libraryError = '';
    } catch {
      libraryError = 'Could not read saved presets on ' + location + '.';
    }
    $('pro-library').querySelector('summary').textContent = 'Saved on ' + location + ' (' + entries.length + ')';
  }

  function buildRows(driver) {
    const group = $(driver + '-bands');
    group.replaceChildren();
    draft[driver].forEach((band, i) => {
      const row = group.insertRow();
      const label = driverLabel[driver] + ' ' + (i + 1);
      const th = document.createElement('th');
      th.scope = 'row';
      th.textContent = label;
      row.append(th);
      for (const [key, title, min, max, step] of [
        ['frequency', 'frequency in Hz', DRIVER[driver].min, DRIVER[driver].max, 1],
        ['gain', 'gain in dB', -6, 6, 0.5], ['q', 'Q factor', 0.1, 10, 0.1],
      ]) {
        const input = document.createElement('input');
        input.type = 'number';
        input.step = 'any'; // Retain the precision of imported and device values.
        input.required = true;
        input.min = min;
        input.max = max;
        input.dataset.field = key;
        input.setAttribute('aria-label', label + ' ' + title);
        input.value = numberText(band[key]);
        const hint = document.createElement('span');
        hint.className = 'eq-field-error';
        hint.id = driver + '-' + i + '-' + key + '-range';
        hint.textContent = min + ' to ' + max;
        input.setAttribute('aria-describedby', hint.id);
        let checkpoint = false;
        input.addEventListener('blur', () => { checkpoint = false; });
        input.addEventListener('input', () => {
          if (busy()) return;
          if (!checkpoint) { remember(); checkpoint = true; }
          draft[driver][i][key] = input.valueAsNumber;
          if (key === 'gain') draft.preamp = null;
          paint();
        });
        input.addEventListener('keydown', event => {
          if (busy() || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
          event.preventDefault();
          const delta = step * (event.shiftKey ? 10 : 1) * (event.key === 'ArrowUp' ? 1 : -1);
          input.value = numberText(Math.min(max, Math.max(min, Number(input.value) + delta)));
          input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        row.insertCell().append(input, hint);
      }
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = '−';
      remove.setAttribute('aria-label', 'Remove ' + label);
      remove.title = 'Remove ' + label;
      remove.disabled = draft[driver].length === 1;
      remove.addEventListener('click', () => {
        remember();
        draft[driver].splice(i, 1);
        draft.preamp = null;
        paint(true);
        group.rows[Math.min(i, group.rows.length - 1)].querySelector('input').focus();
      });
      row.insertCell().append(remove);
    });
  }

  let dragging = false;
  const graph = createEqGraph($('pro-graph'), {
    begin: () => Boolean(draft && actual && !busy() && validProfile(draft)),
    move(driver, index, hz, gain) {
      if (!draft || busy() || !actual) return;
      const band = draft[driver][index];
      if (!band || (band.frequency === hz && band.gain === gain)) return;
      if (!dragging) { remember(); dragging = true; }
      if (band.gain !== gain) draft.preamp = null;
      Object.assign(band, { frequency: hz, gain });
      paint();
    },
    end: () => { dragging = false; },
  });

  function paintBands(rebuild) {
    for (const driver of drivers) {
      const group = $(driver + '-bands');
      if (rebuild || group.rows.length !== draft[driver].length) buildRows(driver);
      Array.from(group.rows).forEach((row, i) => {
        for (const input of row.querySelectorAll('input')) {
          if (document.activeElement !== input) input.value = numberText(draft[driver][i][input.dataset.field]);
          input.setAttribute('aria-invalid', String(!input.validity.valid));
          input.nextElementSibling.hidden = input.validity.valid;
        }
      });
      $('add-' + driver).disabled = draft[driver].length >= DRIVER[driver].limit;
    }
    $('precision-toggle').checked = draft.precisionEnabled;
    graph(draft);
  }

  function paint(rebuild = false) {
    if (!state) return;
    const eq = state.proEq;
    const waiting = busy();
    const ready = Boolean(actual && state.quick.firmware && eq.enabled && !eq.message);
    const changed = dirty();
    const valid = validProfile(draft);
    $('advanced-toggle').checked = eq.enabled === true;
    $('advanced-toggle').indeterminate = eq.enabled === null;
    $('advanced-toggle').disabled = waiting || state.eq.pending || eq.enabled === null || (eq.enabled && changed);
    $('pro-eq-reload').disabled = waiting;
    panel.hidden = !draft || eq.enabled === false || (eq.enabled === null && panel.hidden);
    panel.inert = waiting;
    $('eq-commit').hidden = $('eq-active').hidden = panel.hidden;
    $('view-eq').classList.toggle('editing-drivers', !panel.hidden);
    if (!panel.hidden) {
      const active = actual && entries.find(entry => matches(entry.profile, actual));
      const title = ready && !applying ? active?.name ?? 'Custom EQ' : 'Awaiting confirmation';
      $('eq-active-name').textContent = title;
      $('eq-active-name').title = title;
      $('eq-state').textContent = applying ? 'Applying…' : changed ? 'Draft' : ready ? 'In sync' : 'Waiting…';
      $('eq-state').classList.toggle('draft', Boolean(changed));
      paintBands(rebuild);
      $('eq-undo').disabled = !undo.length;
      $('eq-redo').disabled = !redo.length;
      $('eq-apply').disabled = !changed || !valid || !ready || !aligned() || waiting;
      $('eq-revert').disabled = waiting || !ready || (!changed && aligned());
      for (const id of ['preset-load', 'preset-duplicate', 'preset-rename']) $(id).disabled = !selected();
      $('save-draft').disabled = !valid || Boolean(libraryError);
      $('save-current').disabled = !ready || Boolean(libraryError);
    }

    let message;
    if (eq.pending || applying) message = 'Waiting for headphone confirmation…';
    else if (importing) message = 'Reading QR image…';
    else if (eq.message) message = eq.message;
    else if (eq.enabled === null) message = 'Reading EQ mode…';
    else if (!eq.enabled) message = changed ? 'Your draft is paused. Turn on Advanced EQ to resume.' : 'Standard presets apply immediately.';
    else if (!ready) message = 'Reading driver settings and firmware…';
    else if (!valid) message = 'Check the highlighted values before saving or applying.';
    else if (changed && !aligned()) {
      message = (notice ? notice + ' ' : '') + 'Headphone EQ changed. Revert to sync or save your draft.';
    } else if (notice) message = notice;
    else if (libraryError) message = libraryError;
    else if (changed) {
      const saved = entries.find(entry => matches(entry.profile, draft));
      message = saved ? 'Previewing “' + saved.name + '”. Apply to hear it.' : 'Apply to hear your edits or save them as a preset.';
    } else message = 'Edits stay in the draft until you apply them.';
    const status = $('pro-eq-status');
    if (status.textContent !== message) status.textContent = message;
  }

  for (const driver of drivers) $('add-' + driver).addEventListener('click', () => {
    remember();
    draft[driver].push({ type: 1, frequency: driver === 'main' ? 1000 : 8000, gain: 0, q: 1 });
    paint(true);
    const field = $(driver + '-bands').lastElementChild.querySelector('input');
    field.focus();
    field.select();
  });
  for (const [id, from, to] of [['eq-undo', undo, redo], ['eq-redo', redo, undo]]) {
    $(id).addEventListener('click', () => {
      if (!from.length) return;
      to.push(draft);
      draft = from.pop();
      notice = '';
      paint(true);
    });
  }
  $('advanced-toggle').addEventListener('change', e => {
    notice = '';
    api.setAdvancedEq(e.target.checked);
  });
  $('precision-toggle').addEventListener('change', e => { remember(); draft.precisionEnabled = e.target.checked; paint(); });
  $('pro-eq-reload').addEventListener('click', () => { notice = ''; api.refreshProEq(); });
  $('eq-revert').addEventListener('click', () => {
    adopt(actual);
    notice = 'Draft reverted to the headphone settings.';
    paint(true);
  });
  $('eq-apply').addEventListener('click', () => {
    if (!validProfile(draft) || !aligned() || !dirty() || busy()) return;
    applying = true;
    notice = '';
    if (!api.applyProEq(draft)) { applying = false; notice = 'Could not apply. Reload the headphone settings.'; }
    paint();
  });

  picker.addEventListener('change', () => { name.value = ''; notice = ''; paint(); });
  function save(label, value) {
    const record = library.save(label, value);
    list(record.id);
    notice = 'Saved “' + record.name + '” on ' + location + '.';
  }
  $('save-current').addEventListener('click', () => action(() => save(library.availableName('Headphone EQ'), actual)));
  $('save-draft').addEventListener('click', () => action(() => save(name.value, draft)));
  $('preset-rename').addEventListener('click', () => action(() => {
    const id = picker.value;
    if (!name.value.trim()) {
      name.value = selected().name;
      name.focus();
      name.select();
      notice = 'Enter a new name, then choose Rename selected.';
      return;
    }
    library.rename(id, name.value);
    list(id);
    notice = 'Preset renamed.';
  }));
  $('preset-duplicate').addEventListener('click', () => action(() => {
    const record = selected();
    save(library.availableName(record.name.slice(0, 74) + ' copy'), record.profile);
  }));
  $('preset-load').addEventListener('click', () => {
    remember();
    draft = structuredClone(selected().profile);
    notice = matches(draft, actual) ? 'This preset matches the headphones.' : 'Previewing “' + selected().name + '”. Apply to hear it.';
    paint(true);
    panel.scrollTop = 0;
  });
  $('eq-import').addEventListener('click', async () => {
    const started = session;
    importing = true;
    paint();
    try {
      const content = await api.importEqQr();
      if (!content || started !== session || !actual || !state.proEq.enabled) return;
      const qr = parseProQr(Uint8Array.from(atob(content), char => char.charCodeAt(0)));
      remember();
      draft = { main: qr.main, precision: qr.precision, precisionEnabled: draft.precisionEnabled, preamp: null };
      if (matches(draft, actual)) draft.preamp = actual.preamp;
      $('pro-library').open = true;
      picker.value = '';
      name.value = qr.name;
      notice = 'QR preview · ' + qr.name + '. Check both drivers before applying.';
      panel.scrollTop = 0;
    } catch (error) {
      if (started === session) notice = error.message || String(error);
    } finally {
      importing = false;
      paint(true);
    }
  });

  list();
  return { render(next) {
    state = next;
    const eq = next.proEq;
    const connected = next.connected && next.capabilities.pro;
    $('pro-eq').hidden = !connected || next.flatEq !== false;
    if ($('pro-eq').hidden) {
      if (base || importing) session++;
      actual = null;
      // Flat is a physical bypass. Keep this connection's draft and history,
      // but never carry either across a disconnect or a profile change.
      if (!connected) {
        adopt(null);
        name.value = '';
        $('pro-library').open = false;
      }
      $('view-eq').classList.remove('editing-drivers');
      applying = false;
      notice = '';
      return;
    }
    actual = deviceProfile(eq);
    if (!eq.pending && applying) {
      applying = false;
      if (!eq.message && eq.enabled && matches(draft, actual)) {
        adopt(actual);
        notice = 'Headphones confirmed the new EQ.';
      } else {
        notice = 'Change unconfirmed. Reload the headphone settings.';
      }
    } else if (!eq.pending && actual && (!base || !dirty()) && !matches(base, actual)) {
      adopt(actual);
      notice = '';
    }
    paint();
  } };
}
