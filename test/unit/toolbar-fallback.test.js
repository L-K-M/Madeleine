import assert from 'node:assert/strict';
import { test } from 'node:test';

const sleep = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Just enough of Firefox, with failures that can be switched on and off per phase.
let imageFails = true;
let iconFileFails = true;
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
    set src(/** @type {string} */ _) { setTimeout(() => (imageFails ? this.onerror(new Error('gone')) : this.onload()), 5); }
  },
  Path2D: class { constructor() {} },
});
/** Anything that escapes show(), which main.js calls without awaiting it. @type {string[]} */
const escaped = [];
process.on('unhandledRejection', (error) => escaped.push(String(error)));
const { show } = await import('../../src/background/toolbar.js');

const settings = /** @type {any} */ ({ addresses: [{ base: 'http://a/' }], auto: false, token: '' });
const idle = /** @type {any} */ ({ link: { state: 'ok', base: 'http://a/' }, sending: [], waiting: { count: 0, updates: 0, items: [] }, failed: { count: 0, items: [] }, allowed: true });
const setIcons = () => calls.filter(([name]) => name === 'setIcon').map(([, details]) => details);

test('a refused setIcon neither escapes nor blocks recovery', async () => {
  // The icon cannot be decoded, and even the fallback file is refused.
  await show(idle, settings, false);
  assert.deepEqual(setIcons(), [{ path: '/icons/madeleine.svg' }]);
  assert.deepEqual(escaped, [], 'nothing escaped show()');
  // The same call again, with a healthy image and a working setIcon: the icon is restored.
  imageFails = false;
  iconFileFails = false;
  await show(idle, settings, false);
  assert.deepEqual(setIcons(), [{ path: '/icons/madeleine.svg' }, { imageData: { 32: 'drawn' } }]);
  // Once it took, an identical call does not draw or set again.
  await show(idle, settings, false);
  assert.deepEqual(setIcons(), [{ path: '/icons/madeleine.svg' }, { imageData: { 32: 'drawn' } }]);
  assert.deepEqual(escaped, []);
});
