import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { Queue } from '../../src/background/queue.js';
import { isUpdate } from '../../src/lib/versions.js';

const bytes = (/** @type {string} */ text) => new TextEncoder().encode(text);
const text = (/** @type {Uint8Array} */ data) => new TextDecoder().decode(data);
const flush = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };

/** Time that only moves when told to. @param {number} ms @param {number} [step] */
async function pass(ms, step = Math.min(ms, 500)) {
  await flush();
  for (let left = ms; left > 0; left -= step) {
    mock.timers.tick(Math.min(step, left));
    await flush();
  }
}

let ids = 0;
/** @returns {any} */
const page = (/** @type {string} */ url, more = {}) => ({
  id: `i${++ids}`, kind: 'page', url, title: url, added: Date.now(), at: Date.now(), manual: false,
  hash: '', length: 10, size: 10, stored: 0, level: 0, tries: 0, next: 0, failed: false, ...more,
});

/** A disk, a server and an alarm clock that do what the test says. */
function setup(more = {}) {
  const disk = new Map();
  /** @type {any} */
  const world = {
    disk,
    /** Delivered content by address, and every attempt. */
    got: new Map(), attempts: [],
    /** What the server does with an item, and with the question whether it's there. */
    answer: () => ({ ok: true, status: 201 }),
    alive: () => ({ ok: true, status: 200, base: 'http://a/' }),
    probes: 0, busiest: 0, busy: new Set(), twice: false, outcomes: [],
    /** Which version of each address the server has confirmed. */
    confirmed: new Map(),
    /** Told what a rule keeps out for good. */
    ruledOut: () => {},
    /** Entries on disk that describe something else than the content next to them. */
    mixedUp: 0,
    alarm: undefined,
  };
  const describes = (/** @type {any} */ { at, level }) => `${at} ${level}`;
  world.outside = {
    store: {
      items: async () => [...disk.values()].map((e) => structuredClone(e.item)),
      add: async (/** @type {any} */ item, /** @type {any} */ content, /** @type {() => boolean} */ wanted) => {
        await null;
        if (wanted()) disk.set(item.id, { item: structuredClone({ ...item, stored: content.length }), content, of: describes(item) });
        return content.length;
      },
      update: async (/** @type {any[]} */ items, /** @type {(item: any) => boolean} */ wanted) => {
        for (const item of items.filter(wanted)) {
          const entry = disk.get(item.id);
          if (entry?.of !== describes(item)) world.mixedUp++;
          else entry.item = structuredClone(item);
        }
      },
      content: async (/** @type {string} */ id) => disk.get(id)?.content,
      remove: async (/** @type {string[]} */ gone) => { for (const id of gone) disk.delete(id); },
    },
    deliver: async (/** @type {any} */ item, /** @type {any} */ content, /** @type {any} */ how) => {
      if (how.signal.aborted) return { ok: false, code: 'broken', status: 0 };
      if (world.busy.has(item.url)) world.twice = true;
      world.busy.add(item.url);
      world.busiest = Math.max(world.busiest, world.busy.size);
      world.attempts.push(item.url);
      const cancelled = new Promise((resolve) => how.signal.addEventListener('abort', () => resolve({ ok: false, code: 'broken', status: 0 })));
      const result = await Promise.race([cancelled, world.answer(item, text(content), how)]);
      world.busy.delete(item.url);
      // Without a label, Nogon keeps the one it has.
      if (result.ok) world.got.set(item.url, { item: structuredClone(item), content: text(content), base: how.base, label: item.label ?? world.got.get(item.url)?.label });
      return result;
    },
    probe: async (/** @type {string} */ base) => { world.probes++; return world.alive(base); },
    shrink: async (/** @type {any} */ _, /** @type {any} */ content, /** @type {number} */ level) => bytes(level === 1 ? text(content).slice(0, 6) : text(content).slice(0, 3)),
    wakeAt: (/** @type {number | null} */ at) => {
      clearTimeout(world.alarm);
      world.wakes = (world.wakes ?? 0) + 1;
      world.at = at;
      if (at !== null) world.alarm = setTimeout(() => world.queue.pump(), Math.max(0, at - Date.now()));
    },
    changed: () => {},
    settled: (/** @type {any} */ outcome, /** @type {any} */ item) => {
      world.outcomes.push(outcome);
      if (!outcome.code) world.confirmed.set(item.url, item.at);
      if (outcome.code === 'rule') world.ruledOut(item);
    },
    newest: (/** @type {any} */ item) => world.confirmed.get(item.url),
    random: () => 0.5,
    ...more,
  };
  world.queue = new Queue(world.outside);
  /**
   * The background was stopped and starts again: only the disk is left, and what the outside kept. If Firefox itself was
   * closed, the outside has nothing left either.
   */
  world.restart = async (/** @type {boolean} */ onlyBackground) => {
    clearTimeout(world.alarm);
    const link = onlyBackground ? structuredClone(world.queue.link) : undefined;
    const gone = onlyBackground ? [...world.queue.gone] : [];
    if (!onlyBackground) world.confirmed.clear();
    for (const { abort } of world.queue.sending.values()) abort.abort();
    const never = () => new Promise(() => {});
    world.queue.out = { ...world.queue.out, wakeAt() {}, settled() {}, deliver: never, probe: never, store: { ...world.outside.store, add: never, update: never, remove: never } };
    await flush();
    world.busy.clear();
    world.queue = new Queue(world.outside);
    await world.queue.start('http://a/', link, gone);
  };
  return world;
}
const down = (/** @type {string} */ code) => ({ ok: false, code, status: 0, base: 'http://a/' });
/** @param {number} ms @param {any} [value] @returns {Promise<any>} */
const later = (ms, value) => new Promise((resolve) => setTimeout(() => resolve(value), ms));

const HOME = 'http://home/';
const AWAY = 'http://away/';
/** A server with two addresses, the first of which is preferred. `ways` lead to it right now, everywhere else is silence. */
function roaming() {
  const w = setup({ several: () => true });
  w.ways = [HOME, AWAY];
  w.alive = (/** @type {string} */ base) => {
    const way = [HOME, AWAY].find((at) => w.ways.includes(at) && (!base || base === at));
    return way ? later(20, { ok: true, status: 200, base: way }) : later(8000, { ...down('timeout'), base: base ?? HOME });
  };
  /** What becomes of a page where there's silence. */
  w.vanish = (/** @type {any} */ how) => how.onProgress(10, 10, 'answer');
  w.answer = (/** @type {any} */ _, /** @type {any} */ __, /** @type {any} */ how) => {
    if (w.ways.includes(how.base)) return { ok: true, status: 201 };
    w.vanish(how);
    return new Promise(() => {});
  };
  /** Hands over a page and tells which way it had gone by then. */
  w.saves = async (/** @type {string} */ url, /** @type {number} */ ms, more = {}) => {
    await w.queue.add(page(url, more), bytes('p'));
    await pass(ms, 10);
    return w.got.get(url)?.base;
  };
  return w;
}

beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_700_000_000_000 }));
// What's still under way must not go on with the real clock. That would never end.
afterEach(async () => { await flush(); mock.timers.reset(); });

test('a page is stored before it is sent and forgotten once it arrived', async () => {
  const w = setup();
  await w.queue.start('http://a/');
  w.answer = () => { w.storedWhenSent = w.disk.size; return { ok: true, status: 201 }; };
  await w.queue.add(page('http://x/'), bytes('hello'));
  await flush();
  assert.equal(w.storedWhenSent, 1);
  assert.equal(w.got.get('http://x/').content, 'hello');
  assert.equal(w.disk.size, 0);
  assert.equal(w.queue.items.size, 0);
  assert.equal(w.outcomes[0].code, undefined);
});

test('nothing is lost while the server is away, and all of it goes out once it is back', async () => {
  const w = setup();
  await w.queue.start('http://a/');
  w.answer = () => down('refused');
  w.alive = () => down('refused');
  for (let i = 0; i < 20; i++) await w.queue.add(page(`http://x/${i}`), bytes(`page ${i}`));
  await pass(600_000);
  assert.equal(w.queue.items.size, 20);
  assert.equal(w.queue.link.state, 'down');
  assert.equal(w.queue.link.code, 'refused');
  assert.ok([...w.queue.items.values()].every((i) => i.tries === 0 && !i.failed), 'no page is blamed for the connection');
  w.answer = () => ({ ok: true, status: 201 });
  w.alive = () => ({ ok: true, status: 200, base: 'http://a/' });
  await pass(331_000);
  assert.equal(w.got.size, 20);
  assert.equal(w.disk.size, 0);
});

test('the connection is retried quickly at first, then patiently', async () => {
  const w = setup();
  await w.queue.start('http://a/');
  w.answer = w.alive = () => down('timeout');
  await w.queue.add(page('http://x/'), bytes('x'));
  await flush();
  const waits = [];
  for (let i = 0; i < 9; i++) {
    waits.push(Math.round((w.queue.link.next - Date.now()) / 1000));
    await pass(w.queue.link.next - Date.now(), 1000);
  }
  assert.deepEqual(waits, [5, 10, 20, 40, 60, 120, 300, 300, 300]);
  assert.equal(w.attempts.length, 1, 'only the question is repeated, not the upload');
});

test('a new page asks the server again instead of waiting for the next attempt', async () => {
  const w = setup();
  await w.queue.start('http://a/');
  w.answer = w.alive = () => down('refused');
  await w.queue.add(page('http://x/1'), bytes('1'));
  await pass(200_000, 1000);
  w.answer = () => ({ ok: true, status: 201 });
  w.alive = () => ({ ok: true, status: 200, base: 'http://a/' });
  assert.ok(w.queue.link.next - Date.now() > 20_000);
  await w.queue.add(page('http://x/2'), bytes('2'));
  await flush();
  assert.equal(w.got.size, 2);
});

test('a page asked for by hand is tried at once, even if the server was away a moment ago', async () => {
  const w = setup();
  await w.queue.start('http://a/');
  w.answer = () => down('refused');
  w.alive = () => down('refused');
  await w.queue.add(page('http://x/1'), bytes('p'));
  await pass(1000);
  assert.equal(w.queue.link.state, 'down');
  Object.assign(w, { answer: () => ({ ok: true, status: 201 }), alive: () => ({ ok: true, status: 200, base: 'http://a/' }) });
  await w.queue.add(page('http://x/2'), bytes('p'));
  await pass(100);
  assert.equal(w.got.size, 0, 'others wait for the next try');
  await w.queue.add(page('http://x/3', { manual: true }), bytes('p'));
  await pass(100);
  assert.equal(w.got.size, 3);
});

