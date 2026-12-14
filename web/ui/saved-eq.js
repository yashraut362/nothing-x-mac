import { readLibrary, validGains, validateName } from '../core/eq-library.js';

export function createSavedEq(api) {
  const $ = (id) => document.getElementById(id);
  const section = $('eq-library');
  const select = $('eq-saved-select');
  const menu = $('eq-saved-menu');
  const status = $('eq-saved-status');
  const form = $('eq-saved-form');
  const name = $('eq-saved-name');
  const saveNew = $('eq-saved-new');
  const update = $('eq-saved-update');
  let state;
  let presets = [];
  let ready = false;
  let writing = false;
  let error = '';
  let editing;
  let savedLocally;
  let requestedId = null;
  let connectionEpoch = 0;

  const canApply = () => {
    const { connected, capabilities, eq, flatEq } = state;
    return connected && capabilities.eq.customId !== null && !eq.pending && !eq.savedPending &&
      (!capabilities.pro || (flatEq === false && state.proEq.enabled === false && !state.proEq.pending));
  };
  const inCustom = () => state.eq.preset === state.capabilities.eq.customId;
  const selected = () => presets.find(({ id }) => id === (savedLocally?.id ?? state.eq.savedId));
  const edited = () => {
    const preset = selected();
    return preset && validGains(state.eq.custom) &&
      Object.keys(preset.gains).some((band) => preset.gains[band] !== state.eq.custom[band]);
  };

  function rebuildOptions() {
    const placeholder = new Option(presets.length ? 'Choose a saved preset' : 'No saved presets', '');
    placeholder.disabled = true;
    placeholder.selected = true;
    select.replaceChildren(placeholder, ...presets.map(({ id, name }) => new Option(name, id)));
  }

  rebuildOptions();

  function paint() {
    if (!state) return;
    section.hidden = !state.connected || state.capabilities.eq.customId === null ||
      (state.capabilities.pro && (state.flatEq !== false || state.proEq.enabled !== false));
    const allowed = canApply();
    const active = selected();
    const selectedId = active?.id ?? '';
    if (select.value !== selectedId) select.value = selectedId;
    select.disabled = !ready || !allowed || writing || !presets.length;
    menu.disabled = select.disabled || !active;
    saveNew.hidden = !allowed || !inCustom() || !validGains(state.eq.custom);
    saveNew.disabled = !ready || writing;
    update.hidden = saveNew.hidden || !edited();
    update.disabled = saveNew.disabled;
    status.textContent = error || (state.eq.savedPending ? 'Applying preset…' : inCustom() && edited() ? 'Edited' : '');
    name.disabled = writing;
    form.querySelector('button[type="submit"]').disabled = writing;
  }

  async function persist(next, active) {
    if (writing) return;
    const epoch = connectionEpoch;
    writing = true;
    error = '';
    paint();
    try {
      await api.writeEqPresets({ version: 1, presets: next });
      presets = next;
      rebuildOptions();
      if (active && epoch === connectionEpoch && state.connected && inCustom()) savedLocally = { id: active };
      form.hidden = true;
    } catch {
      error = 'Could not save presets. Try again.';
    } finally {
      writing = false;
      paint();
    }
  }

  function openForm(preset) {
    editing = { id: preset?.id, gains: preset ? null : { ...state.eq.custom } };
    name.value = preset?.name ?? '';
    error = '';
    form.hidden = false;
    paint();
    name.focus();
  }

  select.addEventListener('change', () => {
    const preset = presets.find(({ id }) => id === select.value);
    if (preset && canApply()) {
      error = '';
      savedLocally = null;
      requestedId = preset.id;
      if (!api.applySavedEq(preset.id, preset.gains)) {
        requestedId = null;
        error = 'Could not apply preset.';
      }
    }
    paint();
  });
  saveNew.addEventListener('click', () => openForm());
  update.addEventListener('click', () => {
    const preset = selected();
    if (!preset || saveNew.hidden) return;
    const gains = { ...state.eq.custom };
    void persist(presets.map((entry) => entry.id === preset.id ? { ...entry, gains } : entry));
  });
  menu.addEventListener('click', async () => {
    const preset = selected();
    if (!preset) return;
    const bounds = menu.getBoundingClientRect();
    const result = await api.popupMenu([
      { label: 'Rename…', value: 'rename' },
      { label: 'Delete', value: 'delete' },
    ], bounds.left, bounds.bottom);
    if (!canApply() || writing || !presets.includes(preset)) return;
    if (result === 'rename') openForm(preset);
    if (result === 'delete') void persist(presets.filter(({ id }) => id !== preset.id));
  });
  $('eq-saved-cancel').addEventListener('click', () => { form.hidden = true; });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!canApply() || writing) return;
    try {
      const { id, gains } = editing;
      const label = validateName(name.value, presets, id);
      if (id) {
        void persist(presets.map((preset) => preset.id === id ? { ...preset, name: label } : preset));
      } else {
        const newId = crypto.randomUUID();
        void persist([...presets, { id: newId, name: label, gains }], newId);
      }
    } catch (e) {
      error = e.message;
      paint();
    }
  });

  api.readEqPresets().then((data) => {
    presets = readLibrary(data);
    rebuildOptions();
    ready = true;
    paint();
  }).catch(() => {
    error = 'Could not read saved presets.';
    paint();
  });

  return {
    render(next) {
      if (!next.connected && state?.connected) connectionEpoch += 1;
      if (requestedId && !next.eq.savedPending) {
        if (next.connected && next.eq.savedId !== requestedId) error = 'Could not apply preset.';
        requestedId = null;
      }
      state = next;
      if (!next.connected || !inCustom()) savedLocally = null;
      if (!canApply()) form.hidden = true;
      paint();
    },
  };
}
