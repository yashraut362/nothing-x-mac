import test from 'node:test';
import assert from 'node:assert/strict';
import { ProEq, deviceProfile, initialProEq } from '../web/core/pro-eq.js';
import { ProPresets, parseProQr } from '../web/core/pro-presets.js';
import { responseAt } from '../web/ui/pro-eq-graph.js';

const bell = (frequency, gain = 0, q = 1) => ({ type: 1, frequency, gain, q });
const profile = { main: [bell(200, 3)], precision: [bell(7000, -2)], precisionEnabled: false, preamp: 0 };

function block(tag, value) { return Buffer.concat([Buffer.from([tag, value.length]), value]); }
function packed(bands) {
  const bytes = Buffer.alloc(bands.length * 12);
  bands.forEach(({ frequency, gain, q }, i) => {
    bytes.writeFloatLE(gain, i * 12);
    bytes.writeFloatLE(frequency, i * 12 + 4);
    bytes.writeFloatLE(q, i * 12 + 8);
  });
  return bytes;
}
function qr({ padded = [...profile.precision, bell(10000)], model = 'Nothing Headphone (1) Pro' } = {}) {
  return Buffer.concat([block(0, packed(profile.main)), block(3, packed(padded)), block(4, packed(profile.precision)),
    block(1, Buffer.from('Studio')), block(2, Buffer.from(model))]);
}
test('QR previews extract only declared bands and reject conflicting, incomplete and foreign profiles', () => {
  assert.deepEqual(parseProQr(qr()), { name: 'Studio', main: profile.main, precision: profile.precision });
  for (const bytes of [qr({ padded: [bell(8000)] }), qr({ padded: [...profile.precision, bell(10000, 2)] }),
    qr({ model: 'Nothing Headphone (1)' }), qr().subarray(0, -3), Buffer.concat([qr(), block(0, packed(profile.main))])]) {
    assert.throws(() => parseProQr(bytes));
  }
});

test('saved EQs persist independently, preserve headroom and reject duplicate names', () => {
  const data = new Map();
  const storage = { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) };
  const library = new ProPresets(storage);
  const first = library.save('Original', profile);
  library.save('Second', { ...profile, preamp: -3 });
  library.rename(first.id, 'Original EQ');
  assert.throws(() => library.rename(first.id, 'second'));
  assert.equal(library.availableName('Second'), 'Second 2');
  assert.deepEqual(new ProPresets(storage).list().map(p => [p.name, p.profile.preamp]), [['Original EQ', 0], ['Second', -3]]);
  data.set([...data.keys()][0], 'broken');
  assert.throws(() => library.save('New', profile));
  assert.equal([...data.values()][0], 'broken');
});

function headset(t) {
  const state = { ...initialProEq(), enabled: true, precisionEnabled: false,
    main: { bands: [bell(300)], preamp: -2 }, precision: { bands: [bell(8200)], preamp: -2 } };
  const sent = [];
  const eq = new ProEq({ send: (command, payload) => sent.push({ command, payload }), state: () => state,
    patch: patch => Object.assign(state, patch), canWrite: () => true, firmware: () => '1.0.1.58' });
  t.after(() => eq.reset());
  return { state, sent, eq, report: (command, payload) => eq.handle({command, payload}) };
}
test('a full preset confirms each stage and restores the saved preamp and precision switch', t => {
  const { state, sent, eq, report } = headset(t);
  state.precisionEnabled = true;
  assert.equal(eq.apply(profile), true);
  assert.deepEqual(sent.map(m => m.command), [0xf050, 0xf06d, 0xc04d, 0xc06d]);
  assert.equal(eq.apply(profile), false);
  report(0x406d, sent[1].payload);
  assert.equal(sent.length, 4);
  report(0x404d, sent[0].payload);
  assert.deepEqual(sent.slice(4).map(m => m.command), [0xf06c, 0xc06c]);
  assert.equal(state.pending, true);
  report(0x406c, [0]);
  assert.equal(state.pending, false);
  assert.deepEqual(deviceProfile(state), profile);
});
test('precision is enabled first only when the requested profile enables it', t => {
  const { state, sent, eq, report } = headset(t);
  eq.apply({ ...profile, precisionEnabled: true });
  assert.deepEqual(sent.map(m => m.command), [0xf06c, 0xc06c]);
  report(0x406c, [1]);
  report(0x404d, sent[2].payload);
  report(0x406d, sent[3].payload);
  assert.equal(state.pending, false);
  assert.equal(state.precisionEnabled, true);
});
test('a partial full-profile write times out without claiming success or issuing later writes', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const { state, sent, eq, report } = headset(t);
  eq.apply(profile);
  report(0x404d, sent[0].payload);
  t.mock.timers.tick(4100);
  assert.equal(state.precision, null);
  assert.equal(state.pending, false);
  assert.match(state.message, /unconfirmed/i);
  assert.equal(sent.filter(m => m.command === 0xf06c).length, 0);
  assert.equal(eq.apply(profile), false);
});
test('the curve shows the centre gain, bandwidth and independent cascaded bell filters', () => {
  assert.ok(Math.abs(responseAt([bell(1000, 5, 3)], 1000) - 5) < 1e-6);
  assert.ok(responseAt([bell(1000, 5, 1)], 600) > responseAt([bell(1000, 5, 4)], 600));
  assert.equal(responseAt([bell(7000)], 7000), 0);
});
