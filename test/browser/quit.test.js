// Firefox quits, and what was open or waiting has to be there after the next start.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fakeNogon, website } from './lib/servers.js';
import { missing, open, sleep, start, until } from './lib/setup.js';

describe('when Firefox quits', { skip: missing, timeout: 250_000 }, () => {
  /** An extension that isn't signed is installed for one session only. Told so, Firefox keeps its storage all the same. */
  const KEEP = { 'extensions.webextensions.keepStorageOnUninstall': true, 'extensions.webextensions.keepUuidOnUninstall': true };
  /** @type {Awaited<ReturnType<typeof website>>} */ let site;
  /** @type {Awaited<ReturnType<typeof fakeNogon>>} */ let nogon;
  /** @type {string[]} */ const profiles = [];
  /** @type {{ quit(): Promise<void> } | undefined} */ let running;
  before(async () => { [site, nogon] = await Promise.all([website(), fakeNogon()]); });
  after(async () => {
    await running?.quit();
    await Promise.all([site?.close(), nogon?.close()]);
    for (const profile of profiles) rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  /** Firefox with a profile of its own, and a way to quit it and start it again. @param {Record<string, unknown>} [more] */
  const begin = async (more) => {
    const profile = mkdtempSync(join(tmpdir(), 'profile-'));
    profiles.push(profile);
    const options = { profile, prefs: { ...KEEP, ...more } };
    const browser = await open({ settings: { address: nogon.base }, ...options });
    running = browser.firefox;
    const restart = async (between = async () => {}) => {
      await browser.firefox.exit();
      running = undefined;
      await between();
      running = await start(options);
    };
    return { browser, restart, end: async () => { await running?.quit(); running = undefined; } };
  };
  const at = (/** @type {string} */ path) => nogon.stored.filter((r) => (r.body.url ?? r.body.document?.url) === site.base + path);
  const arrives = (/** @type {string} */ path, text = '') => until(`/${path} to arrive ${text}`, () => at(path).some((r) => !text || r.body.html.includes(text)));

  test('pages that wait for Nogon are sent after the next start', async () => {
    const { browser, restart, end } = await begin();
    await nogon.stop();
    for (const path of ['one', 'two', 'paper']) {
      await browser.visit(site.base + path);
      await until(`/${path} to be kept`, async () => (await browser.storage()).status.waiting.items.some((/** @type {Item} */ { url }) => url === site.base + path));
    }
    await restart(() => nogon.start());
    for (const path of ['one', 'two', 'paper']) await arrives(path);
    await end();
  });

  test('what pages in sight had to say last is not lost', async () => {
    const { browser: { firefox }, restart, end } = await begin();
    const paths = ['live?one', 'live?two', 'big?mb=1'];
    for (const path of paths) {
      await firefox.switchTo(await firefox.newTab('window'));
      await firefox.go(site.base + path);
      await arrives(path);
      await firefox.run((words) => { /** @type {HTMLElement} */ (document.querySelector('p')).textContent = words; }, `The last words. ${'More words. '.repeat(30)}`);
    }
    await restart();
    for (const path of paths) await arrives(path, 'The last words');
    await end();
  });

  test('nor if the background was asleep', async () => {
    // Longer than the pause between two signs of life.
    const { browser, restart, end } = await begin({ 'extensions.background.idle.timeout': 15_000 });
    const awake = () => browser.within(() => !!/** @type {any} */ (globalThis).browser.extension.getBackgroundPage());
    await browser.visit(`${site.base}live?read`);
    await arrives('live?read');
    const start = Date.now();
    // The looks after 5 and 20 seconds are over by then. The next is due after a minute.
    await sleep(31_500);
    assert.equal(await awake(), false, 'nothing is new, so nothing keeps it awake');
    await browser.firefox.run((words) => { /** @type {HTMLElement} */ (document.querySelector('p')).textContent = words; }, `The last words. ${'More words. '.repeat(30)}`);
    await until('it to wake up', awake, 3000);
    // Waking it takes longer than Firefox waits when it quits, so it has to stay awake.
    await sleep(start + 49_500 - Date.now());
    assert.equal(await awake(), true);
    assert.equal(at('live?read').length, 1);
    await restart();
    await arrives('live?read', 'The last words');
    await end();
  });
});
