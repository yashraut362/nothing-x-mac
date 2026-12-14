import assert from 'node:assert/strict';
import test from 'node:test';
import { Command, Response } from '../web/core/commands.js';
import { Gestures, initialGestureState } from '../web/core/gestures.js';
import { capabilitiesForName } from '../web/core/models.js';

test('Buds Pro 2 keeps Smart Dial media and call actions separate', (t) => {
  const commands = [];
  let state = initialGestureState();
  const gestures = new Gestures({
    send: (command, payload) => commands.push([command, payload]),
    patch: (partial) => { state = { ...state, ...partial }; },
    capabilities: () => capabilitiesForName('CMF Buds Pro 2'),
    state: () => state,
  });
  t.after(() => gestures.reset());

  gestures.setAction('case', 'rotate', 23);
  assert.deepEqual(commands, []);

  gestures.handle({
    command: Response.GESTURES[0],
    payload: Uint8Array.from([4, 4, 1, 2, 2, 4, 9, 2, 3, 4, 1, 7, 22, 4, 1, 10, 23]),
  });
  assert.deepEqual(state.case, { doublePress: 2, answer: 3, pressHold: 22, rotate: 23 });

  gestures.setAction('case', 'answer', 25);
  gestures.setNoiseCycle('case', 'pressHold', { anc: true, transparency: true, off: true });
  assert.deepEqual(commands, [
    [Command.SET_GESTURE, [1, 4, 9, 2, 25]],
    [Command.SET_GESTURE, [1, 4, 1, 7, 10]],
  ]);
  assert.deepEqual(capabilitiesForName('CMF Buds 2').gestures.caseSlots, []);
});
