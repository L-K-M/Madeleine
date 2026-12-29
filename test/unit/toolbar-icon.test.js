import assert from 'node:assert/strict';
import { test } from 'node:test';

const sleep = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Just enough of Firefox to see what ends up on the button. Here the icon cannot be read.
/** @type {[string, any][]} */
const calls = [];
const slowly = (/** @type {string} */ name) => (/** @type {any} */ details) => { calls.push([name, details]); return sleep(30); };
const brush = new Proxy({}, { get: (_, name) => name === 'getImageData' ? () => 'drawn' : () => {}, set: () => true });
Object.assign(globalThis, {
  browser: { action: Object.fromEntries(['setBadgeText', 'setBadgeBackgroundColor', 'setBadgeTextColor', 'setTitle', 'setIcon'].map((name) => [name, slowly(name)])) },
  document: { createElement: () => ({ getContext: () => brush }) },
  Image: class {
    onload = () => {};
    onerror = () => {};
    set src(/** @type {string} */ _) { setTimeout(() => this.onerror(new Error('gone')), 5); }
  },
  Path2D: class { constructor() {} },
});
const { show, answer } = await import('../../src/background/toolbar.js');

const settings = /** @type {any} */ ({ addresses: [{ base: 'http://a/' }], auto: true, token: '' });
/** @returns {any} */
const status = (more = {}) => ({ link: { state: 'ok', base: 'http://a/' }, sending: [], waiting: { count: 0, updates: 0, items: [] }, failed: { count: 0, items: [] }, allowed: true, ...more });
const last = (/** @type {string} */ name) => calls.findLast(([called]) => called === name)?.[1];

test('an icon that cannot be read does not stop the button', async () => {
  // Dimmed and idle: nothing would be drawn without the icon, so the icon file is used.
  await show(status(), { ...settings, auto: false }, false);
  assert.deepEqual(last('setIcon'), { path: '/icons/madeleine.svg' });
  // Uploading: the progress bar is still drawn, and the failure is not remembered.
  await show(status({ sending: [{ since: Date.now() - 5000, stage: 'upload', sent: 5, total: 10 }] }), settings, false);
  assert.deepEqual(last('setIcon'), { imageData: { 32: 'drawn' } });
  await show(status({ sending: [{ since: Date.now() - 5000, stage: 'upload', sent: 8, total: 10 }] }), settings, false);
  assert.deepEqual(last('setIcon'), { imageData: { 32: 'drawn' } });
  // The tick for a page saved by hand is drawn as well.
  answer(true);
  await show(status({ sending: [{ since: Date.now() - 5000, stage: 'upload', sent: 8, total: 10 }] }), settings, false);
  assert.deepEqual(last('setIcon'), { imageData: { 32: 'drawn' } });
});
