import assert from 'node:assert/strict';
import { test } from 'node:test';

const sleep = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Just enough of Firefox, with the image load and setIcon under the test's control.
let iconFileFails = true;
/** Releases the pending image loads, one per Image created. @type {(() => void)[]} */
const gates = [];
/** @type {[string, any][]} */
const calls = [];
/** @param {string} name */
const record = (name) => (/** @type {any} */ details) => {
  calls.push([name, details]);
  if (name === 'setIcon' && iconFileFails) return Promise.reject(new Error('the icon file is unavailable'));
  return sleep(5);
};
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
/** Anything that escapes show(), which main.js calls without awaiting it. @type {string[]} */
const escaped = [];
process.on('unhandledRejection', (error) => escaped.push(String(error)));
const { show } = await import('../../src/background/toolbar.js');

const base = /** @type {any} */ ({ link: { state: 'ok', base: 'http://a/' }, waiting: { count: 0, updates: 0, items: [] }, failed: { count: 0, items: [] }, allowed: true });
const progress = { ...base, sending: [{ since: Date.now() - 5000, stage: 'upload', sent: 5, total: 10 }] };
const idle = { ...base, sending: [] };
const on = /** @type {any} */ ({ addresses: [{ base: 'http://a/' }], auto: true, token: '' });
const off = { ...on, auto: false };
const setIcons = () => calls.filter(([name]) => name === 'setIcon').map(([, details]) => details);

test('an overlapped draw whose setIcon is refused does not block the superseded one', async () => {
  // A progress draw A starts and awaits its image.
  const a = show(progress, on, false);
  await sleep(0);
  // A dimmed idle draw B starts while A still awaits the same image.
  const b = show(idle, off, false);
  await sleep(0);
  // The shared image resolves. B is the newer request, so A leaves the icon to it.
  gates.shift()?.();
  await a;
  await b;
  // B's setIcon was refused: one attempt (B) is recorded, and nothing escaped show().
  assert.equal(setIcons().length, 1);
  assert.deepEqual(escaped, []);
  // The superseded progress draw recovers on the next call: B, then a successful A.
  iconFileFails = false;
  await show(progress, on, false);
  assert.equal(setIcons().length, 2);
  // Once A took, an identical call doesn't set the icon again.
  await show(progress, on, false);
  assert.equal(setIcons().length, 2);
  assert.deepEqual(escaped, []);
});
