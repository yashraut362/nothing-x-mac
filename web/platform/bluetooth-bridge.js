// Bluetooth byte transport for the earbud core, backed by the app shell.
//
// The shell (src-tauri) runs the native Bluetooth helper and keeps it alive;
// this class only relays bytes. Events: 'connected' ({ name, address }),
// 'data' (Uint8Array), 'disconnected'.

import { Emitter } from '../core/emitter.js';

const toHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

function fromHex(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

class BluetoothBridge extends Emitter {
  #invoke;
  #listen;
  #connected = false;
  #address = null;
  #started = false;

  constructor({ invoke, listen }) {
    super();
    this.#invoke = invoke;
    this.#listen = listen;
  }

  async start() {
    if (this.#started) return;
    this.#started = true;
    let connectionRevision = 0;
    await this.#listen('bridge:message', ({ payload }) => {
      if (payload?.type === 'connected' || payload?.type === 'disconnected') connectionRevision++;
      this.#onMessage(payload);
    });
    // The earbuds may have connected before this page loaded. Prefer any live
    // connection event that arrives while the snapshot request is in flight.
    const revision = connectionRevision;
    const connection = await this.#invoke('bridge_connection');
    if (connection && revision === connectionRevision) {
      this.#onMessage({ type: 'connected', ...connection });
    }
  }

  // The shell owns the helper process and closes it cleanly on quit.
  stop() {}

  async watchDevices(callback) {
    let receivedLive = false;
    await this.#listen('bridge:devices', ({ payload }) => {
      receivedLive = true;
      callback(payload);
    });
    const devices = await this.#invoke('bridge_devices');
    if (!receivedLive) callback(devices);
  }

  selectDevice(address) {
    return this.#invoke('bridge_select_device', { address });
  }

  write(bytes) {
    if (this.#address) this.#invoke('bridge_write', { hex: toHex(bytes), address: this.#address });
  }

  #onMessage(msg) {
    switch (msg?.type) {
      case 'connected':
        if (this.#connected && this.#address === (msg.address ?? null)) return;
        this.#connected = true;
        this.#address = msg.address ?? null;
        this.emit('connected', { name: msg.name, address: msg.address, modelId: msg.modelId });
        break;
      case 'data':
        if (this.#connected) this.emit('data', fromHex(msg.hex));
        break;
      case 'disconnected':
        this.#connected = false;
        this.#address = null;
        this.emit('disconnected');
        break;
      default:
        break;
    }
  }
}

export { BluetoothBridge };
