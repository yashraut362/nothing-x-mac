// Optional Playwright regression. Run with node test/pro-editor.browser.cjs.
// The real renderer, device state and frame parser run against a simulated
// Tauri transport. No Bluetooth connection or persistent storage is used.
const { webkit } = require('playwright');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

test('Pro EQ keeps drafts across Flat, waits for both readbacks and isolates standard presets', async t => {
  const browser = await webkit.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 420, height: 570 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'http://localhost') return route.abort();
    return route.fulfill({ path: path.join(__dirname, '../web', url.pathname) });
  });
  await page.addInitScript(() => {
    const listeners = {};
    window.writes = [];
    window.__TAURI__ = {
      event: { listen: async (name, callback) => { listeners[name] = callback; } },
      core: { invoke: async (command, args) => {
        switch (command) {
          case 'init': return { accent: '#007aff', symbols: {},
            platform: 'macos', appName: 'Nothing X Mac', appVersion: '0.3.0' };
          case 'bridge_connection': return { name: 'Headphone (1) Pro', address: 'A' };
          case 'update_status': return { status: 'upToDate' };
          case 'bridge_write': return window.transport(args.hex);
          case 'read_eq_presets': return { version: 1, presets: [
            { id: 'one', name: 'Bass', gains: { bass: 2, mid: 0, treble: 0 } },
          ] };
          case 'set_height': window.wide = args.wide; break;
        }
      } },
    };
    window.emit = payload => listeners['bridge:message']({ payload });
    // Queue calls until the page has loaded the protocol module.
    window.queued = [];
    window.transport = hex => window.queued.push(hex);
  });
  await page.goto('http://localhost/index.html');
  await page.waitForFunction(() => window.wide === false);
  await page.evaluate(async () => {
    const { encodeFrame, FrameParser } = await import('./core/protocol.js');
    const curve = hz => {
      const bytes = new Uint8Array(19);
      const view = new DataView(bytes.buffer);
      bytes[1] = bytes[6] = 1;
      view.setFloat32(11, hz, true);
      view.setFloat32(15, 1, true);
      return bytes;
    };
    const replies = new Map([
      [0xc068, [0]], [0xc042, new TextEncoder().encode('1.0.1.58')], [0xc01f, [0]],
      [0xc04c, [1]], [0xc06c, [1]], [0xc04d, curve(500)], [0xc06d, curve(8000)],
    ]);
    const setters = new Map([[0xf050, 0xc04d], [0xf06d, 0xc06d], [0xf04f, 0xc04c], [0xf010, 0xc01f]]);
    window.report = cmd => {
      const frame = encodeFrame(cmd - 0x8000, replies.get(cmd));
      window.emit({ type: 'data', hex: Array.from(frame, b => b.toString(16).padStart(2, '0')).join('') });
    };
    window.flat = on => { replies.set(0xc068, [Number(on)]); window.report(0xc068); };
    window.transport = hex => {
      const bytes = Uint8Array.from(hex.match(/../g), b => parseInt(b, 16));
      const [{ command, payload }] = new FrameParser().push(bytes);
      if (command >= 0xf000) window.writes.push(command);
      if (setters.has(command)) replies.set(setters.get(command), payload);
      if (replies.has(command) && !(window.holdPrecision && command === 0xc06d)) {
        queueMicrotask(() => window.report(command));
      }
    };
    window.queued.forEach(window.transport);
    window.flat(false);
  });

  await page.click('#equalizer');
  const gain = page.locator('#main-bands [data-field="gain"]');
  await gain.fill('7');
  assert.equal(await gain.getAttribute('aria-invalid'), 'true');
  assert.ok(await page.isDisabled('#eq-apply'));
  await gain.fill('2');
  await page.click('#pro-library summary');
  await page.fill('#eq-name', 'Test draft');
  await page.click('#save-draft');
  await page.click('#eq-revert');
  assert.equal(await gain.inputValue(), '0');
  await page.click('#preset-load');
  await page.evaluate(() => window.flat(true));
  assert.ok(await page.isDisabled('#equalizer'));
  await page.evaluate(() => window.flat(false));
  await page.click('#equalizer');
  await page.waitForFunction(() => window.wide);
  assert.equal(await gain.inputValue(), '2');
  assert.deepEqual(await page.evaluate(() => window.writes), []);
  await page.evaluate(() => { window.holdPrecision = true; });
  await page.click('#eq-apply');
  assert.match(await page.textContent('#pro-eq-status'), /Waiting/);
  assert.ok(await page.isDisabled('#eq-apply'));
  await page.evaluate(() => { window.holdPrecision = false; window.report(0xc06d); });
  assert.match(await page.textContent('#pro-eq-status'), /confirmed/);
  await page.click('#advanced-toggle');
  await page.waitForFunction(() => !window.wide);
  assert.ok(await page.isHidden('#pro-library'));
  await page.selectOption('#eq-saved-select', 'one');
  await page.waitForFunction(() => window.writes.includes(0xf041));
  assert.deepEqual(await page.evaluate(() => window.writes), [0xf050, 0xf06d, 0xf04f, 0xf010, 0xf041]);
  assert.deepEqual(errors, []);
});