test('a rejected token stops everything once, without blaming pages', async () => {
  const w = setup();
  await w.queue.start('http://a/');
  w.answer = () => ({ ok: false, code: 'auth', status: 401 });
  w.alive = () => down('auth');
  for (let i = 0; i < 5; i++) await w.queue.add(page(`http://x/${i}`), bytes('p'));
  await pass(60_000);
  assert.equal(w.attempts.length, 1);
  assert.equal(w.queue.link.code, 'auth');
  w.answer = () => ({ ok: true, status: 201 });
  w.alive = () => ({ ok: true, status: 200, base: 'http://a/' });
  await w.queue.reset('http://a/');
  await pass(1000);
  assert.equal(w.got.size, 5);
});

test('a page the server refuses to take does not hold up the others', async () => {
  const w = setup();
  await w.queue.start('http://a/');
  w.answer = (/** @type {any} */ item) => item.url.endsWith('bad') ? { ok: false, code: 'server-error', status: 500, detail: 'boom' } : { ok: true, status: 201 };
  await w.queue.add(page('http://x/bad'), bytes('bad page'));
  for (let i = 0; i < 5; i++) await w.queue.add(page(`http://x/${i}`), bytes('good'));
  await pass(2000);
  assert.equal(w.got.size, 5);
  const [bad] = w.queue.items.values();
  assert.equal(bad.tries, 1);
  assert.equal(bad.code, 'server-error');
  assert.equal(w.queue.link.state, 'ok');
  // It's tried as plain text from the third attempt on, and in the end left to the user.
  await pass(8 * 3_600_000, 5000);
  assert.equal(bad.failed, true);
  assert.equal(bad.level, 2);
  assert.equal(w.attempts.filter((/** @type {string} */ u) => u.endsWith('bad')).length, 7);
  assert.equal(w.disk.size, 1, 'it is kept');
  w.answer = () => ({ ok: true, status: 201 });
  await w.queue.retry([bad.id]);
  await flush();
  assert.equal(w.got.get('http://x/bad').content, 'bad');
});

test('when page after page fails, the server is given a rest instead of burning through the queue', async () => {
  const w = setup();
  await w.queue.start('http://a/');
  w.answer = () => ({ ok: false, code: 'server-error', status: 500 });
  for (let i = 0; i < 50; i++) await w.queue.add(page(`http://x/${i}`), bytes('p'));
  await pass(3_600_000, 1000);
  assert.ok(w.attempts.length < 30, `${w.attempts.length} attempts in an hour`);
  assert.ok([...w.queue.items.values()].every((i) => !i.failed));
  assert.equal(w.queue.link.code, 'server-error');
  w.answer = () => ({ ok: true, status: 201 });
  await pass(3_600_000, 1000);
  assert.equal(w.got.size, 50);
});

test('when the server answers but no page gets through, that’s what is said', async () => {
  const w = setup();
  await w.queue.start('http://a/');
  w.answer = () => ({ ok: false, code: 'timeout', status: 0 });
  for (let i = 0; i < 5; i++) await w.queue.add(page(`http://x/${i}`), bytes('p'));
  await pass(60_000);
  assert.deepEqual([w.queue.link.state, w.queue.link.code], ['down', 'stuck']);
  assert.ok([...w.queue.items.values()].every((i) => !i.failed));
  w.answer = () => ({ ok: true, status: 201 });
  await pass(3_600_000, 1000);
  assert.deepEqual([w.got.size, w.queue.link.state], [5, 'ok']);
  // What the server says itself stands.
  w.answer = () => ({ ok: false, code: 'busy', status: 503 });
  for (let i = 5; i < 10; i++) await w.queue.add(page(`http://x/${i}`), bytes('p'));
  await pass(60_000);
  assert.deepEqual([w.queue.link.state, w.queue.link.code], ['down', 'busy']);
});

test('one bad page failing over and over is not mistaken for a broken server', async () => {
  const w = setup();
  await w.queue.start('http://a/');
  w.answer = () => ({ ok: false, code: 'server-error', status: 500 });
  await w.queue.add(page('http://x/bad'), bytes('bad page'));
  await pass(3_600_000, 1000);
  assert.notEqual(w.queue.link.state, 'down');
});

test('a page that is too large is sent smaller', async () => {
  const w = setup();
  await w.queue.start('http://a/');
  w.answer = (/** @type {any} */ _, /** @type {string} */ content) => content.length > 4 ? { ok: false, code: 'too-large', status: 413, limit: 4 } : { ok: true, status: 201 };
  await w.queue.add(page('http://x/'), bytes('a very long page'));
  await pass(100);
  assert.equal(w.got.get('http://x/').content, 'a v');
  assert.equal(w.outcomes[0].level, 2);
  assert.equal(w.attempts.length, 2, 'the known limit saves the attempt in between');
});

test('a page that cannot be made small enough is kept and explained', async () => {
  const w = setup();
  await w.queue.start('http://a/');
  w.answer = () => ({ ok: false, code: 'too-large', status: 413 });
  await w.queue.add(page('http://x/'), bytes('a very long page'));
  await pass(100_000);
  const [item] = w.queue.items.values();
  assert.equal(item.failed, true);
  assert.equal(item.code, 'too-large');
  assert.equal(w.attempts.length, 3);
});

test('pages refused by a rule or for sensitive content are dropped with a note', async () => {
  const w = setup();
  await w.queue.start('http://a/');
  w.answer = (/** @type {any} */ item) => ({ ok: false, code: item.title, status: 406 });
  await w.queue.add(page('http://x/1', { title: 'rule' }), bytes('p'));
  await w.queue.add(page('http://x/2', { title: 'sensitive' }), bytes('p'));
  await pass(100);
  assert.deepEqual(w.outcomes.map((/** @type {any} */ o) => o.code), ['rule', 'sensitive']);
  assert.equal(w.disk.size, 0);
});

test('only the newest version of a waiting page is sent, with the date it was first seen', async () => {
  const w = setup();
  await w.queue.start('http://a/');
  w.answer = w.alive = () => down('refused');
  const first = Date.now();
  await w.queue.add(page('http://x/', { label: 'mine' }), bytes('old'));
  await pass(60_000);
  await w.queue.add(page('http://x/'), bytes('new'));
  assert.equal(w.queue.items.size, 1);
  assert.equal(w.disk.size, 1);
  w.answer = () => ({ ok: true, status: 201 });
  w.alive = () => ({ ok: true, status: 200, base: 'http://a/' });
  await pass(400_000);
  assert.equal(w.attempts.length, 2);
  assert.deepEqual([w.got.get('http://x/').content, w.got.get('http://x/').item.added, w.got.get('http://x/').item.label], ['new', first, 'mine']);
});

test('a version that arrives during sending goes afterwards, never at the same time', async () => {
  const w = setup();
  await w.queue.start('http://a/');
  w.answer = () => new Promise((resolve) => setTimeout(() => resolve({ ok: true, status: 201 }), 3000));
  await w.queue.add(page('http://x/'), bytes('old'));
  await pass(1000);
  await w.queue.add(page('http://x/'), bytes('new'));
  await pass(1000);
  assert.equal(w.attempts.length, 1);
  await pass(5000);
  assert.equal(w.attempts.length, 2);
  assert.equal(w.got.get('http://x/').content, 'new');
  assert.equal(w.twice, false);
});

test('a version that failed gives way to the newer one instead of overwriting it later', async () => {
  const w = setup();
  await w.queue.start('http://a/');
  w.answer = () => new Promise((resolve) => setTimeout(() => resolve({ ok: false, code: 'server-error', status: 500 }), 3000));
  const first = Date.now();
  await w.queue.add(page('http://x/', { manual: true }), bytes('old'));
  await pass(1000);
  await w.queue.add(page('http://x/'), bytes('new'));
  w.answer = () => ({ ok: true, status: 201 });
  await pass(100_000);
  assert.equal(w.attempts.length, 2);
  assert.equal(w.got.get('http://x/').content, 'new');
  assert.equal(w.got.get('http://x/').item.added, first);
  assert.equal(w.got.get('http://x/').item.manual, true);
  assert.equal(w.disk.size, 0);
});

test('two versions stored at the same time end up in the right order', async () => {
  const w = setup();
  w.answer = w.alive = () => down('refused');
  const slowFirst = [50, 0];
  const add = w.outside.store.add;
  w.outside.store.add = async (/** @type {any[]} */ ...given) => {
    await new Promise((resolve) => setTimeout(resolve, slowFirst.shift() ?? 0));
    return add(...given);
  };
  await w.queue.start('http://a/');
  const both = [w.queue.add(page('http://x/'), bytes('old')), w.queue.add(page('http://x/'), bytes('new'))];
  await pass(200, 10);
  await Promise.all(both);
  assert.equal(text([...w.disk.values()][0].content), 'new');
  assert.equal(w.disk.size, 1);
});

test('what the user asked for goes first, then the latest', async () => {
  const w = setup();
  await w.queue.start('http://a/');
  w.answer = w.alive = () => down('refused');
  for (const n of [1, 2, 3]) { await w.queue.add(page(`http://x/${n}`), bytes('p')); await pass(10); }
  await w.queue.add(page('http://x/asked', { manual: true, at: 0 }), bytes('p'));
  w.attempts.length = 0;
  w.answer = () => ({ ok: true, status: 201 });
  w.alive = () => ({ ok: true, status: 200, base: 'http://a/' });
  await w.queue.retry();
  await pass(1000);
  assert.deepEqual(w.attempts, ['asked', '3', '2', '1'].map((n) => `http://x/${n}`));
});

test('opened search results wait behind pages, however new they are', async () => {
  const w = setup();
  await w.queue.start('http://a/');
  w.alive = () => down('refused');
  w.queue.link = { state: 'down', code: 'refused', since: Date.now(), tries: 1, next: Date.now() + 60_000, base: 'http://a/' };
  await w.queue.add(page('http://x/page', { at: 1000 }), bytes('p'));
  await w.queue.add(page('http://x/search', { kind: 'search', at: 2000 }), bytes('s'));
  w.attempts.length = 0;
  w.answer = () => ({ ok: true, status: 201 });
  w.alive = () => ({ ok: true, status: 200, base: 'http://a/' });
  await w.queue.retry();
  await pass(1000);
  assert.deepEqual(w.attempts, ['http://x/page', 'http://x/search']);
});

