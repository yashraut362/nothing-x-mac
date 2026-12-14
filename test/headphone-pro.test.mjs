import test from 'node:test';
import assert from 'node:assert/strict';
import { Emitter } from '../web/core/emitter.js';
import { NothingDevice } from '../web/core/nothing-device.js';
import { encodeFrame, FrameParser } from '../web/core/protocol.js';
import { Command, decodeNoiseMode } from '../web/core/commands.js';

function fixture(t, name = 'Nothing Headphone (1) Pro') {
  const storage = new Map();
  const bridge = new Emitter();
  const writes = [];
  bridge.write = bytes => writes.push(new FrameParser().push(bytes)[0]);
  const device = new NothingDevice(bridge, {
    getItem: key => storage.get(key), setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k),
  });
  const connect = (name, address = 'A') => bridge.emit('connected', { name, address });
  const disconnect = () => bridge.emit('disconnected');
  const report = (command, payload) => bridge.emit('data', encodeFrame(command, payload));
  connect(name);
  t.after(disconnect);
  return { device, connect, disconnect, report, writes, state: () => device.getState() };
}

test('short and custom names resolve to a device-specific Pro profile', t => {
  const f = fixture(t, 'Headphones 1 Pro');
  assert.equal(f.state().capabilities.pro, true);
  f.connect('Studio cans');
  f.device.setProfile('B192');
  f.disconnect();
  f.connect('Studio cans');
  assert.equal(f.state().capabilities.pro, true);
  f.connect('CMF Headphone Pro', 'B');
  assert.equal(f.state().capabilities.pro, false);
  f.connect('Studio cans');
  f.device.setProfile(null);
  assert.equal(f.state().capabilities.pro, false);
});

test('headset and earbud battery reports, including zero and charging', t => {
  const f = fixture(t);
  f.report(0x4007, [1, 6, 0xc8]);
  assert.deepEqual(f.state().battery.stereo, {level: 72, charging: true});
  f.connect('CMF Buds 2 Plus', 'B');
  f.report(0xe001, [3, 2, 0, 3, 65, 4, 0x85]);
  assert.deepEqual(Object.values(f.state().battery).map(b => b?.level), [0, 65, 5, undefined]);
});

test('Flat EQ gates writes in core, ANC and EQ are confirmed from reports', t => {
  const f = fixture(t);
  f.report(0x401e, [1, 5, 0]);
  f.device.setNoiseMode('transparency');
  assert.equal(f.writes.length, 1); // initial battery read only
  f.report(0x4068, [0]);
  f.device.setNoiseMode('transparency');
  assert.equal(f.state().noiseMode, 'off');
  f.report(0x6003, [1, 254, 0]);
  assert.equal(f.state().noiseMode, 'transparency');
  assert.equal(f.state().noisePending, false);
  assert.deepEqual(decodeNoiseMode([1, 2, 0, 2, 3, 0]), { mode: 'anc', strength: 'low' });
  f.report(0x404c, [0]);
  f.report(0x401f, [0]);
  f.device.setEqPreset(7);
  assert.equal(f.state().eq.preset, 0);
  f.report(0x401f, [7]);
  assert.equal(f.state().eq.preset, 7);
  f.report(0xe01c, [1]);
  const count = f.writes.length;
  f.device.setEqPreset(0);
  f.device.setCustomEq({ bass: 2 });
  f.device.setAdvancedEq(true);
  assert.equal(f.writes.length, count);
  f.report(0x601c, [0]);
  assert.equal(f.state().flatEq, false);
  assert.ok(f.writes.some(w => w.command === Command.GET_EQ));
});

test('earbud gestures keep their default button and update immediately', t => {
  const f = fixture(t, 'CMF Buds 2 Plus');
  f.report(0x4018, [2, 2, 1, 2, 2, 3, 1, 2, 9]);
  f.device.setGesture('left', 'doubleTap', 8);
  assert.deepEqual([...f.writes.at(-1).payload], [1, 2, 1, 2, 8]);
  assert.equal(f.state().gestures.left.doubleTap, 8);
  assert.equal(f.state().gestures.right.doubleTap, 9);
});

