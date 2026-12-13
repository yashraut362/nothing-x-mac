import test from 'node:test';
import assert from 'node:assert/strict';
import { DualConnection, initialDualState } from '../web/core/dual-connection.js';

// Real 0x4028 frames captured from bluetooth.log on Dec 13, 2026 (header and CRC stripped).
const hex = (h) => h.match(/../g).map((b) => parseInt(b, 16));
const frame = (h) => { const b = hex(h); return { command: 0x4028, payload: b.slice(8, -2) }; };
const BUDS_2A_PAGE_0 = frame('556001284029001603000211c86e086681030c484f4d455f4c4150544f503200b4695fbaa16e0a54434c20464c495020322a37');
const BUDS_2A_PAGE_2 = frame('556001284014001703020100f0357581694809475754433131362d320474');
const HEADPHONE_PRO_PAGE_0 = frame('55600128403c000a01000311038166086ec80c484f4d455f4c4150544f5032002d285e49dc5c0b4d6574616c277320413136006ea1ba5f69b40a54434c20464c495020325fec');

function harness() {
  const sent = [];
  let dual = initialDualState();
  const d = new DualConnection({
    send: (command, payload) => sent.push([command, ...(payload ?? [])]),
    patch: (p) => { dual = { ...dual, ...p }; },
    capabilities: () => ({ dualConnection: true }),
    state: () => dual,
  });
  return { d, sent, devices: () => dual.devices };
}

test('CMF Buds 2a: stops after the last page instead of asking past the end', () => {
  const { d, sent, devices } = harness();
  d.refreshList();
  d.handle(BUDS_2A_PAGE_0);
  d.handle(BUDS_2A_PAGE_2);
  assert.deepEqual(sent, [[0xc028, 0], [0xc028, 2]]);
  assert.equal(devices().length, 3);
});

test('CMF Headphone Pro: whole list on page 0, no extra request', () => {
  const { d, sent, devices } = harness();
  d.refreshList();
  d.handle(HEADPHONE_PRO_PAGE_0);
  assert.deepEqual(sent, [[0xc028, 0]]);
  assert.equal(devices().length, 3);
});