test('two pages at a time, and one until the server has proved itself', async () => {
  const w = setup();
  await w.queue.start('http://a/');
  w.answer = () => new Promise((resolve) => setTimeout(() => resolve({ ok: true, status: 201 }), 1000));
  await Promise.all([1, 2, 3, 4, 5].map((n) => w.queue.add(page(`http://x/${n}`), bytes('p'))));
  await pass(500);
  assert.equal(w.busy.size, 1);
  await pass(1000);
  assert.equal(w.busy.size, 2);
  await pass(5000);
  assert.equal(w.got.size, 5);
  assert.equal(w.busiest, 2);
});

test('a slow server is given time, a silent one is not', async () => {
  const w = setup();
  await w.queue.start('http://a/');
  w.answer = (/** @type {any} */ _, /** @type {any} */ __, /** @type {any} */ how) => {
    how.onProgress(10, 10, 'answer');
    return new Promise((resolve) => setTimeout(() => resolve({ ok: true, status: 201 }), 200_000));
  };
  await w.queue.add(page('http://x/'), bytes('big'));
  await pass(100_000);
  assert.equal(w.busy.size, 1, 'still waiting, because the server says it is there');
  w.alive = () => down('timeout');
  await pass(40_000);
  assert.equal(w.busy.size, 0);
  assert.equal(w.queue.link.code, 'timeout');
  assert.equal(w.queue.items.size, 1);
  assert.equal([...w.queue.items.values()][0].tries, 0);
});

test('a request that fails while the server is fine counts against the page', async () => {
  const w = setup();
  await w.queue.start('http://a/');
  w.answer = () => ({ ok: false, code: 'broken', status: 0 });
  await w.queue.add(page('http://x/'), bytes('p'));
  await pass(1000);
  const [item] = w.queue.items.values();
  assert.equal(item.tries, 1);
  assert.equal(w.queue.link.state, 'ok');
});

test('a second address takes over without a delay', async () => {
  const w = setup();
  await w.queue.start('http://a/');
  w.answer = (/** @type {any} */ _, /** @type {any} */ __, /** @type {any} */ how) => how.base === 'http://b/' ? { ok: true, status: 201 } : down('timeout');
  w.alive = () => ({ ok: true, status: 200, base: 'http://b/' });
  await w.queue.add(page('http://x/'), bytes('p'));
  await pass(100);
  assert.equal(w.got.size, 1);
  assert.equal(w.queue.link.base, 'http://b/');
});

test('what is wrong is said about the address where it is wrong', async () => {
  const w = setup();
  await w.queue.start('http://a/');
  w.answer = () => down('timeout');
  w.alive = () => ({ ...down('certificate'), base: 'https://b/' });
  await w.queue.add(page('http://x/'), bytes('p'));
  await pass(1000);
  assert.deepEqual([w.queue.link.state, w.queue.link.code, w.queue.link.base], ['down', 'certificate', 'https://b/']);
  // With no answer to go by, it stays the one that was used.
  w.alive = () => { throw new Error('no idea'); };
  await w.queue.check();
  assert.equal(w.queue.link.base, 'https://b/');
  Object.assign(w, { alive: () => ({ ok: true, status: 200, base: 'http://a/' }), answer: () => ({ ok: true, status: 201 }) });
  await w.queue.check();
  await pass(1000);
  assert.equal(w.got.get('http://x/').base, 'http://a/');
});

test('with several addresses, the server is looked for after a silence, before anything is sent', async () => {
  const w = roaming();
  await w.queue.start(HOME, { state: 'ok', since: 0, tries: 0, next: 0, base: HOME });
  w.ways = [AWAY];
  assert.equal(await w.saves('http://x/1', 100), AWAY);
  assert.deepEqual([w.attempts.length, w.probes], [1, 1], 'nothing was sent the old way');
  for (const url of ['http://x/2', 'http://x/3']) {
    await pass(10_000);
    assert.equal(await w.saves(url, 100), AWAY);
  }
  assert.equal(w.probes, 1, 'every page that gets through is a word from it');
  w.ways = [HOME, AWAY];
  await pass(16_000);
  assert.equal(await w.saves('http://x/4', 100), HOME);
  // As long as nothing is due, nobody needs to know.
  const asked = w.probes;
  await pass(16_000);
  await w.queue.add(page('http://x/5', { next: Date.now() + 60_000 }), bytes('p'));
  await pass(59_000);
  assert.equal(w.probes, asked);
  await pass(2000);
  assert.deepEqual([w.probes, w.got.get('http://x/5').base], [asked + 1, HOME]);
  // With a single address there's nothing to find out. Sending the page shows as much.
  const one = setup();
  await one.queue.start('http://a/', { state: 'ok', since: 0, tries: 0, next: 0, base: 'http://a/' });
  await one.queue.add(page('http://x/'), bytes('p'));
  await pass(100);
  assert.deepEqual([one.got.size, one.probes], [1, 0]);
});

test('a page that went nowhere starts over at the address where the server is now', async () => {
  // Swallowed by a connection from before, stuck halfway, or never even started.
  for (const vanish of [(/** @type {any} */ how) => how.onProgress(10, 10, 'answer'), (/** @type {any} */ how) => how.onProgress(5, 10, 'upload'), () => {}]) {
    const w = roaming();
    w.vanish = vanish;
    await w.queue.start(HOME);
    assert.equal(await w.saves('http://x/1', 100), HOME);
    w.ways = [AWAY];
    assert.equal(await w.saves('http://x/2', 5000), AWAY);
    assert.deepEqual([w.attempts.length, w.queue.link.state, w.queue.link.base], [3, 'ok', AWAY]);
  }
});

test('a page that takes long is left alone as long as the server answers at its address', async () => {
  const w = roaming();
  await w.queue.start(HOME);
  w.ways = [AWAY];
  w.answer = (/** @type {any} */ _, /** @type {any} */ __, /** @type {any} */ how) => { how.onProgress(10, 10, 'answer'); return later(60_000, { ok: true, status: 201 }); };
  await w.queue.add(page('http://x/'), bytes('p'));
  await pass(1000);
  // Back home. The preferred address works again, but there's nothing wrong with the other one.
  w.ways = [HOME, AWAY];
  const { alive } = w;
  // It has a lot to do and takes a while to answer.
  w.alive = async (/** @type {string} */ base) => { if (base) await later(900); return alive(base); };
  await pass(58_000, 50);
  assert.equal(w.got.size, 0);
  await pass(2000);
  assert.deepEqual([w.got.get('http://x/').base, w.attempts.length], [AWAY, 1]);
});

test('if no address answers any more, a page on its way comes back and waits', async () => {
  const w = roaming();
  await w.queue.start(HOME);
  assert.equal(await w.saves('http://x/1', 100), HOME);
  w.ways = [];
  await w.queue.add(page('http://x/2'), bytes('p'));
  await pass(32_000, 50);
  assert.deepEqual([w.queue.link.state, w.queue.link.code, w.queue.sending.size], ['down', 'timeout', 0]);
  const [item] = w.queue.items.values();
  assert.deepEqual([item.url, item.tries], ['http://x/2', 0], 'nobody blames the page');
  w.ways = [AWAY];
  await pass(20_000);
  assert.equal(w.got.get('http://x/2').base, AWAY);
});

test('asked to try now, it tries now, even if a question is under way that came too early', async () => {
  const w = roaming();
  await w.queue.start(HOME);
  w.ways = [];
  await w.queue.add(page('http://x/1'), bytes('p'));
  await pass(1000);
  assert.equal(w.queue.link.state, 'checking');
  const early = w.queue.check();
  // Somebody has switched the VPN on.
  w.ways = [AWAY];
  const now = w.queue.retry();
  await pass(100, 10);
  assert.equal(w.got.get('http://x/1')?.base, AWAY);
  // The same for a page that's asked for by hand.
  w.ways = [];
  await pass(16_000);
  await w.queue.add(page('http://x/2'), bytes('p'));
  await pass(1000);
  assert.equal(w.queue.link.state, 'checking');
  w.ways = [AWAY];
  assert.equal(await w.saves('http://x/3', 100, { manual: true }), AWAY);
  // What the early ones come back with doesn't count any more, not even for those who wait for them.
  await pass(10_000);
  assert.deepEqual([w.queue.link.state, w.queue.link.base, await early, await now], ['ok', AWAY, true, undefined]);
});

test('once it’s known where the server is, an older question doesn’t change that any more', async () => {
  const w = roaming();
  await w.queue.start(HOME);
  w.alive = () => later(3000, { ok: true, status: 200, base: AWAY });
  const early = w.queue.check();
  w.alive = () => ({ ok: true, status: 200, base: HOME });
  assert.equal(await w.queue.checkAnew(), true);
  await pass(5000);
  assert.deepEqual([await early, w.queue.link.state, w.queue.link.base], [true, 'ok', HOME]);
});

test('asking again and again doesn’t keep a slow server from being found', async () => {
  const w = setup();
  w.alive = w.answer = () => down('refused');
  await w.queue.start('http://a/');
  await w.queue.add(page('http://x/'), bytes('p'));
  await pass(1000);
  assert.equal(w.queue.link.state, 'down');
  Object.assign(w, { alive: () => later(3000, { ok: true, status: 200, base: 'http://a/' }), answer: () => ({ ok: true, status: 201 }) });
  for (let second = 0; second < 3; second++) {
    void w.queue.retry();
    await pass(1000);
  }
  // The first answer is here, the last one isn't yet.
  await pass(500);
  assert.equal(w.got.size, 1);
});

test('when something has changed for certain, it’s asked at once, however short ago the last time was', async () => {
  const w = setup();
  w.alive = w.answer = () => down('refused');
  await w.queue.start('http://a/');
  for (let i = 0; i < 8; i++) await w.queue.retry();
  await w.queue.add(page('http://x/'), bytes('p'));
  await pass(1000);
  assert.equal(w.queue.link.state, 'down');
  Object.assign(w, { alive: () => ({ ok: true, status: 200, base: 'http://a/' }), answer: () => ({ ok: true, status: 201 }) });
  await w.queue.nudge();
  await pass(1000);
  assert.equal(w.got.size, 0, 'a guess isn’t worth asking all the time');
  await w.queue.insist();
  await pass(1000);
  assert.equal(w.got.size, 1);
});

