import assert from 'node:assert/strict';
import { test } from 'node:test';

const sleep = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Just enough of Firefox, with the image load under the test's control.
/** Releases the pending image loads, one per Image created. @type {(() => void)[]} */
const gates = [];
/** @type {[string, any][]} */
const calls = [];
/** @param {string} name */
const record = (name) => (/** @type {any} */ details) => { calls.push([name, details]); return sleep(5); };
const brush = new Proxy({}, { get: (_, name) => name === 'getImageData' ? () => 'drawn' : () => {}, set: () => true });
Object.assign(globalThis, {
  browser: { action: Object.fromEntries(['setBadgeText', 'setBadgeBackgroundColor', 'setBadgeTextColor', 'setTitle', 'setIcon'].map((name) => [name, record(name)])) },
  document: { createElement: () => ({ getContext: () => brush }) },
  Image: class {
    onload = () => {};
    onerror = () => {};
    set src(/** @type {string} */ _) { gates.push(() => this.onload()); }
  },
  Path2D: class { constructor() {} },
});
const { show } = await import('../../src/background/toolbar.js');

const base = /** @type {any} */ ({ link: { state: 'ok', base: 'http://a/' }, waiting: { count: 0, updates: 0, items: [] }, failed: { count: 0, items: [] }, allowed: true });
const idle = { ...base, sending: [] };
const progress = { ...base, sending: [{ since: Date.now() - 5000, stage: 'upload', sent: 5, total: 10 }] };
const on = /** @type {any} */ ({ addresses: [{ base: 'http://a/' }], auto: true, token: '' });
const setIcons = () => calls.filter(([name]) => name === 'setIcon').map(([, details]) => details);

test('a slow upload in between does not stop the return to the idle icon', async () => {
  // Idle with auto on: the plain icon file is applied.
  await show(idle, on, false);
  assert.deepEqual(setIcons(), [{ path: '/icons/madeleine.svg' }]);
  // A slow upload starts and awaits its image.
  const upload = show(progress, on, false);
  await sleep(0);
  // The idle state comes back before the image resolves; its setIcon starts at once.
  const back = show(idle, on, false);
  // The image resolves while that setIcon is still in flight: the superseded upload must
  // not install its progress bar.
  gates.shift()?.();
  await back;
  await upload;
  assert.deepEqual(setIcons(), [{ path: '/icons/madeleine.svg' }, { path: '/icons/madeleine.svg' }]);
  assert.ok(setIcons().every((details) => !('imageData' in details)), 'no progress bar was installed');
  // The applied idle icon is not drawn again.
  await show(idle, on, false);
  assert.equal(setIcons().length, 2);
});
