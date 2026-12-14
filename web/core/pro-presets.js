import { validBands, sameBands, validProfile } from './pro-eq.js';

const storageKey = 'nothing:B192:eq-presets:v1';

function cleanName(name) {
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 80 || /[\u0000-\u001f]/u.test(name)) {
    throw new Error('Use a preset name between 1 and 80 characters.');
  }
  return name.trim();
}

export class ProPresets {
  constructor(storage) {
    this.storage = storage;
  }

  list() {
    const raw = this.storage.getItem(storageKey);
    if (raw === null) return [];
    const records = JSON.parse(raw);
    if (!Array.isArray(records) || !records.every(r => r && typeof r.id === 'string'
      && cleanName(r.name) && validProfile(r.profile))) throw new Error('Could not read saved EQs on this Mac.');
    return records;
  }

  save(name, profile) {
    if (!validProfile(profile)) throw new Error('The profile is incomplete.');
    const records = this.list();
    const record = { id: crypto.randomUUID(), name: cleanName(name), profile: structuredClone(profile) };
    records.push(record);
    this.store(records);
    return record;
  }

  rename(id, name) {
    const records = this.list();
    const entry = records.find(r => r.id === id);
    if (!entry) throw new Error('Choose a saved preset.');
    entry.name = cleanName(name);
    this.store(records);
  }

  store(records) {
    if (new Set(records.map(r => r.name.toLowerCase())).size !== records.length) {
      throw new Error('A preset already has that name.');
    }
    this.storage.setItem(storageKey, JSON.stringify(records));
  }

  availableName(base) {
    const names = new Set(this.list().map(r => r.name.toLowerCase()));
    let name = base.slice(0, 80);
    for (let n = 2; names.has(name.toLowerCase()); n++) {
      const suffix = ' ' + n;
      name = base.slice(0, 80 - suffix.length) + suffix;
    }
    return name;
  }
}

// The observed Nothing X Pro export is a sequence of one-byte tag/length records.
// It carries no confirmed precision enable flag or headroom value.
export function parseProQr(bytes) {
  const fail = () => { throw new Error('This EQ layout could not be verified. Export a Headphone (1) Pro preset from Nothing X.'); };
  const fields = new Map();
  for (let pos = 0; pos < bytes.length;) {
    const tag = bytes[pos++];
    const length = bytes[pos++];
    if (!length || pos + length > bytes.length || fields.has(tag) || ![0, 1, 2, 3, 4].includes(tag)) fail();
    fields.set(tag, bytes.subarray(pos, pos + length));
    pos += length;
  }
  const decoder = new TextDecoder('utf-8', { fatal: true });
  if (decoder.decode(fields.get(2)) !== 'Nothing Headphone (1) Pro') throw new Error('Choose a Nothing Headphone (1) Pro QR code.');
  const name = cleanName(decoder.decode(fields.get(1)));
  function readBands(tag, driver) {
    const data = fields.get(tag);
    if (!data || data.length % 12) fail();
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const bands = [];
    for (let pos = 0; pos < data.length; pos += 12) {
      bands.push({ type: 1, gain: view.getFloat32(pos, true), frequency: view.getFloat32(pos + 4, true), q: view.getFloat32(pos + 8, true) });
    }
    if (!validBands(driver, bands)) fail();
    return bands;
  }
  const main = readBands(0, 'main');
  const padded = readBands(3, 'precision');
  const precision = readBands(4, 'precision');
  if (!sameBands(precision, padded.slice(0, precision.length)) || padded.slice(precision.length).some(b => b.gain !== 0)) fail();
  return { name, main, precision };
}