test('an address that was still in question when everything stopped gets nothing before it has answered', async () => {
  const w = setup();
  w.alive = () => ({ ...down('not-nogon'), base: 'http://somebody/' });
  await w.queue.start('http://a/', { state: 'checking', since: 0, tries: 2, next: 0, base: 'http://somebody/' });
  await w.queue.add(page('http://x/'), bytes('p'));
  await pass(1000);
  assert.deepEqual([w.attempts, w.queue.link.state, w.queue.link.code], [[], 'down', 'not-nogon']);
  w.alive = () => ({ ok: true, status: 200, base: 'http://a/' });
  await w.queue.retry();
  await pass(100);
  assert.equal(w.got.get('http://x/').base, 'http://a/');
});

test('a page that gets through says where the server is, whatever a question in between led to', async () => {
  const w = roaming();
  await w.queue.start(HOME);
  w.answer = () => later(5000, { ok: true, status: 201 });
  await w.queue.add(page('http://x/'), bytes('p'));
  await pass(100);
  w.alive = () => later(7000, { ...down('certificate'), base: AWAY });
  void w.queue.check();
  await pass(8000);
  assert.deepEqual([w.got.size, w.queue.link.state, w.queue.link.base], [1, 'ok', HOME]);
});

test('new settings count at once, even while the old ones are being tried', async () => {
  const w = setup();
  await w.queue.start('http://a/');
  w.answer = () => new Promise(() => {});
  await w.queue.add(page('http://x/1'), bytes('p'));
  /** @type {(value: any) => void} */
  let late = () => {};
  w.alive = () => new Promise((resolve) => { late = resolve; });
  void w.queue.check();
  await flush();
  const old = late;
  w.answer = (/** @type {any} */ _, /** @type {any} */ __, /** @type {any} */ how) => ({ ok: how.base === 'http://b/', code: 'auth', status: 201 });
  w.alive = () => ({ ok: true, status: 200, base: 'http://b/' });
  await w.queue.reset('http://b/');
  old(down('auth'));
  await pass(1000);
  assert.equal(w.got.size, 1);
  assert.equal(w.queue.link.state, 'ok');
  assert.equal(w.queue.link.base, 'http://b/');
});

test('discarding works while waiting, while writing and while sending', async () => {
  const w = setup();
  await w.queue.start('http://a/');
  w.answer = () => new Promise(() => {});
  const sending = page('http://x/1');
  await w.queue.add(sending, bytes('p'));
  const waiting = page('http://x/2');
  await w.queue.add(waiting, bytes('p'));
  const writing = page('http://x/3');
  const written = w.queue.add(writing, bytes('p'));
  await w.queue.discard([sending.id, waiting.id, writing.id]);
  await written;
  await pass(1000);
  assert.equal(w.queue.items.size, 0);
  assert.equal(w.queue.sending.size, 0);
  assert.equal(w.disk.size, 0);
  assert.equal(w.got.size, 0);
});

test('a page is not thrown away when the disk fails for a moment', async () => {
  const w = setup();
  await w.queue.start('http://a/');
  w.answer = w.alive = () => down('refused');
  await w.queue.add(page('http://x/'), bytes('precious'));
  await w.restart(true);
  const read = w.outside.store.content;
  w.outside.store.content = async () => { throw new Error('disk'); };
  w.answer = () => ({ ok: true, status: 201 });
  w.alive = () => ({ ok: true, status: 200, base: 'http://a/' });
  await pass(10_000);
  assert.equal(w.queue.items.size, 1);
  w.outside.store.content = read;
  await pass(60_000);
  assert.equal(w.got.get('http://x/').content, 'precious');
});

test('a full disk does not stop pages from being sent', async () => {
  const w = setup();
  mock.method(console, 'error', () => {});
  w.outside.store.add = async () => { throw new Error('QuotaExceededError'); };
  let unsaved;
  w.answer = () => { ({ unsaved } = w.queue.status()); return { ok: true, status: 201 }; };
  await w.queue.start('http://a/');
  await w.queue.add(page('http://x/'), bytes('p'));
  await flush();
  assert.equal(w.got.size, 1);
  assert.equal(unsaved, true);
  assert.equal(w.queue.status().unsaved, false, 'nothing is in danger any more');
});

test('what only fits in memory goes to disk once there is room', async () => {
  const w = setup();
  mock.method(console, 'error', () => {});
  const { add } = w.outside.store;
  w.outside.store.add = async () => { throw new Error('QuotaExceededError'); };
  w.answer = w.alive = () => down('refused');
  await w.queue.start('http://a/');
  await w.queue.add(page('http://x/1'), bytes('first'));
  assert.equal(w.queue.fragile, true);
  w.outside.store.add = add;
  await w.queue.add(page('http://x/2'), bytes('second'));
  await flush();
  assert.equal(w.queue.fragile, false);
  assert.deepEqual([...w.disk.values()].map(({ content }) => text(content)).sort(), ['first', 'second']);
});

test('what the disk did not take is tried again soon, even if nothing else happens', async () => {
  const w = setup();
  const { store } = w.outside;
  const { add, update, items, remove } = store;
  const full = async () => { throw new Error('QuotaExceededError'); };
  await w.queue.start('http://a/');
  w.answer = w.alive = () => down('refused');
  store.add = full;
  const one = page('http://x/');
  await w.queue.add(one, bytes('only in memory'));
  assert.deepEqual([w.queue.fragile, w.queue.status().unsaved], [true, true]);
  store.add = add;
  await pass(61_000);
  assert.deepEqual([w.disk.size, w.queue.fragile, w.queue.status().unsaved], [1, false, false]);

  // The page itself is safe now. What's missing on disk is worth another try, but no warning.
  store.update = full;
  await w.queue.relabel(one, 'later');
  assert.deepEqual([w.queue.fragile, w.queue.status().unsaved], [true, false]);
  store.update = update;
  await pass(61_000);
  assert.equal(w.disk.get(one.id).item.label, 'later');
  assert.equal(w.queue.fragile, false);

  store.items = full;
  await w.restart(true);
  assert.deepEqual([w.queue.items.size, w.queue.status().unsaved], [0, true]);
  store.items = items;
  await pass(61_000);
  assert.deepEqual([w.queue.items.size, w.queue.status().unsaved], [1, false]);

  store.remove = full;
  await w.queue.discard([one.id]);
  assert.deepEqual([w.disk.size, [...w.queue.gone]], [1, [one.id]]);
  store.remove = remove;
  await pass(61_000);
  assert.deepEqual([w.disk.size, w.queue.gone.size], [0, 0]);
});

test('a page that is just being written keeps the background alive, without a warning', async () => {
  const w = setup();
  const { store } = w.outside;
  const { add } = store;
  await w.queue.start('http://a/');
  w.answer = w.alive = () => down('refused');
  let done = () => {};
  store.add = async (/** @type {any[]} */ ...given) => { await new Promise((resolve) => { done = () => resolve(undefined); }); return add(...given); };
  const adding = w.queue.add(page('http://x/'), bytes('the only copy'));
  await flush();
  assert.deepEqual([w.disk.size, w.queue.fragile, w.queue.status().unsaved], [0, true, false]);
  done();
  await adding;
  assert.deepEqual([w.disk.size, w.queue.fragile], [1, false]);
});

test('a write that succeeds late does not hide that a later one failed', async () => {
  const w = setup();
  const { store } = w.outside;
  const { update } = store;
  await w.queue.start('http://a/');
  let refuse = () => {};
  w.answer = () => new Promise((resolve) => { refuse = () => resolve({ ok: false, code: 'too-large', status: 413, limit: 7 }); });
  const item = page('http://x/');
  await w.queue.add(item, bytes('0123456789'));
  await flush();
  let done = () => {};
  store.update = async (/** @type {any[]} */ ...given) => { await new Promise((resolve) => { done = () => resolve(undefined); }); return update(...given); };
  const labelling = w.queue.relabel(item, 'mine');
  await flush();
  store.add = async () => { throw new Error('QuotaExceededError'); };
  w.answer = w.alive = () => down('refused');
  refuse();
  await pass(100);
  assert.deepEqual([item.level, item.stored, w.queue.fragile], [1, 0, true]);
  done();
  await labelling;
  assert.equal(w.queue.fragile, true, 'the smaller version is still only in memory');
});

test('a disk that never answers does not keep the background busy', async () => {
  const w = setup();
  const { store } = w.outside;
  const full = async () => { throw new Error('QuotaExceededError'); };
  await w.queue.start('http://a/');
  w.answer = w.alive = () => down('auth');
  const safe = page('http://x/safe');
  await w.queue.add(safe, bytes('safe'));
  store.add = full;
  await w.queue.add(page('http://x/'), bytes('only in memory'));
  store.add = () => new Promise(() => {});
  await pass(61_000, 1000);
  store.update = full;
  await w.queue.relabel(safe, 'later');
  w.wakes = 0;
  await pass(200_000, 1000);
  assert.ok(w.wakes < 10, `${w.wakes} times`);
});

test('a disk that is still full is not given everything each time', async () => {
  const w = setup();
  const { store } = w.outside;
  const { add } = store;
  await w.queue.start('http://a/');
  w.answer = w.alive = () => down('refused');
  store.add = async () => { throw new Error('QuotaExceededError'); };
  for (const size of [30, 10, 20]) await w.queue.add(page(`http://x/${size}`, { size }), bytes('x'.repeat(size)));
  /** @type {number[]} */
  const tried = [];
  let room = 0;
  store.add = async (/** @type {any} */ item, /** @type {any} */ content, /** @type {any} */ wanted) => {
    tried.push(content.length);
    if (content.length > room) throw new Error('QuotaExceededError');
    return add(item, content, wanted);
  };
  await pass(181_000, 1000);
  assert.deepEqual(tried, [10, 10, 10]);
  room = 25;
  await pass(60_000, 1000);
  assert.deepEqual(tried.slice(3), [10, 20, 30], 'what fits goes there');
  assert.equal(w.disk.size, 2);
});

