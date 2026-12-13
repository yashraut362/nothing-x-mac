import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeProNoiseMode } from '../web/core/commands.js';
import { capabilitiesForName } from '../web/core/models.js';

// 0x401e payloads the CMF Buds 2a sent on Dec 13, 2026 (bluetooth.log).
test('CMF Buds 2a noise reports are records and decode to the real mode', () => {
  assert.equal(capabilitiesForName('CMF Buds 2a').noiseRecords, true);
  assert.deepEqual(decodeProNoiseMode([2, 1, 0, 1, 1, 0]), { mode: 'anc', strength: 'high' });
  assert.equal(decodeProNoiseMode([2, 1, 0, 1, 7, 0]).mode, 'transparency');
  assert.equal(decodeProNoiseMode([2, 1, 0, 1, 5, 0]).mode, 'off');
  // 0xe003 notification
  assert.equal(decodeProNoiseMode([1, 1, 0]).mode, 'anc');
});

test('other single-value models keep the old decoding', () => {
  assert.equal(capabilitiesForName('CMF Buds').noiseRecords, false);
});
