// What happens when Nogon is away, slow, broken or refuses a page. The one rule: pages aren't lost.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { fakeNogon, website } from './lib/servers.js';
import { missing, open, sleep, until } from './lib/setup.js';

describe('when Nogon is in trouble', { skip: missing, timeout: 100_000 }, () => {
  /** @type {Awaited<ReturnType<typeof website>>} */ let site;
  /** @type {Awaited<ReturnType<typeof fakeNogon>>} */ let nogon;
  /** @type {Awaited<ReturnType<typeof open>>} */ let browser;
  before(async () => {
    [site, nogon] = await Promise.all([website(), fakeNogon({ token: 'right', limit: 3_000_000 })]);
    browser = await open({ settings: { address: nogon.base, token: 'right' } });
  });
  after(async () => { await browser?.close(); await Promise.all([site?.close(), nogon?.close()]); });

  const at = (/** @type {string} */ path) => nogon.stored.filter((r) => (r.body.url ?? r.body.document?.url) === site.base + path);
  const tried = (/** @type {string} */ path) => nogon.attempts.filter((r) => (r.body.url ?? r.body.document?.url) === site.base + path).length;
  const arrives = (/** @type {string} */ path, /** @type {number} */ ms) => until(`/${path} to arrive`, () => at(path)[0], ms);
  const status = async () => (await browser.storage()).status;
  /** @param {(status: Status) => unknown} check @param {string} what @param {number} [ms] */
  const reaches = (what, check, ms) => until(what, async () => { const now = await status(); return check(now) && now; }, ms);

  test('pages opened while it is down arrive once it is back, even if the extension was restarted', async () => {
    await nogon.stop();
    for (const path of ['down1', 'down2', 'down3']) {
      const tab = await browser.visit(site.base + path);
      await reaches(`${path} to be kept`, ({ waiting }) => waiting.items.some((i) => i.url.endsWith(path)));
      await browser.shut(tab);
    }
    const { link, waiting } = await status();
    assert.equal(waiting.count, 3);
    assert.equal(link.code, 'refused');
    await browser.restart();
    await reaches('the pages to be back', (s) => s.waiting.count === 3);
    await nogon.start();
    for (const path of ['down1', 'down2', 'down3']) await arrives(path, 40_000);
    assert.deepEqual(['down1', 'down2', 'down3'].map((path) => at(path).length), [1, 1, 1]);
  });

  test('a page it fails on waits by itself while others go through, and is retried', async () => {
    nogon.mood = ({ body }) => body.url?.endsWith('sour') ? 500 : undefined;
    const sour = await browser.visit(`${site.base}sour`);
    await until('the first attempt', () => tried('sour') === 1);
    const sweet = await browser.visit(`${site.base}sweet`);
    await arrives('sweet', 6000);
    const { waiting, link } = await reaches('the reason to be noted', (s) => s.waiting.items[0]?.code);
    assert.equal(waiting.items[0].code, 'server-error');
    assert.equal(waiting.items[0].detail, 'something went wrong');
    assert.equal(link.state, 'ok');
    nogon.mood = undefined;
    await arrives('sour', 25_000);
    assert.equal(tried('sour'), 2);
    await browser.shut(sour);
    await browser.shut(sweet);
  });

  test('a connection cut during the upload is made up for', async () => {
    nogon.mood = 'cut';
    const tab = await browser.visit(`${site.base}big?mb=2`);
    await reaches('the failure to be noted', (s) => s.waiting.items[0]?.code === 'broken');
    nogon.mood = undefined;
    await browser.send('retry');
    await arrives('big?mb=2', 10_000);
    await browser.shut(tab);
  });

  test('a page over the limit arrives without pictures, and a longer one as plain text', async () => {
    const pictures = await browser.visit(`${site.base}pictures?n=400`);
    const { html } = (await arrives('pictures?n=400', 15_000)).body;
    assert.match(html, /Words between pictures/);
    assert.ok(!html.includes('<svg'));
    await browser.shut(pictures);
    const long = await browser.visit(`${site.base}big?mb=2.98`);
    const { body } = await arrives('big?mb=2.98', 15_000);
    assert.ok(body.html === undefined ? body.text.length > 1e6 : body.html.length < 3e6);
    assert.equal(nogon.attempts.filter((r) => JSON.stringify(r.body).length > 3_000_000).length, 0, 'the limit is known, so nothing is sent in vain');
    await browser.shut(long);
  });

  test('a lower limit than announced is handled as well', async () => {
    nogon.limit = 50_000;
    const tab = await browser.visit(`${site.base}pictures?n=20`);
    await arrives('pictures?n=20', 15_000);
    assert.equal(tried('pictures?n=20'), 2);
    nogon.limit = 3_000_000;
    await browser.shut(tab);
  });

  test('a PDF over the limit is not sent, and that is said', async () => {
    const tab = await browser.visit(`${site.base}thick`);
    const recent = await until('the outcome', async () => (await browser.storage()).recent?.find((/** @type {any} */ o) => o.url.endsWith('thick')));
    assert.equal(recent.code, 'too-large');
    assert.equal(tried('thick'), 0);
    await browser.shut(tab);
  });

  test('refusals are final and say why', async () => {
    for (const [path, status, code] of /** @type {const} */ ([['ruled', 406, 'rule'], ['private', 422, 'sensitive']])) {
      nogon.mood = status;
      const tab = await browser.visit(site.base + path);
      const recent = await until('the refusal to be noted', async () => (await browser.storage()).recent?.find((/** @type {any} */ o) => o.url.endsWith(path)));
      assert.equal(recent.code, code);
      await reaches('nothing to be waiting', ({ waiting, sending }) => !waiting.count && !sending.length, 2000);
      await browser.shut(tab);
      assert.equal(tried(path), 1);
    }
    nogon.mood = undefined;
  });

  test('a page asked for while it’s on its way gets past the rules', async () => {
    const url = `${site.base}wanted`;
    /** @type {(value?: unknown) => void} */ let answer = () => {};
    const waits = new Promise((resolve) => { answer = resolve; });
    // The rule was made elsewhere, so nobody here knows it yet.
    nogon.mood = async ({ body }) => { if (!body.metadata?.ignore_skip_rules) return waits.then(() => 406); };
    const tab = await browser.visit(url);
    await until('it to be on its way', () => tried('wanted'));
    assert.deepEqual(await browser.send('save', { tabId: await browser.idOf(url) }), { ok: true });
    answer();
    await arrives('wanted');
    assert.equal(tried('wanted'), 2);
    assert.equal((await browser.storage()).recent?.some((/** @type {any} */ o) => o.url === url && o.code), false, 'nobody is told that a rule kept it out');
    nogon.mood = undefined;
    await browser.shut(tab);
  });

  test('a reload of the server is waited out', async () => {
    nogon.mood = 503;
    const tab = await browser.visit(`${site.base}reloading`);
    await until('the first attempt', () => tried('reloading') === 1);
    nogon.mood = undefined;
    await arrives('reloading', 25_000);
    await browser.shut(tab);
  });

  test('a changed token stops the queue once and says so, and the right one lets it go on', async () => {
    nogon.token = 'new';
    const first = await browser.visit(`${site.base}locked1`);
    await reaches('the token to be refused', (s) => s.link.code === 'auth');
    const second = await browser.visit(`${site.base}locked2`);
    await reaches('both pages to be kept', (s) => s.waiting.count === 2);
    assert.equal(tried('locked1') + tried('locked2'), 1);
    const answer = await browser.send('connect', { addresses: [nogon.base], token: 'new', headers: [] });
    assert.equal(answer.ok, true);
    await arrives('locked1', 6000);
    await arrives('locked2', 6000);
    await browser.shut(first);
    await browser.shut(second);
  });

  test('progress is real while the upload runs', async () => {
    // On one and the same computer the system passes on up to half a megabyte at once, so it takes a big page to see steps.
    Object.assign(nogon, { mood: 'slow', rate: 1500, limit: 40_000_000 });
    await browser.send('connect', { addresses: [nogon.base], token: nogon.token, headers: [] });
    const tab = await browser.visit(`${site.base}big?mb=8`);
    /** @type {number[]} */
    const shares = [];
    await until('the page to arrive', async () => {
      const [sending] = (await status()).sending;
      if (sending?.stage === 'upload' && sending.sent) shares.push(sending.sent / sending.total);
      return at('big?mb=8').length;
    }, 25_000);
    nogon.mood = undefined;
    const steps = new Set(shares.map((s) => s.toFixed(2))).size;
    assert.ok(steps > 4, `saw ${steps} steps: ${shares.map((s) => s.toFixed(2))}`);
    assert.ok(shares.every((share, i) => !i || share >= shares[i - 1]));
    await browser.shut(tab);
  });

  test('the extension reports no errors of its own', async () => {
    assert.deepEqual(await browser.problems(), []);
  });
});