test('pages that could not be read at the start are picked up later, but no old versions', async () => {
  const w = setup();
  mock.method(console, 'error', () => {});
  await w.queue.start('http://a/');
  w.answer = w.alive = () => down('refused');
  await w.queue.add(page('http://x/1'), bytes('waiting'));
  await w.queue.add(page('http://x/2'), bytes('old'));
  const { items } = w.outside.store;
  w.outside.store.items = async () => { throw new Error('disk'); };
  await pass(1000);
  await w.restart(false);
  assert.equal(w.queue.items.size, 0);
  assert.equal(w.queue.status().unsaved, true);
  w.answer = () => ({ ok: true, status: 201 });
  w.alive = () => ({ ok: true, status: 200, base: 'http://a/' });
  await w.queue.add(page('http://x/2'), bytes('new'));
  await pass(1000);
  assert.equal(w.got.get('http://x/2').content, 'new');
  w.outside.store.items = items;
  await w.queue.add(page('http://x/3'), bytes('another'));
  await pass(1000);
  assert.equal(w.got.get('http://x/1')?.content, 'waiting');
  assert.equal(w.got.get('http://x/2').content, 'new');
  assert.equal(w.disk.size, 0);
  assert.equal(w.queue.status().unsaved, false);
});

test('a discarded page stays gone, even if the disk did not let go of it', async () => {
  const w = setup();
  mock.method(console, 'error', () => {});
  await w.queue.start('http://a/');
  w.answer = w.alive = () => down('refused');
  const item = page('http://x/');
  await w.queue.add(item, bytes('p'));
  const { remove } = w.outside.store;
  w.outside.store.remove = async () => { throw new Error('disk'); };
  await w.queue.discard([item.id]);
  assert.equal(w.disk.size, 1);
  await w.restart(true);
  w.answer = () => ({ ok: true, status: 201 });
  w.alive = () => ({ ok: true, status: 200, base: 'http://a/' });
  await pass(400_000);
  assert.equal(w.got.size, 0);
  w.outside.store.remove = remove;
  await w.queue.add(page('http://x/other'), bytes('p'));
  await pass(1000);
  assert.equal(w.disk.size, 0, 'it is removed as soon as that works');
});

test('a page discarded while it is made smaller does not come back', async () => {
  const w = setup();
  await w.queue.start('http://a/');
  w.answer = () => ({ ok: false, code: 'too-large', limit: 7, status: 413 });
  w.queue.out.shrink = () => new Promise((resolve) => setTimeout(() => resolve(bytes('012345')), 1000));
  const item = page('http://x/');
  await w.queue.add(item, bytes('0123456789'));
  await pass(500);
  await w.queue.discard([item.id]);
  await pass(5000);
  assert.equal(w.attempts.length, 1);
  assert.equal(w.disk.size, 0);
  assert.equal(w.queue.items.size, 0);
});

test('a version that took long to get here does not replace the later one that Nogon has', async () => {
  const w = setup();
  await w.queue.start('http://a/');
  const now = Date.now();
  await w.queue.add(page('http://x/', { at: now }), bytes('later'));
  await pass(1000);
  await w.queue.add(page('http://x/', { at: now - 5 }), bytes('earlier'));
  await pass(1000);
  assert.equal(w.got.get('http://x/').content, 'later');
  assert.equal(w.queue.items.size, 0);
});

test('what the old server said about a page is forgotten, even if it is just being written down', async () => {
  const w = setup();
  const { store } = w.outside;
  const { update } = store;
  await w.queue.start('http://a/');
  w.answer = () => ({ ok: false, code: 'invalid', status: 400 });
  let done = () => {};
  store.update = async (/** @type {any[]} */ ...given) => { await new Promise((resolve) => { done = () => resolve(undefined); }); return update(...given); };
  await w.queue.add(page('http://x/'), bytes('p'));
  await flush();
  store.update = update;
  w.answer = () => ({ ok: true, status: 201 });
  await w.queue.reset('http://b/');
  done();
  await pass(1000);
  assert.equal(w.got.get('http://x/')?.base, 'http://b/');
});

test('an answer to the old settings does not count for the new ones', async () => {
  const w = setup();
  /** @type {string[]} */
  const bases = [];
  w.outside.deliver = async (/** @type {any} */ _, /** @type {any} */ __, /** @type {{ base: string }} */ { base }) => {
    bases.push(base);
    if (base === 'http://a/') void w.queue.reset('http://b/');
    return { ok: true, status: 201 };
  };
  w.queue.out.deliver = w.outside.deliver;
  await w.queue.start('http://a/');
  await w.queue.add(page('http://x/'), bytes('p'));
  await pass(1000);
  assert.deepEqual(bases, ['http://a/', 'http://b/']);
  assert.equal(w.queue.items.size, 0);
});

test('a label chosen for a page stays with it: on its way, on disk and for newer versions', async () => {
  const w = setup();
  await w.queue.start('http://a/');
  w.answer = () => new Promise(() => {});
  const item = page('http://x/');
  await w.queue.add(item, bytes('old'));
  await flush();
  assert.equal(w.queue.sending.size, 1);
  await w.queue.relabel(item, 'mine');
  await w.restart(false);
  assert.equal(w.queue.find('http://x/').label, 'mine');
  await pass(10);
  await w.queue.add(page('http://x/'), bytes('new'));
  w.answer = () => ({ ok: true, status: 201 });
  await w.restart(false);
  await pass(1000);
  assert.deepEqual([w.got.get('http://x/').content, w.got.get('http://x/').label], ['new', 'mine']);
});

test('a change that could not be written is kept in mind until it is', async () => {
  const w = setup();
  mock.method(console, 'error', () => {});
  await w.queue.start('http://a/');
  w.answer = w.alive = () => down('refused');
  const item = page('http://x/1');
  await w.queue.add(item, bytes('p'));
  const { update } = w.outside.store;
  w.outside.store.update = async () => { throw new Error('QuotaExceededError'); };
  await w.queue.relabel(item, 'mine');
  assert.equal(w.queue.fragile, true, 'the background must not be stopped now');
  w.outside.store.update = update;
  await w.queue.add(page('http://x/2'), bytes('p'));
  await flush();
  assert.equal(w.queue.fragile, false);
  assert.equal(w.disk.get(item.id).item.label, 'mine');
});

test('a stop while one version hands over to the next loses nothing of either', async () => {
  const w = setup();
  await w.queue.start('http://a/');
  w.answer = () => new Promise((resolve) => setTimeout(() => resolve({ ok: false, code: 'server-error', status: 500 }), 1000));
  await w.queue.add(page('http://x/', { label: 'mine' }), bytes('old'));
  await pass(500);
  const newer = page('http://x/');
  await w.queue.add(newer, bytes('new'));
  const { update } = w.outside.store;
  w.outside.store.update = (/** @type {any[]} */ ...given) => given[0].includes(newer) ? new Promise(() => {}) : update(...given);
  await pass(600);
  assert.equal(w.queue.items.size, 1);
  w.outside.store.update = update;
  w.answer = () => ({ ok: true, status: 201 });
  await w.restart(false);
  await pass(1000);
  assert.deepEqual([w.got.get('http://x/').content, w.got.get('http://x/').label], ['new', 'mine']);
  assert.equal(w.disk.size, 0);
});

test('a version that arrives while the disk is busy takes the place of the one that failed', async () => {
  const w = setup();
  const { remove } = w.outside.store;
  w.outside.store.remove = async (/** @type {string[]} */ ids) => { await new Promise((resolve) => setTimeout(resolve, 5000)); return remove(ids); };
  await w.queue.start('http://a/');
  w.answer = (/** @type {any} */ item) => item.url.endsWith('done') ? { ok: true, status: 201 } : { ok: false, code: 'server-error', status: 500 };
  await w.queue.add(page('http://x/done'), bytes('p'));
  await w.queue.add(page('http://x/'), bytes('old'));
  await pass(1000);
  await w.queue.add(page('http://x/'), bytes('new'));
  await pass(1000);
  assert.deepEqual([...w.queue.items.values()].map((item) => item.at), [Date.now() - 1000]);
});

test('an entry on disk never describes content that is not there', async () => {
  const w = setup();
  mock.method(console, 'error', () => {});
  const { update } = w.outside.store;
  w.outside.store.update = async (/** @type {any[]} */ ...given) => { await new Promise((resolve) => setTimeout(resolve, 1000)); return update(...given); };
  await w.queue.start('http://a/');
  w.answer = (/** @type {any} */ _, /** @type {string} */ content) => new Promise((resolve) => { if (content.length > 7) setTimeout(() => resolve({ ok: false, code: 'too-large', limit: 7, status: 413 }), 500); });
  const item = page('http://x/');
  await w.queue.add(item, bytes('0123456789'));
  await pass(100);
  void w.queue.relabel(item, 'mine');
  w.outside.store.add = async () => { throw new Error('QuotaExceededError'); };
  await pass(2000);
  assert.equal(item.level, 1);
  assert.deepEqual([w.mixedUp, w.disk.get(item.id).item.level], [0, 0]);
});

test('what only fits in memory survives failed attempts', async () => {
  const w = setup();
  mock.method(console, 'error', () => {});
  w.outside.store.add = async () => { throw new Error('QuotaExceededError'); };
  w.answer = w.alive = () => down('refused');
  await w.queue.start('http://a/');
  await w.queue.add(page('http://x/', { stored: 0 }), bytes('only copy'));
  await pass(30_000);
  assert.ok(w.attempts.length);
  w.answer = () => ({ ok: true, status: 201 });
  w.alive = () => ({ ok: true, status: 200, base: 'http://a/' });
  await pass(300_000);
  assert.equal(w.got.get('http://x/')?.content, 'only copy');
});

test('trouble with making a page smaller does not start an endless loop', async () => {
  const w = setup();
  mock.method(console, 'error', () => {});
  await w.queue.start('http://a/');
  w.answer = () => ({ ok: false, code: 'too-large', limit: 5, status: 413 });
  w.outside.shrink = async () => { throw new Error('unreadable'); };
  w.queue.out.shrink = w.outside.shrink;
  await w.queue.add(page('http://x/'), bytes('0123456789'));
  await pass(10_000);
  assert.equal(w.attempts.length, 1);
  assert.equal(w.queue.items.size, 1);
});

test('a smaller version that cannot be written to disk is sent from memory', async () => {
  const w = setup();
  mock.method(console, 'error', () => {});
  await w.queue.start('http://a/');
  w.answer = (/** @type {any} */ _, /** @type {string} */ content) => content.length > 6 ? { ok: false, code: 'too-large', limit: 7, status: 413 } : { ok: true, status: 201 };
  await w.queue.add(page('http://x/'), bytes('0123456789'));
  w.outside.store.add = async () => { throw new Error('QuotaExceededError'); };
  await pass(10_000);
  assert.equal(w.got.get('http://x/')?.content, '012345');
  assert.equal(w.attempts.length, 2);
});

