// The last state of a page: it arrives however the page is left.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { fakeNogon, website } from './lib/servers.js';
import { missing, open, sleep, until } from './lib/setup.js';

describe('leaving pages', { skip: missing, timeout: 100_000 }, () => {
  /** @type {Awaited<ReturnType<typeof website>>} */ let site;
  /** @type {Awaited<ReturnType<typeof fakeNogon>>} */ let nogon;
  /** @type {Awaited<ReturnType<typeof open>>} */ let browser;
  before(async () => {
    [site, nogon] = await Promise.all([website(), fakeNogon()]);
    browser = await open({ settings: { address: nogon.base } });
  });
  after(async () => { await browser?.close(); await Promise.all([site?.close(), nogon?.close()]); });

  const at = (/** @type {string} */ path) => nogon.stored.filter((r) => (r.body.url ?? r.body.document?.url) === site.base + path);
  /** @param {string} path @param {string} text @param {number} [ms] */
  const arrives = (path, text, ms) => until(`/${path} to arrive with "${text}"`, () => at(path).some((r) => r.body.html.includes(text)), ms);
  /** Whether Firefox waits for a page when its tab is closed. @param {string} path */
  const waits = (path) => browser.inFirefox((url) => [.../** @type {any} */ (globalThis).gBrowser.browsers].find((b) => b.currentURI.spec === url)?.hasBeforeUnload, site.base + path);
  /** Keeps the background busy, the way a big page or a slow start does. */
  const busy = async () => {
    await browser.within(() => { setTimeout(() => { for (const end = Date.now() + 3500; Date.now() < end;); }, 50); });
    // Some pages load faster than that.
    await sleep(200);
  };

  test('what changed right after a page was saved is not lost when it is left', async () => {
    const { firefox } = browser;
    /** Each in a window of its own, so that all of them are in sight. @type {Record<string, string>} */
    const tabs = {};
    for (const path of ['live?moved', 'live?hidden', 'live?closed']) {
      tabs[path] = await firefox.newTab('window');
      await firefox.switchTo(tabs[path]);
      await firefox.go(site.base + path);
    }
    for (const path of Object.keys(tabs)) await arrives(path, 'First version');
    let words = 20;
    for (const text of ['Second version', 'Third version', 'Last version']) {
      words *= 2;
      for (const path of Object.keys(tabs)) {
        await firefox.switchTo(tabs[path]);
        await firefox.run((t) => /** @type {any} */ (globalThis).change(t), `${text}. ${'More words. '.repeat(words)}`);
      }
      if (text !== 'Last version') for (const path of Object.keys(tabs)) await arrives(path, text, 25_000);
    }
    await firefox.switchTo(tabs['live?moved']);
    await firefox.go(`${site.base}elsewhere`);
    await firefox.switchTo(tabs['live?closed']);
    await firefox.close();
    await firefox.switchTo(tabs['live?hidden']);
    await firefox.switchTo(await firefox.newTab());
    for (const path of Object.keys(tabs)) await arrives(path, 'Last version', 4000);
    // Nogon would forget the icon of a page that comes without it. The tab shows another page by now, or is gone.
    for (const path of Object.keys(tabs)) assert.match(Buffer.from(at(path).at(-1)?.body.favicon?.split(',')[1] ?? '', 'base64').toString(), /crimson/, path);
  });

  test('Firefox waits for a page while it has something to hand over, and only then', async () => {
    // Closing a tab without animation, it threw away 3 to 7 of 100 last messages from pages it didn't wait for.
    const { firefox } = browser;
    const change = (/** @type {string} */ name, /** @type {number} */ words) => firefox.run((t) => /** @type {any} */ (globalThis).change(t), `${name} version. ${'More words. '.repeat(words)}`);
    const loading = await browser.visit(`${site.base}slow?waits`);
    await until('Firefox to wait for a page that isn’t saved yet', () => waits('slow?waits'), 3000);
    await browser.shut(loading);
    const tab = await browser.visit(`${site.base}live?waits`);
    await arrives('live?waits', 'First version');
    assert.equal(await waits('live?waits'), false, 'all of it is saved');
    await change('Second', 20);
    await until('Firefox to wait for what’s new', () => waits('live?waits'), 1000);
    await arrives('live?waits', 'Second version', 25_000);
    assert.equal(await waits('live?waits'), false, 'that’s saved, too');
    await change('Third', 60);
    const next = await browser.visit(`${site.base}live?next`);
    // It takes a moment to put a tab out of sight.
    await until('pages out of sight to hold up nothing', async () => await waits('live?waits') === false, 3000);
    await browser.shut(next);
    await browser.shut(tab);
  });

  test('what changes within a web component counts, too', async () => {
    const tab = await browser.visit(`${site.base}nested`);
    await arrives('nested', 'Loading…');
    await browser.firefox.run((t) => /** @type {any} */ (globalThis).change(t), `The content of the app. ${'More words. '.repeat(20)}`);
    await browser.shut(tab);
    await arrives('nested', 'The content of the app.', 3000);
  });

  test('so does an element that becomes one after the page was saved', async () => {
    const tab = await browser.visit(`${site.base}upgraded`);
    await arrives('upgraded', 'Outside.');
    assert.equal(await waits('upgraded'), false);
    await browser.firefox.run(() => /** @type {any} */ (globalThis).upgrade());
    await until('Firefox to wait for the page', () => waits('upgraded'), 1000);
    await browser.shut(tab);
    await arrives('upgraded', 'Inside at last.', 3000);
  });

  test('a page that is left before the background gets round to it is not lost', async () => {
    const { firefox } = browser;
    const tabs = [await firefox.newTab('window'), await firefox.newTab('window')];
    await firefox.switchTo(tabs[0]);
    await busy();
    await firefox.go(`${site.base}seen-long-enough`);
    await until('it to load', () => firefox.run(() => location.pathname === '/seen-long-enough' && document.readyState === 'complete').catch(() => false));
    await sleep(1300);
    await firefox.close();
    await firefox.switchTo(tabs[1]);
    await arrives('seen-long-enough', 'Unique text', 8000);
    await busy();
    await firefox.go(`${site.base}only-glanced-at`);
    await until('it to load', () => firefox.run(() => location.pathname === '/only-glanced-at' && document.readyState === 'complete').catch(() => false));
    await firefox.close();
    await firefox.switchTo(browser.first);
    await sleep(5000);
    assert.equal(at('only-glanced-at').length, 0);
  });

  test('nor is one that is put away and looked at again before that', async () => {
    const { firefox } = browser;
    await browser.send('settings', { changes: { delay: 3 } });
    const tab = await firefox.newTab();
    await firefox.switchTo(tab);
    await busy();
    await firefox.go(`${site.base}glanced-at-twice`);
    await until('it to load', () => firefox.run(() => location.pathname === '/glanced-at-twice' && document.readyState === 'complete').catch(() => false));
    await firefox.switchTo(browser.first);
    // Firefox takes a moment to put a tab out of sight.
    await sleep(1000);
    await firefox.switchTo(tab);
    await arrives('glanced-at-twice', 'Unique text', 10_000);
    await browser.shut(tab);
    await browser.send('settings', { changes: { delay: 1 } });
  });

  test('a PDF that is still being read when its tab moves on or closes changes nothing about that tab', async () => {
    const reading = (/** @type {number} */ id) => until('the PDF to be read once more', async () => (await browser.storage()).tabs[id]?.reading);
    const closed = await browser.visit(`${site.base}long.pdf?closed`);
    await reading(await browser.idOf(`${site.base}long.pdf?closed`));
    await browser.shut(closed);
    const tab = await browser.visit(`${site.base}long.pdf`);
    const id = await browser.idOf(`${site.base}long.pdf`);
    await reading(id);
    await browser.firefox.go(`${site.base}after-the-paper`);
    for (const path of ['long.pdf?closed', 'long.pdf', 'after-the-paper']) await until(`/${path} to arrive`, () => at(path).length);
    assert.equal((await browser.storage()).tabs[id].key, `${site.base}after-the-paper`);
    await browser.shut(tab);
  });

  test('a page asked for before it is complete is saved at once, and again when it is', async () => {
    await browser.send('settings', { changes: { auto: false } });
    const tab = await browser.visit(`${site.base}filling`);
    const id = await browser.idOf(`${site.base}filling`);
    assert.equal((await browser.send('save', { tabId: id })).ok, true);
    await arrives('filling', 'Loading…', 3000);
    await arrives('filling', 'The whole story', 8000);
    await browser.shut(tab);
    // Also if it never gets to be complete.
    const other = await browser.visit(`${site.base}filling?left`);
    assert.equal((await browser.send('save', { tabId: await browser.idOf(`${site.base}filling?left`) })).ok, true);
    await until('it to fill in', () => browser.firefox.run(() => /The whole story/.test(document.body.innerText)));
    await browser.shut(other);
    await arrives('filling?left', 'The whole story');
    await browser.send('settings', { changes: { auto: true } });
  });

  test('nothing is remembered about closed tabs', async () => {
    const left = await browser.within(async () => {
      const { browser } = /** @type {any} */ (globalThis);
      const [{ tabs }, open] = await Promise.all([browser.storage.session.get('tabs'), browser.tabs.query({})]);
      return Object.entries(tabs).filter(([id]) => !open.some((/** @type {any} */ tab) => String(tab.id) === id)).map(([, { url }]) => url);
    });
    assert.deepEqual(left, []);
  });

  test('the extension reports no errors of its own', async () => {
    assert.deepEqual(await browser.problems(), []);
  });
});
