// Pages that stay open, and the background that doesn't.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { fakeNogon, website } from './lib/servers.js';
import { missing, open, sleep, until } from './lib/setup.js';

describe('over time', { skip: missing, timeout: 100_000 }, () => {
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

  test('opening the same page again does not send it again', async () => {
    const tab = await browser.visit(`${site.base}again`);
    await arrives('again');
    await browser.firefox.go(`${site.base}between`);
    await arrives('between');
    await browser.firefox.go(`${site.base}again`);
    await sleep(3500);
    assert.equal(at('again').length, 1);
    await browser.shut(tab);
  });

  test('a page that fills in late is saved with its content, even if it is left early', async () => {
    const tab = await browser.visit(`${site.base}late`);
    await arrives('late', ({ html }) => html.includes('>Loading…<'));
    await until('the page to fill in', () => browser.firefox.run(() => !!document.querySelector('h1')).catch(() => false));
    await browser.firefox.go('about:blank');
    await arrives('late', ({ html }) => html.includes('The article'), 3000);
    await browser.shut(tab);
  });

  test('a page that grows is saved again after a while', async () => {
    const tab = await browser.visit(`${site.base}live`);
    await arrives('live');
    const change = (/** @type {string} */ text) => browser.firefox.run((t) => { /** @type {HTMLElement} */ (document.getElementById('t')).textContent = t; }, text);
    await change(`Second version. ${'It is much longer. '.repeat(20)}`);
    await arrives('live', ({ html }) => html.includes('Second version'), 8000);
    await change(`Third version. ${'It is even longer. '.repeat(40)}`);
    await arrives('live', ({ html }) => html.includes('Third version'), 20_000);
    await sleep(1000);
    assert.equal(at('live').length, 3);
    await browser.shut(tab);
  });
});