test('versions that overtake each other on their way here do not bring back an old one', async () => {
  const w = setup();
  await w.queue.start('http://a/');
  w.answer = w.alive = () => down('refused');
  const now = Date.now();
  await w.queue.add(page('http://waiting/', { at: now }), bytes('new'));
  await w.queue.add(page('http://waiting/', { at: now - 100, manual: true }), bytes('old'));
  assert.equal(text([...w.disk.values()][0].content), 'new');
  assert.equal(w.queue.find('http://waiting/').manual, true);
  w.alive = () => ({ ok: true, status: 200, base: 'http://a/' });
  w.answer = () => new Promise((resolve) => setTimeout(() => resolve({ ok: true, status: 201 }), 1000));
  await pass(10_000);
  await w.queue.add(page('http://sending/', { at: now }), bytes('new'));
  await flush();
  await w.queue.add(page('http://sending/', { at: now - 100 }), bytes('old'));
  await pass(10_000);
  assert.deepEqual(['waiting', 'sending'].map((name) => w.got.get(`http://${name}/`)?.content), ['new', 'new']);
  assert.equal(w.disk.size, 0);
});

test('a clock that was set back does not keep new versions out', async () => {
  let back = 0;
  const now = () => Date.now() - back;
  const w = setup({ now, wakeAt: () => {} });
  const save = (/** @type {string} */ content) => w.queue.add(page('http://x/', { at: now() }), bytes(content));
  await w.queue.start('http://a/');
  await save('first');
  await pass(1000);
  // One that Nogon has.
  back += 3_600_000;
  await save('second');
  await pass(1000);
  assert.equal(w.got.get('http://x/').content, 'second');
  // One that's on its way and fails.
  w.answer = () => new Promise((resolve) => setTimeout(resolve, 2000, { ok: false, code: 'server-error', status: 500 }));
  await save('third');
  await pass(1000);
  back += 3_600_000;
  await save('fourth');
  w.answer = () => ({ ok: true, status: 201 });
  await pass(2000);
  assert.deepEqual([w.got.get('http://x/').content, w.queue.items.size], ['fourth', 0]);
  // One that's waiting for the server.
  w.answer = w.alive = () => down('refused');
  await save('fifth');
  await pass(1000);
  back += 3_600_000;
  w.answer = () => ({ ok: true, status: 201 });
  w.alive = () => ({ ok: true, status: 200, base: 'http://a/' });
  // By this clock it's an hour until the next try. A new page makes it ask all the same.
  await save('sixth');
  await pass(1000);
  assert.deepEqual([w.got.get('http://x/').content, w.queue.items.size], ['sixth', 0]);
});

test('the oldest automatic pages make room when too many are waiting', async () => {
  const w = setup({ maxCount: 3 });
  await w.queue.start('http://a/');
  w.answer = w.alive = () => down('refused');
  await w.queue.add(page('http://x/asked', { manual: true }), bytes('p'));
  for (const n of [1, 2, 3, 4]) { await pass(10); await w.queue.add(page(`http://x/${n}`), bytes('p')); }
  assert.deepEqual([...w.queue.items.values()].map((i) => i.url), ['asked', '3', '4'].map((n) => `http://x/${n}`));
  assert.equal(w.queue.dropped, 2);
  await flush();
  assert.equal(w.disk.size, 3);
});

test('search history makes room before automatic pages', async () => {
  const w = setup({ maxCount: 3 });
  await w.queue.start('http://a/');
  w.answer = w.alive = () => down('refused');
  await w.queue.add(page('http://x/asked', { manual: true }), bytes('p'));
  await w.queue.add(page('http://x/search-1', { kind: 'search' }), bytes('s'));
  await w.queue.add(page('http://x/1'), bytes('p'));
  await w.queue.add(page('http://x/2'), bytes('p'));
  assert.deepEqual([...w.queue.items.values()].map((i) => i.url), ['http://x/asked', 'http://x/1', 'http://x/2']);
  assert.equal(w.queue.dropped, 0, 'dropping search history is not losing a page');
  await w.queue.add(page('http://x/search-2', { kind: 'search' }), bytes('s'));
  assert.equal(w.queue.items.size, 3);
  assert.equal(w.queue.dropped, 0);
  await w.queue.add(page('http://x/3'), bytes('p'));
  assert.deepEqual([...w.queue.items.values()].map((i) => i.url), ['http://x/asked', 'http://x/2', 'http://x/3']);
  assert.equal(w.queue.dropped, 1);
});

test('a later version waits for its time, and a newer one takes its place without waiting longer', async () => {
  const w = setup();
  await w.queue.start('http://a/');
  await w.queue.add(page('http://x/1'), bytes('first'));
  await pass(1000);
  const next = Date.now() + 60_000;
  await w.queue.add(page('http://x/1', { next }), bytes('second'));
  assert.deepEqual([w.at, w.attempts.length], [next, 1]);
  await pass(30_000);
  await w.queue.add(page('http://x/1', { next }), bytes('third'));
  // Other pages don't mind.
  await w.queue.add(page('http://x/2'), bytes('other'));
  await pass(29_000);
  assert.deepEqual([w.got.get('http://x/1').content, w.got.get('http://x/2').content, w.queue.items.size], ['first', 'other', 1]);
  await pass(2000);
  assert.equal(w.got.get('http://x/1').content, 'third');
  assert.equal(w.attempts.length, 3);
  // It waits just as long if the first one was still on its way when it came.
  w.answer = () => new Promise((resolve) => setTimeout(resolve, 5000, { ok: true, status: 201 }));
  await w.queue.add(page('http://x/3'), bytes('first'));
  await pass(1000);
  await w.queue.add(page('http://x/3', { next: Date.now() + 60_000 }), bytes('second'));
  await pass(50_000);
  assert.deepEqual([w.got.get('http://x/3').content, w.queue.status().waiting.updates], ['first', 1]);
  await pass(20_000);
  assert.equal(w.got.get('http://x/3').content, 'second');
  w.answer = () => ({ ok: true, status: 201 });
  // Nor does it get lost when the background is stopped before that.
  await w.queue.add(page('http://x/1', { next: Date.now() + 60_000 }), bytes('fourth'));
  await w.restart(true);
  await pass(50_000);
  assert.equal(w.got.get('http://x/1').content, 'third');
  await pass(20_000);
  assert.equal(w.got.get('http://x/1').content, 'fourth');
  // After Firefox was closed nobody knows any more what Nogon has, so nothing waits and nothing is called saved.
  await w.queue.add(page('http://x/1', { next: Date.now() + 60_000 }), bytes('fifth'));
  w.answer = () => new Promise(() => {});
  await w.restart(false);
  assert.equal(w.queue.status().waiting.updates, 0);
  w.answer = () => ({ ok: true, status: 201 });
  await w.restart(false);
  await pass(1000);
  assert.equal(w.got.get('http://x/1').content, 'fifth');
  assert.equal(w.disk.size, 0);
});

test('a later version goes at once if somebody asks for it, before or after', async () => {
  const w = setup();
  await w.queue.start('http://a/');
  const later = () => ({ next: Date.now() + 600_000 });
  await w.queue.add(page('http://x/1', later()), bytes('one'));
  await w.queue.retry();
  await pass(1000);
  assert.equal(w.got.get('http://x/1').content, 'one');
  await w.queue.add(page('http://x/1', later()), bytes('two'));
  await w.queue.promote(w.queue.find('http://x/1'));
  await pass(1000);
  assert.equal(w.got.get('http://x/1').content, 'two');
  // Asked for while the server is away, and changed since then.
  w.alive = () => down('refused');
  w.answer = () => down('refused');
  await w.queue.add(page('http://x/1', { manual: true }), bytes('three'));
  await pass(1000);
  await w.queue.add(page('http://x/1', later()), bytes('four'));
  w.alive = () => ({ ok: true, status: 200, base: 'http://a/' });
  w.answer = () => ({ ok: true, status: 201 });
  await pass(30_000);
  assert.equal(w.got.get('http://x/1').content, 'four');
});

test('a later version does not wait for an earlier one that never arrived', async () => {
  /** @type {Record<string, { answer: any, alive?: any, stop?: boolean }>} */
  const reasons = {
    'the connection breaks': { answer: down('broken'), alive: down('refused') },
    'the request fails': { answer: down('broken') },
    'the server fails': { answer: { ok: false, code: 'server-error', status: 500 } },
    'it is refused': { answer: { ok: false, code: 'sensitive', status: 422 } },
    'it is too large': { answer: { ok: false, code: 'too-large', status: 413, limit: 7 } },
    'the background is stopped': { answer: null, stop: true },
  };
  for (const [reason, { answer, alive, stop }] of Object.entries(reasons)) {
    const w = setup();
    await w.queue.start('http://a/');
    /** @type {(answer: any) => void} */
    let finish = () => {};
    w.answer = () => new Promise((resolve) => { finish = resolve; });
    await w.queue.add(page('http://x/'), bytes('the first version'));
    await pass(1000);
    await w.queue.add(page('http://x/', { next: Date.now() + 600_000 }), bytes('the second version'));
    if (alive) w.alive = () => alive;
    w.answer = () => alive ?? { ok: true, status: 201 };
    if (stop) await w.restart(true);
    else finish(answer);
    await pass(1000);
    // Nobody may call it an update of something that isn’t there.
    assert.equal(w.queue.status().waiting.updates, 0, reason);
    if (alive) {
      assert.equal(w.queue.status().waiting.count, 1, reason);
      Object.assign(w, { alive: () => ({ ok: true, status: 200, base: 'http://a/' }), answer: () => ({ ok: true, status: 201 }) });
      await pass(10_000);
    }
    assert.equal(w.got.get('http://x/')?.content, 'the second version', reason);
    assert.equal(w.queue.items.size, 0, reason);
    assert.equal(w.disk.size, 0, reason);
  }
});

