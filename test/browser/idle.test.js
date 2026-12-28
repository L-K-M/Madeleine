// Firefox stops the background after 30 idle seconds. Neither uploads nor waiting pages may suffer.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { fakeNogon, website } from './lib/servers.js';
import { missing, open, sleep, until } from './lib/setup.js';

describe('a background that is stopped when idle', { skip: missing, timeout: 100_000 }, () => {
  /** @type {Awaited<ReturnType<typeof website>>} */ let site;
  /** @type {Awaited<ReturnType<typeof fakeNogon>>} */ let nogon;
  /** @type {Awaited<ReturnType<typeof open>>} */ let browser;
  before(async () => {
    [site, nogon] = await Promise.all([website(), fakeNogon()]);
    browser = await open({ settings: { address: nogon.base } });
  });
  after(async () => { await browser?.close(); await Promise.all([site?.close(), nogon?.close()]); });

  const at = (/** @type {string} */ path) => nogon.stored.filter((r) => (r.body.url ?? r.body.document?.url) === site.base + path);
  /** @param {string} path @param {(body: any) => boolean} [which] @param {number} [ms] */
  const arrives = (path, which = () => true, ms) => until(`/${path} to arrive`, () => at(path).find((r) => which(r.body)), ms);

  const stopped = () => until('the background to be stopped', () => browser.within(() => !/** @type {any} */ (globalThis).browser.extension.getBackgroundPage()), 20_000);

  test('an answer that takes longer than Firefox lets the background idle still counts', async () => {
    nogon.mood = 'late';
    nogon.delay = 40_000;
    const tab = await browser.visit(`${site.base}patience`);
    await until('the page to be sent', () => nogon.attempts.some((r) => r.body.url?.endsWith('patience')));
    nogon.mood = undefined;
    // Nothing else may keep the background busy meanwhile.
    await sleep(38_000);
    await arrives('patience', undefined, 15_000);
    await until('the queue to be empty', async () => { const { status } = await browser.storage(); return !status.sending.length && !status.waiting.count; });
    assert.equal(nogon.attempts.filter((r) => r.body.url?.endsWith('patience')).length, 1);
    await browser.shut(tab);
  });

  test('pages that wait are sent although the background was stopped in between', async () => {
    await browser.close();
    browser = await open({ settings: { address: nogon.base }, prefs: { 'extensions.background.idle.timeout': 5000 } });
    await nogon.stop();
    const tab = await browser.visit(`${site.base}asleep`);
    await until('the page to be kept', async () => (await browser.storage()).status.waiting.count === 1);
    await stopped();
    await nogon.start();
    await arrives('asleep', undefined, 30_000);
    await browser.shut(tab);
  });

  test('the last state of a page arrives although the background was stopped before it is closed', async () => {
    const tab = await browser.visit(`${site.base}live`);
    await arrives('live');
    await stopped();
    await browser.firefox.run((text) => /** @type {any} */ (globalThis).change(text), `The end. ${'More words. '.repeat(40)}`);
    await browser.shut(tab);
    await arrives('live', (body) => body.html.includes('The end.'), 4000);
  });
});
