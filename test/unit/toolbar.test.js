import assert from 'node:assert/strict';
import { test } from 'node:test';

const sleep = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Just enough of Firefox to see what ends up on the button.
/** @type {[string, any][]} */
const calls = [];
const slowly = (/** @type {string} */ name) => (/** @type {any} */ details) => { calls.push([name, details]); return sleep(30); };
const brush = new Proxy({}, { get: (_, name) => name === 'getImageData' ? () => 'drawn' : () => {}, set: () => true });
Object.assign(globalThis, {
  browser: { action: Object.fromEntries(['setBadgeText', 'setBadgeBackgroundColor', 'setBadgeTextColor', 'setTitle', 'setIcon'].map((name) => [name, slowly(name)])) },
  document: { createElement: () => ({ getContext: () => brush }) },
  Image: class { onload = () => {}; set src(/** @type {string} */ _) { setTimeout(() => this.onload(), 60); } },
});
const { show } = await import('../../src/background/toolbar.js');

const settings = /** @type {any} */ ({ addresses: [{ base: 'http://a/' }], auto: true, token: '' });
/** @returns {any} */
const status = (more = {}) => ({ link: { state: 'ok', base: 'http://a/' }, sending: [], waiting: { count: 0, updates: 0, items: [] }, failed: { count: 0, items: [] }, allowed: true, ...more });
const last = (/** @type {string} */ name) => calls.findLast(([called]) => called === name)?.[1];

test('the button ends up with the latest, however long Firefox takes', async () => {
  const failed = { count: 1, items: [] };
  // Two pages have failed. One of them is being uploaded once more and arrives a moment later.
  void show(status({ failed: { count: 2, items: [] }, sending: [{ since: Date.now() - 5000, stage: 'upload', sent: 5, total: 10 }] }), settings, false);
  await sleep(40);
  void show(status({ failed }), settings, false);
  await sleep(400);
  assert.deepEqual([last('setIcon'), last('setBadgeText')], [{ path: '/icons/madeleine.svg' }, { text: '1' }]);
  // It still shows a bar while something is uploaded.
  void show(status({ failed, sending: [{ since: Date.now() - 5000, stage: 'upload', sent: 5, total: 10 }] }), settings, false);
  await sleep(100);
  assert.deepEqual(last('setIcon'), { imageData: { 32: 'drawn' } });
});