test('a later version does not wait for an earlier one that only the old server got', async () => {
  const w = setup();
  await w.queue.start('http://a/');
  // The settings change in the moment between the answer and what follows from it.
  const { deliver } = w.queue.out;
  w.queue.out.deliver = async (/** @type {any} */ item, /** @type {any} */ content, /** @type {any} */ how) => {
    const answer = await deliver(item, content, how);
    if (how.base === 'http://a/') await new Promise((resolve) => setTimeout(resolve, 500));
    return answer;
  };
  await w.queue.add(page('http://x/'), bytes('the first version'));
  await flush();
  assert.equal(w.got.get('http://x/').base, 'http://a/');
  w.alive = () => ({ ok: true, status: 200, base: 'http://b/' });
  await w.queue.reset('http://b/', { ok: true, status: 200 });
  await w.queue.add(page('http://x/', { next: Date.now() + 600_000 }), bytes('the second version'));
  await pass(5000);
  assert.deepEqual([w.got.get('http://x/').content, w.got.get('http://x/').base], ['the second version', 'http://b/']);
});

test('what was chosen for a version that is refused counts for the next one', async () => {
  const w = setup();
  await w.queue.start('http://a/');
  /** @type {(answer: any) => void} */
  let finish = () => {};
  w.answer = () => new Promise((resolve) => { finish = resolve; });
  const first = page('http://x/', { manual: true });
  await w.queue.add(first, bytes('with a secret'));
  await flush();
  await w.queue.relabel(first, 'mine');
  await pass(1000);
  await w.queue.add(page('http://x/', { next: Date.now() + 60_000 }), bytes('without it'));
  w.answer = () => ({ ok: true, status: 201 });
  finish({ ok: false, code: 'sensitive', status: 422 });
  await pass(1000);
  const { content, label, item } = w.got.get('http://x/');
  assert.deepEqual([content, label, item.manual, item.added], ['without it', 'mine', true, first.added]);
});

test('a refused version hands over at once, however long the disk takes to let go of it', async () => {
  const w = setup();
  const { remove } = w.outside.store;
  w.outside.store.remove = async (/** @type {string[]} */ ids) => {
    await new Promise((resolve) => setTimeout(resolve, 10_000));
    return remove(ids);
  };
  await w.queue.start('http://a/');
  w.answer = () => new Promise((resolve) => setTimeout(resolve, 2000, { ok: false, code: 'sensitive', status: 422 }));
  await w.queue.add(page('http://x/', { label: 'mine' }), bytes('with a secret'));
  await pass(1000);
  await w.queue.add(page('http://x/', { next: Date.now() + 600_000 }), bytes('without it'));
  w.answer = () => new Promise(() => {});
  await pass(1500);
  // Nobody may call it an update of something that isn't there, and what it took over is safe.
  assert.deepEqual([w.queue.status().waiting.updates, w.attempts.length], [0, 2]);
  assert.deepEqual([...w.disk.values()].map(({ content, item }) => [text(content), item.label, item.next]), [['with a secret', 'mine', 0], ['without it', 'mine', 0]]);
  await pass(10_000);
  assert.equal(w.disk.size, 1);
});

test('asked for by hand, a page goes now, even if a newer version has overtaken it', async () => {
  const w = setup();
  await w.queue.start('http://a/');
  const earlier = Date.now();
  await pass(1000);
  // One that waits for its time, and one that has failed for good.
  await w.queue.add(page('http://x/1'), bytes('what Nogon has'));
  await pass(1000);
  await w.queue.add(page('http://x/1', { next: Date.now() + 600_000 }), bytes('newer'));
  w.answer = () => ({ ok: false, code: 'invalid', status: 400 });
  await w.queue.add(page('http://x/2'), bytes('newer'));
  await pass(1000);
  assert.equal(w.queue.find('http://x/2').failed, true);
  w.answer = () => ({ ok: true, status: 201 });
  w.confirmed.clear();
  for (const n of [1, 2]) await w.queue.add(page(`http://x/${n}`, { at: earlier, manual: true }), bytes('older'));
  await pass(1000);
  for (const n of [1, 2]) assert.equal(w.got.get(`http://x/${n}`)?.content, 'newer', String(n));
  assert.equal(w.queue.items.size, 0);
});

test('asked for by hand while it is on its way, a page goes again, past the rules', async () => {
  const w = setup();
  await w.queue.start('http://a/');
  const ruled = { ok: false, code: 'rule', status: 406 };
  const after = (/** @type {any} */ answer) => new Promise((resolve) => setTimeout(resolve, 2000, answer));
  // Nogon's rules don't count for what somebody asked for. It can't know that before it's told.
  w.answer = (/** @type {any} */ { manual }) => after(manual ? { ok: true, status: 201 } : ruled);
  const asked = page('http://x/1');
  await w.queue.add(asked, bytes('p'));
  await pass(1000);
  await w.queue.promote(asked);
  await pass(5000);
  assert.deepEqual([w.got.has('http://x/1'), w.attempts.length, w.outcomes.length], [true, 2, 1]);
  // If it's refused all the same, that's the last word.
  w.answer = () => after(ruled);
  const refused = page('http://x/2');
  await w.queue.add(refused, bytes('p'));
  await pass(1000);
  await w.queue.promote(refused);
  await pass(20_000);
  assert.deepEqual([w.attempts.length, w.outcomes.at(-1).code, w.queue.items.size, w.disk.size], [4, 'rule', 0, 0]);
});

test('a label for a page that two newer versions have overtaken does not wait for the last of them', async () => {
  const w = setup();
  await w.queue.start('http://a/');
  const earlier = Date.now();
  w.answer = () => new Promise((resolve) => setTimeout(resolve, 2000, { ok: true, status: 201 }));
  await pass(1000);
  const next = page('http://x/');
  await w.queue.add(next, bytes('second'));
  await pass(1000);
  await w.queue.add(page('http://x/', { next: Date.now() + 600_000 }), bytes('third'));
  await w.queue.add(page('http://x/', { at: earlier, label: 'mine' }), bytes('first'));
  // `deliver` sends it along as soon as the one that's on its way has arrived.
  assert.equal(next.label, 'mine');
  await pass(5000);
  assert.deepEqual([w.got.get('http://x/').content, w.got.get('http://x/').label, w.queue.items.size], ['second', 'mine', 1]);
});

test('later versions are counted apart and listed last', async () => {
  const w = setup({ deliver: () => new Promise(() => {}) });
  await w.queue.start('http://a/');
  await w.queue.add(page('http://x/1'), bytes('sent'));
  await w.queue.add(page('http://x/3'), bytes('waits'));
  await pass(10);
  await w.queue.add(page('http://x/4', { next: Date.now() + 1000 }), bytes('later'));
  const { waiting } = w.queue.status();
  assert.deepEqual([waiting.count, waiting.updates, waiting.items.map((/** @type {Item} */ i) => i.url)], [2, 1, ['http://x/3', 'http://x/4']]);
  assert.equal(w.queue.onItsWay('http://x/1', 'page')?.url, 'http://x/1');
  assert.equal(w.queue.onItsWay('http://x/3', 'page'), undefined);
  await pass(1000);
  assert.equal(w.queue.status().waiting.updates, 0);
});

test('an alarm is never set for a moment that has passed', async () => {
  const w = setup();
  await w.queue.start('http://a/');
  w.answer = () => new Promise((resolve) => setTimeout(() => resolve({ ok: true, status: 201 }), 30_000));
  for (const n of [1, 2, 3, 4]) await w.queue.add(page(`http://x/${n}`, { next: Date.now() - 1000 }), bytes('p'));
  w.wakes = 0;
  await pass(20_000);
  assert.ok(w.wakes < 5, `${w.wakes} alarms`);
});

test('after a stop halfway the page is sent again', async () => {
  const w = setup();
  await w.queue.start('http://a/');
  w.answer = () => new Promise(() => {});
  await w.queue.add(page('http://x/'), bytes('p'));
  await pass(1000);
  assert.ok(w.at > Date.now() && w.at <= Date.now() + 60_000, 'an alarm looks in on it');
  w.answer = () => ({ ok: true, status: 201 });
  await w.restart(false);
  await pass(1000);
  assert.equal(w.got.size, 1);
  assert.equal(w.disk.size, 0);
});

