import assert from 'node:assert/strict';
import test from 'node:test';
import { BluetoothBridge } from '../web/platform/bluetooth-bridge.js';

async function duringSnapshot(messages) {
  let listener;
  let resolveSnapshot;
  let requestSnapshot;
  const requested = new Promise((resolve) => { requestSnapshot = resolve; });
  const bridge = new BluetoothBridge({
    listen: async (_name, callback) => { listener = callback; },
    invoke: () => {
      requestSnapshot();
      return new Promise((resolve) => { resolveSnapshot = resolve; });
    },
  });
  const events = [];
  bridge.on('connected', ({ name }) => events.push(name));
  bridge.on('disconnected', () => events.push('disconnected'));
  const started = bridge.start();
  await requested;
  for (const payload of messages) listener({ payload });
  resolveSnapshot({ name: 'Snapshot' });
  await started;
  return events;
}

test('startup uses the snapshot when only data arrives while it is pending', async () => {
  assert.deepEqual(await duringSnapshot([{ type: 'data', hex: '00' }]), ['Snapshot']);
});

test('startup ignores a snapshot superseded by live connection events', async () => {
  const connected = { type: 'connected', name: 'Live device' };
  const disconnected = { type: 'disconnected' };
  assert.deepEqual(await duringSnapshot([connected]), ['Live device']);
  assert.deepEqual(await duringSnapshot([disconnected]), ['disconnected']);
  assert.deepEqual(await duringSnapshot([connected, disconnected]), ['Live device', 'disconnected']);
});

test('device discovery keeps a live update that arrives during the initial request', async () => {
  let listener;
  let resolveSnapshot;
  let requestSnapshot;
  const requested = new Promise((resolve) => { requestSnapshot = resolve; });
  const updates = [];
  const bridge = new BluetoothBridge({
    listen: async (_name, callback) => { listener = callback; },
    invoke: () => {
      requestSnapshot();
      return new Promise((resolve) => { resolveSnapshot = resolve; });
    },
  });
  const started = bridge.watchDevices((list) => updates.push(list));
  await requested;
  const live = { devices: [{ address: 'buds', name: 'CMF Buds Pro 2' }], selected: 'buds' };
  listener({ payload: live });
  resolveSnapshot({ devices: [], selected: null });
  await started;
  assert.deepEqual(updates, [live]);
});

test('writes follow the active device across a selection and stop during disconnect', async () => {
  let listener;
  const writes = [];
  const bridge = new BluetoothBridge({
    listen: async (_name, callback) => { listener = callback; },
    invoke: async (command, args) => {
      if (command === 'bridge_connection') return { address: 'buds', name: 'CMF Buds Pro 2' };
      if (command === 'bridge_select_device') {
        assert.deepEqual(args, { address: 'headphones' });
        return true;
      }
      assert.equal(command, 'bridge_write');
      writes.push(args);
    },
  });
  await bridge.start();
  bridge.write([0x55]);
  assert.equal(await bridge.selectDevice('headphones'), true);
  listener({ payload: { type: 'disconnected' } });
  bridge.write([0x66]);
  listener({ payload: { type: 'connected', address: 'headphones', name: 'Headphone (1) Pro' } });
  bridge.write([0x77]);
  assert.deepEqual(writes, [
    { address: 'buds', hex: '55' },
    { address: 'headphones', hex: '77' },
  ]);
});
