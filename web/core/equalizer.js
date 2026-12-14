// Equalizer: preset selection (confirmed by the earbuds) and the 3-band
// custom EQ (Bass / Mid / Treble, −6..+6 dB).
//
// Owns the `eq` slice of device state. The device passes in how to send
// commands and publish state, and forwards incoming frames.

import {
  Command, Response, decodePreset, encodePreset, decodeCustomEq, encodeCustomEq,
} from './commands.js';
import { ConfirmedSetting } from './confirmed-setting.js';

import { validGains } from './eq-library.js';

const GAIN_LIMIT = 6;
// Slider drags can fire quickly; only the last value within this window is sent.
const CUSTOM_SEND_DELAY_MS = 120;
const LOCAL_CUSTOM_WINS_MS = 1_000;

function initialEqState() {
  return {
    savedId: null,
    savedPending: false,
    preset: null, // preset id once read
    pending: false, // a preset change is waiting for confirmation
    custom: null, // { bass, mid, treble } in dB once read
  };
}

const clampGain = (v) => Math.max(-GAIN_LIMIT, Math.min(GAIN_LIMIT, Math.round(Number(v) || 0)));

class Equalizer {
  // send(command, payload), patch(partialEqState), capabilities() -> caps, state() -> eq slice
  constructor({ send, patch, capabilities, state }) {
    this.send = send;
    this.patch = patch;
    this.capabilities = capabilities;
    this.state = state;
    this.customTimer = null;
    this.customReadTimer = null;
    this.lastLocalCustomAt = 0;

    this.savedRequest = null;
    this.confirmedPreset = null;

    this.confirm = new ConfirmedSetting({
      read: () => this.send(this.#commands().get),
      matches: (report, target) => report === target,
      onTimeout: () => {
        if (this.savedRequest) {
          this.savedRequest = null;
          this.patch({ preset: this.confirmedPreset, pending: false, savedPending: false });
        } else {
          this.patch({ pending: false });
        }
      },
    });
  }

  onConnected(startDelayMs = 0, later = setTimeout) {
    const eq = this.capabilities().eq;
    later(() => this.send(this.#commands().get), startDelayMs);
    if (eq.customId !== null) later(() => this.send(Command.GET_CUSTOM_EQ), startDelayMs + 150);
  }

  // Returns true if the frame belonged to the equalizer.
  handle(frame) {
    if (Response.EQ_PRESET.includes(frame.command)) {
      const preset = decodePreset(frame.payload);
      if (preset === null || preset === undefined) return true;
      this.confirmedPreset = preset;
      if (this.confirm.accept(preset)) {
        const request = this.savedRequest;
        if (request) this.#sendSaved(request);
        else {
          const leftCustom = preset !== this.capabilities().eq.customId;
          this.patch({ preset, pending: false, ...(leftCustom ? { savedId: null } : {}) });
        }
      }
      return true;
    }
    if (Response.CUSTOM_EQ.includes(frame.command)) {
      // Don't let a read that crossed a slider change undo the user's values.
      if (!this.savedRequest && Date.now() - this.lastLocalCustomAt > LOCAL_CUSTOM_WINS_MS) {
        this.patch({ custom: decodeCustomEq(frame.payload) });
      }
      return true;
    }
    return false;
  }

  applySaved(id, gains) {
    const { customId } = this.capabilities().eq;
    if (!id || !validGains(gains) || customId === null || this.confirm.pending || this.savedRequest) return false;

    clearTimeout(this.customTimer);
    clearTimeout(this.customReadTimer);
    this.savedRequest = { id, gains: { ...gains } };
    if (this.confirmedPreset === customId) {
      this.#sendSaved(this.savedRequest);
    } else {
      this.confirm.begin(customId);
      this.patch({ pending: true, savedPending: true });
      this.send(this.#commands().set, encodePreset(customId));
    }
    return true;
  }

  #sendSaved({ id, gains }) {
    const { customId, trebleHz } = this.capabilities().eq;
    this.lastLocalCustomAt = Date.now();
    this.savedRequest = null;
    this.send(Command.SET_CUSTOM_EQ, encodeCustomEq(gains, trebleHz));
    this.patch({ preset: customId, custom: gains, savedId: id, pending: false, savedPending: false });
  }

  setPreset(id) {
    const eq = this.capabilities().eq;
    if (this.confirm.pending || id === this.state().preset) return;
    if (!eq.presets.some((p) => p.id === id)) return;

    this.send(this.#commands().set, encodePreset(id));
    this.confirm.begin(id);
    this.patch(this.capabilities().pro ? { pending: true } : { preset: id, pending: true });
    // Picking Custom: load the saved bands so the sliders show them.
    if (id === eq.customId) this.customReadTimer = setTimeout(() => this.send(Command.GET_CUSTOM_EQ), 300);
  }

  // bands: any of { bass, mid, treble } in dB. Applies immediately in the UI,
  // sends the full set to the earbuds (debounced).
  setCustom(bands) {
    const eq = this.capabilities().eq;
    if (eq.customId === null || this.savedRequest) return;
    const current = this.state().custom ?? { bass: 0, mid: 0, treble: 0 };
    const next = {
      bass: clampGain(bands.bass ?? current.bass),
      mid: clampGain(bands.mid ?? current.mid),
      treble: clampGain(bands.treble ?? current.treble),
    };
    this.patch({ custom: next });
    this.lastLocalCustomAt = Date.now();

    clearTimeout(this.customTimer);
    this.customTimer = setTimeout(() => {
      this.send(Command.SET_CUSTOM_EQ, encodeCustomEq(next, eq.trebleHz));
    }, CUSTOM_SEND_DELAY_MS);
  }

  reset() {
    this.savedRequest = null;
    this.confirmedPreset = null;
    this.confirm.reset();
    clearTimeout(this.customTimer);
    clearTimeout(this.customReadTimer);
    this.lastLocalCustomAt = 0;
  }

  #commands() {
    return this.capabilities().eq.style === 'listening'
      ? { get: Command.GET_LISTENING_MODE, set: Command.SET_LISTENING_MODE }
      : { get: Command.GET_EQ, set: Command.SET_EQ };
  }
}

export { Equalizer, initialEqState };
