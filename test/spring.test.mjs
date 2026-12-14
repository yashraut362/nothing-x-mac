import assert from 'node:assert/strict';
import test from 'node:test';
import { createSpring } from '../web/ui/spring.js';
import { islandSize, springFor, SPRINGS } from '../web/ui/island.js';

const compact = { width: 277, height: 32 };
const open = { width: 492, height: 360 };

test('an interrupted expansion reverses from where it is, keeping its momentum', () => {
  const spring = createSpring(compact);
  spring.retarget(open, SPRINGS.open);
  spring.step(0.08);
  const mid = spring.value;
  assert.ok(mid.height > compact.height && mid.height < open.height);

  spring.retarget(compact, SPRINGS.close);
  assert.deepEqual(spring.value, mid);
  spring.step(0.008);
  assert.ok(spring.value.height > mid.height, 'still travelling outward on the first frame');
  for (let i = 0; i < 200 && !spring.step(1 / 60); i++);
  assert.deepEqual(spring.value, compact);
  assert.ok(spring.settled);
});

test('a dropped frame keeps the same trajectory', () => {
  const one = createSpring(compact);
  const two = createSpring(compact);
  one.retarget(open, SPRINGS.open);
  two.retarget(open, SPRINGS.open);
  one.step(0.1);
  two.step(0.03);
  two.step(0.07);
  assert.ok(Math.abs(one.value.height - two.value.height) < 1e-6);
  assert.ok(Math.abs(one.value.width - two.value.width) < 1e-6);
});

test('opening overshoots a little; closing never dips past the notch', () => {
  const opening = createSpring(compact);
  opening.retarget(open, SPRINGS.open);
  let peak = 0;
  for (let i = 0; i < 120; i++) { opening.step(1 / 60); peak = Math.max(peak, opening.value.height); }
  assert.ok(peak > open.height && peak < open.height * 1.05);

  const closing = createSpring(open);
  closing.retarget(compact, SPRINGS.close);
  let low = Infinity;
  for (let i = 0; i < 120; i++) { closing.step(1 / 60); low = Math.min(low, closing.value.height); }
  assert.ok(low >= compact.height);
});

test('the island sizes itself from the mode and the panel body', () => {
  const view = { headerHeight: 32, compactWidth: 277, panelWidth: 492, panelMaxHeight: 400 };
  const body = { full: 520, preview: 110 };
  assert.deepEqual(islandSize({ ...view, mode: 'compact' }, body), compact);
  assert.deepEqual(islandSize({ ...view, mode: 'preview' }, body), { width: 492, height: 142 });
  assert.deepEqual(islandSize({ ...view, mode: 'expanded' }, body), { width: 492, height: 432 });
  assert.equal(springFor('compact', 'preview'), SPRINGS.open);
  assert.equal(springFor('preview', 'expanded'), SPRINGS.resize);
  assert.equal(springFor('expanded', 'compact'), SPRINGS.close);
});