test('hardware controls distinguish roller hold from button hold and report the spatial scene', t => {
  const f = fixture(t);
  f.report(0x4018, [3, 6, 1, 7, 22, 6, 10, 7, 29, 6, 10, 1, 11]);
  assert.deepEqual(f.state().gestures.stereo, {rollerHold: 22, buttonHold: 29, buttonPress: 11});
  f.device.setGesture('stereo', 'buttonHold', 11);
  assert.deepEqual([...f.writes.at(-1).payload], [1, 6, 10, 7, 11]);
  assert.equal(f.state().gestures.stereo.buttonHold, 29);
  f.report(0x4018, [1, 6, 10, 7, 11]);
  assert.equal(f.state().gestures.stereo.buttonHold, 11);
  assert.equal(f.state().gestures.stereo.rollerHold, 22);
  f.report(0x6029, [2, 5]);
  assert.equal(f.state().quick.spatial, 'Studio B · Head Tracked');
  const count = f.writes.length;
  f.device.setSpatialAudio('fixed');
  assert.equal(f.writes.length, count);
});

function curve(hz, gain, type = 1) {
  const bytes = new Uint8Array(19);
  const view = new DataView(bytes.buffer);
  bytes[1] = 1;
  bytes[6] = type;
  for (const [offset,value] of [[2,0], [7,gain], [11,hz], [15,1]]) view.setFloat32(offset,value,true);
  return bytes;
}

test('driver edits require both confirmed curves and preserve the other driver through read-back', t => {
  const f = fixture(t);
  f.report(0x4068, [0]);
  f.report(0x4042, Array.from(Buffer.from('1.0.1.46')));
  f.report(0x404c, [1]);
  f.report(0x406c, [1]);
  f.report(0x404d, curve(200,0));
  const bands = [{type:1,gain:2.5,frequency:200,q:1}];
  const count = f.writes.length;
  f.device.proEq.save('main', bands);
  assert.equal(f.writes.length,count);
  f.report(0x406d, [...curve(8000,0,2), 0xab, 0xcd]);
  f.device.proEq.save('main', bands);
  const [main,precision] = f.writes.slice(count);
  assert.equal(main.command, 0xf050);
  assert.equal(precision.command, 0xf06d);
  assert.equal(precision.payload[6], 2);
  assert.deepEqual(precision.payload.subarray(6), curve(8000,0,2).subarray(6));
  assert.equal(new DataView(main.payload.buffer,main.payload.byteOffset).getFloat32(2,true), -2);
  f.report(0x404d,main.payload);
  assert.equal(f.state().proEq.pending,true);
  f.report(0x406d,precision.payload);
  assert.equal(f.state().proEq.pending,false);
  assert.equal(f.state().proEq.main.bands[0].gain,2.5);
});

test('reconnect cancels pending writes and old model startup reads', t => {
  t.mock.timers.enable({apis:['setTimeout','setInterval']});
  const f = fixture(t, 'CMF Buds 2 Plus');
  f.device.setCustomEq({bass:3});
  f.connect('Headphone (1) Pro');
  f.writes.length = 0;
  t.mock.timers.tick(2500);
  const commands = f.writes.map(w => w.command);
  assert.ok(commands.includes(Command.GET_FLAT_EQ));
  for (const cmd of [Command.SET_CUSTOM_EQ, Command.GET_BASS, Command.GET_SPATIAL_AUDIO]) assert.ok(!commands.includes(cmd));
});

test('switching from the Pro to Classic CMF earbuds restores battery and listening-mode controls', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const f = fixture(t);
  f.report(0x4068, [1]);
  f.connect('CMF Buds 2 Plus', 'B');
  t.mock.timers.tick(3000);
  assert.equal(f.state().capabilities.pro, false);
  assert.ok(f.writes.some(w => w.command === Command.GET_LISTENING_MODE));
  assert.ok(!f.writes.some(w => w.command === Command.GET_FLAT_EQ || w.command === 0xc04d));
  f.report(0x4007, [3, 2, 75, 3, 70, 4, 80]);
  assert.equal(f.state().battery.left.level, 75);
  assert.equal(f.state().battery.right.level, 70);
  assert.equal(f.state().battery.case.level, 80);
  f.report(0x4050, [3]);
  f.device.setEqPreset(1);
  assert.ok(f.writes.some(w => w.command === Command.SET_LISTENING_MODE && w.payload[0] === 1));
  f.report(0x4050, [1]);
  assert.equal(f.state().eq.preset, 1);
  assert.equal(f.state().eq.pending, false);
});

