import { Command, Response } from './commands.js';

// B192 parametric EQ. The two driver curves have independent coefficients and a shared preamp.
export const DRIVER = {
  main: { read: 0xc04d, write: 0xf050, reply: 0x404d, limit: 8, min: 20, max: 20000 },
  precision: { read: 0xc06d, write: 0xf06d, reply: 0x406d, limit: 4, min: 5000, max: 15000 },
};
const MODES = {
  enabled: { read: Command.GET_ADVANCED_EQ, write: Command.SET_ADVANCED_EQ, reply: Response.ADVANCED_EQ[0] },
  precisionEnabled: { read: 0xc06c, write: 0xf06c, reply: 0x406c },
};
const DRIVERS = Object.keys(DRIVER);

export function initialProEq() {
  return { enabled: null, precisionEnabled: null, main: null, precision: null, pending: false, message: '' };
}

export function validBands(driver, bands) {
  const spec = DRIVER[driver];
  return spec && Array.isArray(bands) && bands.length > 0 && bands.length <= spec.limit
    && bands.every(b => b && Number.isInteger(b.type) && b.type >= 0 && b.type <= 255
      && Number.isFinite(b.gain) && Math.abs(b.gain) <= 6
      && b.frequency >= spec.min && b.frequency <= spec.max && Number.isFinite(b.frequency)
      && b.q >= 0.1 && b.q <= 10 && Number.isFinite(b.q));
}

export function sameBands(a, b) {
  return a.length === b.length && a.every((band, i) =>
    ['type', 'gain', 'frequency', 'q'].every(key => Math.fround(band[key]) === Math.fround(b[i][key])));
}

export function deviceProfile(eq) {
  if (!eq.main || !eq.precision || typeof eq.precisionEnabled !== 'boolean') return null;
  return { main: eq.main.bands, precision: eq.precision.bands, precisionEnabled: eq.precisionEnabled,
    preamp: eq.main.preamp === eq.precision.preamp ? eq.main.preamp : null };
}

export function validProfile(profile) {
  return profile && DRIVERS.every(key => validBands(key, profile[key]))
    && typeof profile.precisionEnabled === 'boolean'
    && (profile.preamp === null || Number.isFinite(profile.preamp));
}

function decodeCurve(driver, bytes) {
  if (bytes.length < 6) return null;
  // Firmware 1.0.1.58 pads read replies after the declared records.
  const end = 6 + 13 * bytes[1];
  if (end > bytes.length) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const bands = [];
  for (let pos = 6; pos < end; pos += 13) {
    bands.push({ type: bytes[pos], gain: view.getFloat32(pos + 1, true),
      frequency: view.getFloat32(pos + 5, true), q: view.getFloat32(pos + 9, true) });
  }
  const preamp = view.getFloat32(2, true);
  return Number.isFinite(preamp) && validBands(driver, bands) ? { bands, preamp } : null;
}

function encodeCurve({ bands, preamp }) {
  const bytes = new Uint8Array(6 + 13 * bands.length);
  const view = new DataView(bytes.buffer);
  bytes[1] = bands.length; // profile zero is the editable profile
  view.setFloat32(2, preamp, true);
  bands.forEach((b, i) => {
    const pos = 6 + 13 * i;
    bytes[pos] = b.type;
    view.setFloat32(pos + 1, b.gain, true);
    view.setFloat32(pos + 5, b.frequency, true);
    view.setFloat32(pos + 9, b.q, true);
  });
  return bytes;
}

function peakGain(curves) {
  return Math.max(0, ...curves.flatMap(curve => curve.bands.map(b => b.gain)));
}

function preampFor(firmware, before, after) {
  const version = firmware?.match(/\d+\.\d+\.\d+\.\d+/)?.[0];
  if (!version) return null;
  const peak = peakGain(after);
  if (peak === peakGain(before) && before[0].preamp === before[1].preamp) return before[0].preamp;
  const modern = version.localeCompare('1.0.1.46', 'en', { numeric: true }) >= 0;
  return modern ? -Math.trunc(peak) : Math.min(0, 6 - peak);
}

export class ProEq {
  constructor({ send, state, patch, canWrite, firmware }) {
    Object.assign(this, { send, state, patch, canWrite, firmware });
    this.reset();
  }

  readMode() {
    if (!this.state().pending) this.send(MODES.enabled.read);
  }

