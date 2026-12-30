import assert from 'node:assert/strict';
import { test } from 'node:test';

const sleep = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A canvas that records every operation, so each snapshot can be inspected.
/** @returns {any} */
function makeBrush() {
  const ops = /** @type {string[]} */ ([]);
  let alpha = 1;
  return {
    ops,
    get globalAlpha() { return alpha; },
    set globalAlpha(v) { alpha = v; },
    clearRect() { ops.length = 0; },
    drawImage() { ops.push(`image@${alpha}`); },
    fill() { ops.push(`fill@${alpha}`); },
    stroke() { ops.push(`stroke@${alpha}`); },
    beginPath() {},
    arc() {},
    roundRect() {},
    getImageData() { return [...ops]; },
  };
}

// Just enough of Firefox to see what ends up on the button.
/** @type {[string, any][]} */
const calls = [];
const slowly = (/** @type {string} */ name) => (/** @type {any} */ details) => { calls.push([name, details]); return sleep(10); };
const brush = makeBrush();
/** Controls when the shell image finishes loading. */
let releaseImage = () => {};
Object.assign(globalThis, {
  browser: { action: Object.fromEntries(['setBadgeText', 'setBadgeBackgroundColor', 'setBadgeTextColor', 'setTitle', 'setIcon'].map((name) => [name, slowly(name)])) },
  document: { createElement: () => ({ getContext: () => brush }) },
  Image: class {
    onload = () => {};
    set src(/** @type {string} */ _) { releaseImage = () => this.onload(); }
  },
  Path2D: class { constructor(/** @type {string} */ _) {} },
});
const { show, answer } = await import('../../src/background/toolbar.js');

const settings = /** @type {any} */ ({ addresses: [{ base: 'http://a/' }], auto: true, token: '' });
/** @returns {any} */
const status = (more = {}) => ({ link: { state: 'ok', base: 'http://a/' }, sending: [], waiting: { count: 0, updates: 0, items: [] }, failed: { count: 0, items: [] }, allowed: true, ...more });
const last = (/** @type {string} */ name) => calls.findLast(([called]) => called === name)?.[1];

test('overlapping draws with an unresolved image leave a clean final snapshot', async () => {
  // A slow upload (progress bar, full alpha) and an idle dimmed view, started before the
  // shell image has loaded. Both draws must not interleave on the shared canvas.
  const sending = [{ since: Date.now() - 5000, stage: 'upload', sent: 5, total: 10 }];
  void show(status({ sending }), settings, false);
  await sleep(5);
  const dimmed = { ...settings, auto: false };
  void show(status({}), dimmed, false);
  await sleep(5);
  // The image arrives; both draws resume and must each produce their own clean snapshot.
  releaseImage();
  await sleep(50);

  const icon = last('setIcon');
  assert.ok(icon?.imageData, 'expected a drawn icon, not the SVG path');
  const ops = icon.imageData[32];
  // The final icon is the dimmed idle one: image at 0.45 alpha, no progress fills.
  assert.deepEqual(ops, ['image@0.45']);
});

test('successive completed updates reuse the canvas without leftover marks', async () => {
  calls.length = 0;
  // A manual save shows a tick, then the queue clears back to the plain SVG.
  answer(true);
  void show(status({}), settings, false);
  await sleep(50);
  let ops = last('setIcon')?.imageData?.[32];
  assert.ok(ops.includes('fill@1'), `expected a tick fill, got ${JSON.stringify(ops)}`);
  // Once the mark expires the icon returns to the plain SVG path.
  await sleep(2600);
  void show(status({}), settings, false);
  await sleep(50);
  assert.deepEqual(last('setIcon'), { path: '/icons/madeleine.svg' });
});