test('BLE hardware identity selects the Pro profile even with a custom name', t => {
  const f = fixture(t);
  f.device.bridge.emit('connected', { name: 'Studio cans', address: 'GATT-A', modelId: 'B192' });
  assert.equal(f.state().capabilities.pro, true);
  assert.equal(f.state().capabilities.bassSteps, 0);
  f.report(0x4068, [0]);
  f.report(0x404c, [1]);
  f.report(0x404d, curve(250, 0));
  f.report(0x404d, [0, 7, 0, 0, 0, 0]);
  assert.equal(f.state().proEq.main, null);
});

test('a frequency edit preserves the reported preamp and writes only the edited driver', t => {
  const f = fixture(t);
  f.report(0x4068, [0]);
  f.report(0x4042, Array.from(Buffer.from('1.0.1.58')));
  f.report(0x404c, [1]);
  f.report(0x406c, [1]);
  f.report(0x404d, curve(4000, 5)); // firmware can report positive gain with zero preamp
  f.report(0x406d, curve(8000, -1));
  f.writes.length = 0;
  f.device.proEq.save('precision', [{ type: 1, frequency: 8001, gain: -1, q: 1 }]);
  assert.deepEqual(f.writes.map(w => w.command), [0xf06d, 0xc04d, 0xc06d]);
  const payload = f.writes[0].payload;
  assert.equal(new DataView(payload.buffer, payload.byteOffset).getFloat32(2, true), 0);
});

test('simple EQ waits for both the physical switch and the advanced mode readback', t => {
  const f = fixture(t);
  f.report(0x4068, [0]);
  f.report(0x404c, [1]);
  f.report(0x401f, [0]);
  f.writes.length = 0;
  f.device.setEqPreset(7);
  assert.equal(f.writes.length, 0);
  f.device.setAdvancedEq(false);
  assert.equal(f.writes[0].command, Command.SET_ADVANCED_EQ);
  assert.deepEqual([...f.writes[0].payload], [0, 0]);
  f.report(0x404c, [1]); // A stale reply must not unlock preset writes.
  f.device.setEqPreset(7);
  assert.deepEqual(f.writes.map(w => w.command), [Command.SET_ADVANCED_EQ, Command.GET_ADVANCED_EQ]);
  f.report(0x404c, [0]);
  f.device.setEqPreset(7);
  assert.equal(f.writes.at(-1).command, Command.SET_EQ);
  f.report(0x401f, [7]);
  assert.equal(f.state().eq.preset, 7);
  f.device.setAdvancedEq(true);
  assert.deepEqual([...f.writes.at(-2).payload], [1, 0]);
  f.report(0x404c, [1]);
  assert.equal(f.state().proEq.enabled, true);
});

test('a Flat EQ notification cancels a queued custom EQ write', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const f = fixture(t);
  f.report(0x4068, [0]);
  f.report(0x404c, [0]);
  f.device.setCustomEq({ bass: 2 });
  f.report(0x601c, [1]);
  t.mock.timers.tick(200);
  assert.ok(!f.writes.some(w => w.command === Command.SET_CUSTOM_EQ));
});

test('a Fast Pair model ID identifies renamed Pro headphones', t => {
  const f = fixture(t);
  f.device.bridge.emit('connected', { name: 'Studio', address: 'A', modelId: 'B192' });
  assert.equal(f.state().capabilities.pro, true);
  assert.ok(f.state().capabilities.eq.presets.some(p => p.id === 7));
  f.connect('CMF Headphone Pro', 'B');
  assert.equal(f.state().capabilities.pro, false);
});

test('Advanced mode and Flat EQ both cancel standard-only work', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const f = fixture(t);
  const gains = { bass: 2, mid: 0, treble: -1 };
  f.report(0x4068, [0]);
  f.report(0x404c, [0]);
  f.device.setCustomEq(gains);
  f.device.setAdvancedEq(true);
  t.mock.timers.tick(200);
  f.report(0x404c, [1]);
  assert.equal(f.device.applySavedEq('standard', gains), false);
  f.report(0x404c, [0]);
  assert.equal(f.device.applySavedEq('standard', gains), true);
  f.report(0x601c, [1]);
  assert.equal(f.state().eq.savedPending, false);
  f.report(0x401f, [5]);
  assert.equal(f.device.applySavedEq('standard', gains), false);
  assert.ok(!f.writes.some(w => w.command === Command.SET_CUSTOM_EQ));
  f.report(0x601c, [0]);
  f.report(0x404c, [0]);
  assert.equal(f.device.applySavedEq('standard', gains), true);
  f.report(0x401f, [5]);
  assert.equal(f.writes.at(-1).command, Command.SET_CUSTOM_EQ);
});