  refresh() {
    if (this.state().pending) return;
    this.patch({ ...initialProEq() });
    for (const mode of Object.values(MODES)) this.send(mode.read);
    this.readCurves();
  }

  readCurves() {
    for (const spec of Object.values(DRIVER)) this.send(spec.read, [255]);
  }

  setMode(key, on) {
    const spec = MODES[key];
    const current = this.state();
    if (typeof on !== 'boolean' || !spec || !this.canWrite() || current.pending || current[key] === null || current[key] === on) return;
    if (key === 'precisionEnabled' && !current.enabled) return;
    this.send(spec.write, key === 'enabled' ? [Number(on), 0] : [Number(on)]);
    this.waitFor({ [key]: on }, () => this.send(spec.read));
  }

  save(driver, bands) {
    const current = deviceProfile(this.state());
    if (!current || !validBands(driver, bands) || (driver === 'precision' && !current.precisionEnabled)) return;
    return this.apply({ ...current, [driver]: bands, preamp: null });
  }

  apply(profile) {
    const state = this.state();
    if (!this.canWrite() || !state.enabled || state.pending || !deviceProfile(state) || !validProfile(profile)) return false;
    const automatic = preampFor(this.firmware(), [state.main, state.precision], DRIVERS.map(k => ({ bands: profile[k] })));
    if (automatic === null) return false;
    const preamp = profile.preamp ?? automatic;
    const expected = {};
    const writes = [];
    for (const key of DRIVERS) {
      const bytes = encodeCurve({ bands: profile[key], preamp });
      expected[key] = decodeCurve(key, bytes);
      if (!expected[key]) return false;
      if (!sameBands(profile[key], state[key].bands) || state[key].preamp !== preamp) writes.push([DRIVER[key].write, bytes]);
    }
    const steps = [];
    const modeStep = on => ({ expected: { precisionEnabled: on },
      write: () => this.send(MODES.precisionEnabled.write, [Number(on)]),
      read: () => this.send(MODES.precisionEnabled.read) });
    if (!state.precisionEnabled && profile.precisionEnabled) steps.push(modeStep(true));
    if (writes.length) steps.push({ expected, write: () => writes.forEach(args => this.send(...args)), read: () => this.readCurves() });
    if (state.precisionEnabled && !profile.precisionEnabled) steps.push(modeStep(false));
    const run = () => {
      const step = steps.shift();
      if (!step || !this.canWrite()) return;
      step.write();
      this.waitFor(step.expected, step.read, steps.length ? run : null);
    };
    if (!steps.length) return false;
    run();
    return true;
  }

  waitFor(expected, read, next = null) {
    this.expected = expected;
    this.nextStep = next;
    this.received = new Set();
    this.patch({ pending: true, message: '' });
    this.retry = setInterval(read, 600);
    this.timeout = setTimeout(() => {
      const patch = { pending: false, message: 'Change unconfirmed. Reload device settings before retrying.' };
      for (const key of Object.keys(expected)) if (!this.received.has(key)) patch[key] = null;
      this.reset();
      this.patch(patch);
    }, 4000);
    read();
  }

  handle({ command, payload }) {
    let key = DRIVERS.find(k => DRIVER[k].reply === command);
    let value;
    if (key) {
      value = decodeCurve(key, payload);
      if (!value) {
        this.patch({ [key]: null, message: 'Incomplete driver curve. Reload device settings.' });
        return true;
      }
    } else {
      key = Object.keys(MODES).find(k => MODES[k].reply === command);
      if (!key) return false;
      if (payload[0] !== 0 && payload[0] !== 1) return true;
      value = payload[0] === 1;
    }
    const patch = { [key]: value };
    let next;
    if (this.expected && key in this.expected) {
      this.received.add(key);
      const actual = { ...this.state(), ...patch };
      if (Object.keys(this.expected).every(k => this.received.has(k)
        && JSON.stringify(actual[k]) === JSON.stringify(this.expected[k]))) {
        next = this.nextStep;
        this.reset();
        patch.pending = Boolean(next);
        patch.message = '';
      }
    }
    this.patch(patch);
    if (next) next();
    return true;
  }

  reset() {
    clearInterval(this.retry);
    clearTimeout(this.timeout);
    this.expected = null;
    this.nextStep = null;
    this.received = null;
  }
}