// The promise the whole extension rests on, tried in many ways: whatever the server, the disk and the user do,
// every page that wasn't discarded arrives in its newest version once things are fine again, and no opened search
// result is left over either. SEEDS=5000 tries more of them, SEEDS=1001-2000 a part.
test('no page is ever lost, whatever happens', async () => {
  mock.method(console, 'error', () => {});
  const [last, first = 1] = (process.env.SEEDS ?? '150').split('-').map(Number).reverse();
  for (let seed = first; seed <= last; seed++) {
    let state = seed * 2654435761 % 2 ** 32;
    const random = () => { state = (state * 1664525 + 1013904223) % 2 ** 32; return state / 2 ** 32; };
    const pick = (/** @type {any[]} */ list) => list[Math.floor(random() * list.length)];
    // In half of the runs the server has several addresses, and which of them lead to it changes.
    const several = random() < 0.5;
    const bases = several ? ['http://a/', 'http://b/', 'http://c/'] : ['http://a/'];
    let ways = bases;
    const w = setup({ several: () => several });
    const linkCodes = ['refused', 'timeout', 'broken', 'gateway', 'busy', 'auth', 'network', 'not-nogon'];
    let mood = 'fine';
    w.alive = async (/** @type {string} */ base) => {
      const way = bases.find((at) => ways.includes(at) && (!base || base === at));
      await later(way ? random() * 1000 : several ? 8000 : random() * 3000);
      return way && (['fine', 'errors', 'strict', 'ruled'].includes(mood) || (mood === 'flaky' && random() < 0.5)) ? { ok: true, status: 200, base: way } : { ...down(pick(linkCodes)), base: base ?? pick(bases) };
    };
    w.answer = async (/** @type {any} */ { manual }, /** @type {string} */ content, /** @type {any} */ how) => {
      how.onProgress(5, 10, 'upload');
      // Where nobody is, it may look as if everything was sent. Requests have a limit for that.
      if (!ways.includes(how.base)) {
        if (random() < 0.5) return later(30_000, { ok: false, code: 'timeout', status: 0 });
        how.onProgress(10, 10, 'answer');
        return later(300_000, { ok: false, code: 'slow', status: 0 });
      }
      await new Promise((resolve) => setTimeout(resolve, random() * 2000));
      how.onProgress(10, 10, 'answer');
      await new Promise((resolve) => setTimeout(resolve, random() * (random() < 0.1 ? 90_000 : 2000)));
      if (mood === 'fine') return { ok: true, status: 201 };
      if (mood === 'ruled') return manual ? { ok: true, status: 201 } : { ok: false, code: 'rule', status: 406 };
      if (mood === 'strict') return content.length > 6 ? { ok: false, code: 'too-large', status: 413, limit: 7 } : { ok: true, status: 201 };
      if (mood === 'errors') return { ok: false, code: pick(['server-error', 'slow']), status: 500 };
      if (mood === 'flaky' && random() < 0.5) return { ok: true, status: 201 };
      return { ok: false, code: pick(linkCodes), status: 0 };
    };
    // The disk takes its time, is full now and then, and forgets what was going on when the background stops.
    let full = false;
    let unread = false;
    /** Whether something is still there that should have been removed. */
    let stuck = false;
    let lives = 0;
    /** Addresses of the opened search results, which no page uses. */
    let searches = 0;
    /** When Firefox was started last. No page is older. */
    let started = 0;
    /** What should be there in the end. @type {Map<string, { content: string, at: number, label?: string, unsure?: boolean, refused?: boolean }>} */
    const latest = new Map();
    /** What was asked for by hand and kept out by a rule all the same. @type {string[]} */
    const ignored = [];
    w.ruledOut = (/** @type {any} */ { url, at, manual }) => {
      if (manual) ignored.push(url);
      const known = latest.get(url);
      // What was chosen for it is gone with it, unless a newer version is there already.
      if (known?.at === at) Object.assign(known, { refused: true, unsure: true });
    };
    for (const [name, work] of Object.entries(w.outside.store)) {
      w.outside.store[name] = async (/** @type {any[]} */ ...given) => {
        const life = lives;
        if (random() < 0.3) await new Promise((resolve) => setTimeout(resolve, random() * 400));
        if (life !== lives) return new Promise(() => {});
        if (name === 'items') unread = full;
        if (name === 'remove') stuck = full;
        if (full && name !== 'content') throw new Error('QuotaExceededError');
        return work(...given);
      };
    }
    /** Waits for something the disk has a part in. The clock has to go on for that. @param {Promise<unknown>} work */
    const settle = async (work) => {
      let done = false;
      void work.finally(() => { done = true; });
      while (!done) await pass(50);
    };
    const restart = async (/** @type {boolean} */ onlyBackground) => {
      lives++;
      // A label that can't be read now is lost if a newer version arrives without it. That's accepted.
      if (full) for (const known of latest.values()) known.unsure = true;
      // If Firefox is closed while the disk is full, an older version that couldn't be removed comes back and is sent
      // again. Nothing could be written down against that. So here it's closed only while the disk is fine.
      const closed = !onlyBackground && !full && !stuck && !unread;
      await settle(w.restart(!closed));
      if (closed) started = Date.now();
    };
    await settle(w.queue.start('http://a/'));
    for (let i = 0; i < 60; i++) {
      const roll = random();
      if (roll < 0.5) {
        // About one in eight of the additions is an opened search result, under an address of its own. It is never
        // asked for by hand and needs no entry in `latest`.
        if (random() < 1 / 8) {
          const adding = w.queue.add(page(`http://s/${++searches}`, { kind: 'search', hash: '', length: 0, manual: false }), bytes('s'));
          if (random() < 0.7) await settle(adding);
        } else {
          const url = `http://x/${Math.floor(random() * 12)}`;
          const content = `${String(i).padStart(3, '0')}rd version of ${url}`;
          // Now and then one takes long to get here.
          const at = Math.max(started, Date.now() - (random() < 0.1 ? random() * 5000 : 0));
          const known = latest.get(url);
          if (!(w.confirmed.get(url) >= at || (known && known.at > at))) latest.set(url, { ...known, content, at, refused: false });
          // Nogon has it already or is getting it, so this version may have to wait for its time.
          const next = (w.got.has(url) || w.queue.onItsWay(url, 'page')) && random() < 0.4 ? Date.now() + random() * 120_000 : 0;
          const adding = w.queue.add(page(url, { at, manual: random() < 0.2, next }), bytes(content));
          if (random() < 0.7) await settle(adding);
        }
      } else if (roll < 0.58) mood = pick(['fine', 'away', 'errors', 'flaky', 'strict', 'ruled']);
      else if (roll < 0.62) ways = bases.filter(() => !several || random() < 0.5);
      else if (roll < 0.69) {
        await pass(500, 50);
        // What isn't on disk yet can't survive this.
        if (!w.queue.fragile && [...w.queue.items.values()].every((item) => item.stored)) await restart(random() < 0.5);
      } else if (roll < 0.76 && w.queue.items.size) {
        const item = pick([...w.queue.items.values()]);
        const known = latest.get(item.url);
        // An older version that can't be read now would come back after this. That's accepted, too.
        if (random() < 0.5 && !unread) {
          const discarding = w.queue.discard([...w.queue.items.values()].filter((o) => o.url === item.url).map((o) => o.id));
          latest.delete(item.url);
          w.got.delete(item.url);
          if (random() < 0.5) await settle(discarding);
        } else if (!full && known) {
          known.label = `label ${i}`;
          await settle(w.queue.relabel(w.queue.find(item.url), known.label));
        }
      } else if (roll < 0.79) void pick([() => w.queue.retry(), () => w.queue.insist(), () => w.queue.nudge()])();
      else if (roll < 0.81 && w.queue.items.size) {
        // Search history is never asked for by hand.
        const waiting = [...w.queue.items.values()].filter((item) => item.kind !== 'search');
        if (waiting.length) void w.queue.promote(pick(waiting));
      }
      else if (roll < 0.84) void w.queue.reset(pick(bases));
      else if (roll < 0.88) full = !full;
      else await pass(random() * 40_000, 1000);
      assert.ok(w.busiest <= 2, `seed ${seed}: ${w.busiest} at once`);
      assert.equal(w.twice, false, `seed ${seed}: the same page twice at once`);
      assert.deepEqual(ignored, [], `seed ${seed}: asked for by hand, and still kept out by a rule`);
      // The popup calls these saved. It shows no search history, so nothing calls that saved.
      for (const item of w.queue.items.values()) {
        if (item.kind === 'search') continue;
        if (isUpdate(item, Date.now())) assert.ok(w.got.has(item.url) || w.queue.onItsWay(item.url, 'page'), `seed ${seed}: ${item.url} is called saved, but Nogon does not have it`);
      }
    }
    mood = 'fine';
    if (!ways.length) ways = [pick(bases)];
    full = false;
    // Once with what's in memory, and once more with what couldn't be read when the background started last.
    for (const again of [false, true]) {
      if (again) await restart(true);
      await pass(500, 50);
      void w.queue.retry();
      for (let i = 0; i < 300 && w.queue.items.size; i++) await pass(5000);
      // The last ones are still being removed.
      await pass(1000);
    }
    for (const [url, { content, label, unsure, refused }] of latest) {
      if (refused) continue;
      const got = w.got.get(url);
      assert.ok(got, `seed ${seed}: ${url} never arrived`);
      assert.ok(content.startsWith(got.content), `seed ${seed}: "${got.content}" arrived last instead of "${content}"`);
      if (!unsure) assert.equal(got.label, label, `seed ${seed}: the label of ${url}`);
    }
    assert.equal(w.queue.items.size, 0, `seed ${seed}: ${w.queue.items.size} left over`);
    assert.equal(w.disk.size, 0, `seed ${seed}: ${w.disk.size} left on disk`);
    assert.equal(w.mixedUp, 0, `seed ${seed}: an entry on disk doesn't fit its content`);
    mock.timers.reset();
    mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_700_000_000_000 });
  }
});

// A full queue drops search history before any page. The queue reports a dropped page in `dropped`, but a search
// item dropped by the same trim only shows by comparing the queue before and after, so the rule is checked after
// every step: when a page was dropped, no search item that could have been dropped instead was left. One on its way
// right now can't be dropped, and the queue says which are. The server is away while the queue fills, so nothing is
// on its way and every addition is waited for. SEEDS=1001-2000 tries a part.
test('pages make room only when no search history is left to drop', async () => {
  mock.method(console, 'error', () => {});
  const [last, first = 1] = (process.env.SEEDS ?? '150').split('-').map(Number).reverse();
  for (let seed = first; seed <= last; seed++) {
    let state = seed * 2654435761 % 2 ** 32;
    const random = () => { state = (state * 1664525 + 1013904223) % 2 ** 32; return state / 2 ** 32 };
    const w = setup({ maxCount: 6, maxStored: 12 });
    w.alive = w.answer = () => down('refused');
    /** Waits for something the disk has a part in. @param {Promise<unknown>} work */
    const settle = async (work) => {
      let done = false;
      void work.finally(() => { done = true; });
      while (!done) await pass(50);
    };
    await settle(w.queue.start('http://a/'));
    // Away for good until the end, so nothing is ever on its way while the queue fills.
    await settle(w.queue.check());
    assert.equal(w.queue.link.state, 'down');
    let searches = 0;
    for (let i = 0; i < 40; i++) {
      const droppedBefore = w.queue.dropped;
      const roll = random();
      if (roll < 0.6) {
        // A mix of pages and opened search results, asked for by hand or not.
        if (random() < 0.35) await settle(w.queue.add(page(`http://s/${++searches}`, { kind: 'search', hash: '', length: 0, manual: false }), bytes('s')));
        else await settle(w.queue.add(page(`http://x/${Math.floor(random() * 8)}`, { manual: random() < 0.3 }), bytes('x'.repeat(1 + Math.floor(random() * 4)))));
      } else if (roll < 0.8) void w.queue.retry();
      else await pass(random() * 20_000, 500);
      if (w.queue.dropped > droppedBefore) {
        for (const item of w.queue.items.values()) {
          if (item.kind === 'search') assert.ok(w.queue.sending.has(item.id), `seed ${seed}: a page was dropped while ${item.url} was left that could have been dropped instead`);
        }
      }
    }
    // Once things are fine again, whatever is left goes out.
    w.alive = () => ({ ok: true, status: 200, base: 'http://a/' });
    w.answer = () => ({ ok: true, status: 201 });
    void w.queue.retry();
    for (let i = 0; i < 300 && w.queue.items.size; i++) await pass(5000);
    assert.equal(w.queue.items.size, 0, `seed ${seed}: ${w.queue.items.size} left over`);
    assert.equal(w.disk.size, 0, `seed ${seed}: ${w.disk.size} left on disk`);
    mock.timers.reset();
    mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_700_000_000_000 });
  }
});
