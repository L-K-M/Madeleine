import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

const sleep = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));
const never = () => new Promise(() => {});
const ICON = 'data:image/png;base64,AAAA';
const OTHER = 'data:image/png;base64,BBBB';

// A Firefox that takes its time to answer, or doesn't answer any more because it's quitting.
let firefox = { set: async () => {}, tab: async () => /** @type {any} */ ({ url: 'http://x/', favIconUrl: OTHER }) };
const area = { get: async () => ({}), set: () => firefox.set() };
Object.assign(globalThis, {
  browser: { storage: { local: area, session: area }, tabs: { get: () => firefox.tab() } },
  // There's no `DOMParser` here. A page that can't be cleaned up is taken as it is.
  reportError: () => {},
});
/** @type {any} */ (Uint8Array.prototype).toBase64 ??= function toBase64() { return Buffer.from(this).toString('base64'); };
const { taken } = await import('../../src/background/capture.js');
const { loaded, state } = await import('../../src/background/state.js');
await loaded;
state.settings.addresses = [{ base: 'http://nogon/' }];

/** @type {{ html: string, favicon?: string }[]} */
let kept = [];
const queue = /** @type {any} */ ({ sending: new Map(), find: () => {}, onItsWay: () => {}, add: async (/** @type {any} */ _, /** @type {Uint8Array} */ content) => { kept.push(JSON.parse(new TextDecoder().decode(content))); } });
const page = { url: 'http://x/', key: 'http://x/', title: 'X', status: 200, html: 'Words', asked: false };

beforeEach(() => { kept = []; });

/** How long it takes a page to get to disk while it's being left, in ms. @param {{ icon?: string }} [more] */
async function leaves(more) {
  kept = [];
  const start = performance.now();
  void taken(queue, { ...page, ...more, leaving: true }, 1);
  while (!kept.length && performance.now() - start < 5000) await sleep(1);
  return performance.now() - start;
}

test('a page that is being left gets to disk even if Firefox does not answer any more', async () => {
  firefox = { set: never, tab: never };
  await leaves({ icon: ICON });
  assert.deepEqual(kept, [{ html: 'Words', favicon: ICON }]);
  // One that has never been saved brings no icon along. It's better off without one than lost.
  const times = [];
  for (let i = 0; i < 5; i++) times.push(await leaves());
  assert.deepEqual(kept, [{ html: 'Words' }]);
  // There are about 170 ms left when Firefox quits. This computer may be busy, so the best of them counts.
  assert.ok(Math.min(...times) < 90, `${times.map(Math.round)} ms`);
});

test('while it is left, too, a page gets its icon if Firefox answers', async () => {
  firefox = { set: never, tab: async () => { await sleep(5); return { url: 'http://x/', favIconUrl: OTHER }; } };
  await leaves();
  assert.deepEqual(kept, [{ html: 'Words', favicon: OTHER }]);
});

test('for a page that stays, there is time to ask for its icon', async () => {
  firefox = { set: async () => {}, tab: async () => { await sleep(300); return { url: 'http://x/', favIconUrl: OTHER }; } };
  await taken(queue, { ...page, icon: ICON }, 1);
  assert.deepEqual(kept, [{ html: 'Words', favicon: OTHER }]);
  // If its tab shows something else by then, that's not its icon.
  firefox.tab = async () => ({ url: 'http://y/', favIconUrl: OTHER });
  await taken(queue, { ...page, icon: ICON }, 1);
  assert.deepEqual(kept.slice(1), [{ html: 'Words', favicon: ICON }]);
});
