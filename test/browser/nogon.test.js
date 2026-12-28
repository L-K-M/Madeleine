// The real Nogon, set up the way a person does it. Everything here is checked in Nogon's own archive.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { network, realNogon, website } from './lib/servers.js';
import { EXTENSION, missing, open, until } from './lib/setup.js';

const skip = missing || (process.env.NOGON && existsSync(process.env.NOGON) ? false : 'Nogon not found, set NOGON');

describe('with the real Nogon', { skip, timeout: 100_000 }, () => {
  /** @type {Awaited<ReturnType<typeof website>>} */ let site;
  /** @type {Awaited<ReturnType<typeof realNogon>>} */ let nogon;
  /** @type {Awaited<ReturnType<typeof open>>} */ let browser;
  before(async () => {
    [site, nogon] = await Promise.all([website(), realNogon({ token: 'secret-token', limit: 2 })]);
    browser = await open({ settings: null });
  });
  after(async () => { await browser?.close(); await Promise.all([site?.close(), nogon?.close()]); });

  /** Fills in the settings page and presses Connect. @param {Record<string, string>} fields */
  async function connect(fields) {
    const tab = await browser.visit(`${EXTENSION}src/options/options.html`);
    await until('the settings page', () => browser.firefox.run(() => !!document.querySelector('#shortcut:not([hidden])')).catch(() => false));
    await browser.firefox.run((values) => {
      for (const [id, value] of Object.entries(values)) {
        const field = /** @type {HTMLInputElement} */ (document.getElementById(id));
        field.value = value;
        field.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }, fields);
    await browser.firefox.click('css selector', '#connect');
    const result = await until('an answer', () => browser.firefox.run(() => {
      const text = /** @type {HTMLElement} */ (document.getElementById('result')).innerText.trim();
      return !text || /^Looking/.test(text) || document.getElementById('connect')?.ariaDisabled ? '' : text;
    }));
    const address = await browser.firefox.run(() => /** @type {HTMLInputElement} */ (document.getElementById('address')).value);
    await browser.shut(tab);
    return { result, address };
  }
  /** @param {string} path @param {(document: any) => unknown} [which] */
  const stored = (path, which = () => true) => until(`/${path} in Nogon`, async () => { const document = await nogon.document(site.base + path); return document && which(document) && document; });

  test('a wrong token is called just that', async () => {
    const { result } = await connect({ address: nogon.base.slice(7, -1), token: 'wrong' });
    assert.match(result, /^Nogon doesn’t accept the token/);
  });

  test('host and port are enough to find it', async () => {
    const { result, address } = await connect({ address: nogon.base.slice(7, -1), token: 'secret-token' });
    assert.match(result, /^Connected to Nogon/);
    assert.equal(address, nogon.base);
  });

  test('a page is in Nogon, with text, icon and date, and can be found', async () => {
    const tab = await browser.visit(`${site.base}one`);
    const document = await stored('one');
    assert.equal(document.title, 'Page one');
    assert.match(document.text, /Unique text of one/);
    assert.ok(document.favicon || document.favicon_key);
    assert.ok(Math.abs(document.added - Date.now() / 1000) < 60);
    // Version 0.22 finds nothing when a word like "of" is among them.
    assert.match(await nogon.search('Unique text one'), /Page one/);
    await browser.shut(tab);
  });

  test('a page with a key in one of its scripts is not turned away', async () => {
    const tab = await browser.visit(`${site.base}heavy`);
    assert.match((await stored('heavy')).text, /Visible words/);
    await browser.shut(tab);
  });

  test('Nogon reads the PDF', async () => {
    const tab = await browser.visit(`${site.base}paper`);
    assert.match((await stored('paper')).text, /Hello from a PDF/);
    await browser.shut(tab);
  });

  test('labels reach pages that are saved already', async () => {
    const { ok } = await browser.send('label', { url: `${site.base}one`, label: 'reading' });
    assert.equal(ok, true);
    assert.equal((await stored('one', ({ label }) => label)).label, 'reading');
    // Nogon shortens some addresses. A PDF has to go by the name it has there.
    const address = `${site.base}paper?utm_source=letter&b=2&a=1`;
    const tab = await browser.visit(address);
    await stored('paper?b=2&a=1');
    const { key } = (await browser.storage()).tabs[await browser.idOf(address)];
    assert.equal((await browser.send('label', { url: key, label: 'letter' })).ok, true);
    assert.equal((await stored('paper?b=2&a=1', ({ label }) => label)).label, 'letter');
    await browser.shut(tab);
  });

  test('the label for new pages leaves those alone that Nogon has already', async () => {
    await browser.send('settings', { changes: { label: 'usual' } });
    const old = await browser.visit(`${site.base}one`);
    const { updated, add_count: visits } = await nogon.document(`${site.base}one`);
    assert.equal((await browser.send('save', { tabId: await browser.idOf(`${site.base}one`) })).ok, true);
    assert.equal((await stored('one', (document) => document.updated !== updated || document.add_count !== visits)).label, 'reading');
    const fresh = await browser.visit(`${site.base}fresh`);
    assert.equal((await stored('fresh')).label, 'usual');
    await browser.send('settings', { changes: { label: '' } });
    await browser.shut(old);
    await browser.shut(fresh);
  });

  test('a page over its limit is stored smaller', async () => {
    const tab = await browser.visit(`${site.base}pictures?n=250`);
    assert.match((await stored('pictures?n=250')).text, /Words between pictures/);
    await browser.shut(tab);
  });

  test('its rules are kept, extended and restored', async () => {
    const url = `${site.base}never/again`;
    const { ok, rule } = await browser.send('never', { url, scope: 'site' });
    assert.equal(ok, true);
    assert.deepEqual((await nogon.rules()).skip, [rule]);
    // Asking for a page still works: rules only apply to what's saved by itself.
    const tab = await browser.visit(url);
    assert.deepEqual(await browser.send('save', { tabId: await browser.idOf(url) }), { ok: true });
    await stored('never/again');
    assert.equal((await browser.send('allow', { rule })).ok, true);
    assert.deepEqual((await nogon.rules()).skip, []);
    await browser.shut(tab);
  });

  test('pages opened while it is down are there after it was started again', async () => {
    await nogon.stop();
    for (const path of ['night/1', 'night/2']) {
      const tab = await browser.visit(site.base + path);
      await until('the page to be kept', async () => (await browser.storage()).status.waiting.items.some((/** @type {any} */ i) => i.url.endsWith(path)));
      await browser.shut(tab);
    }
    await nogon.start();
    await stored('night/1');
    await stored('night/2');
  });

  test('being signed in to Nogon in Firefox is enough', async () => {
    const tab = await browser.visit(`${nogon.base}auth`);
    await until('the sign-in page', () => browser.firefox.run(() => !!document.getElementById('token')).catch(() => false));
    await browser.firefox.run(() => {
      const field = /** @type {HTMLInputElement} */ (document.getElementById('token'));
      field.value = 'secret-token';
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await browser.firefox.click('xpath', '//input[@id="token"]/ancestor::form//button[not(@type="button")] | //input[@id="token"]/following::button[1]');
    await until('being signed in', () => browser.firefox.run(() => !location.pathname.includes('auth')).catch(() => false));
    await browser.shut(tab);
    const { result } = await connect({ token: '' });
    assert.match(result, /^Connected to Nogon/);
    const page = await browser.visit(`${site.base}cookie`);
    await stored('cookie');
    await browser.shut(page);
  });
});

// Since version 0.23, Nogon turns browsers away that ask for another host than the one in its configuration.
describe('with the real Nogon by another name', { skip, timeout: 100_000 }, () => {
  const HOME = 'nas.local:4433';
  const AWAY = 'nas.tail1234.ts.net:4433';
  /** @type {Awaited<ReturnType<typeof website>>} */ let site;
  /** @type {Awaited<ReturnType<typeof realNogon>>} */ let nogon;
  /** @type {Awaited<ReturnType<typeof network>>} */ let net;
  /** @type {Awaited<ReturnType<typeof open>>} */ let browser;
  before(async () => {
    [site, nogon, net] = await Promise.all([website(), realNogon({ token: 'secret-token', name: HOME }), network()]);
    net.move({ [HOME]: nogon.port, [AWAY]: nogon.port });
    browser = await open({ settings: null, prefs: net.prefs });
  });
  after(async () => { await browser?.close(); await Promise.all([site, nogon, net].map((server) => server?.close())); });

  test('both addresses work', async () => {
    const answer = await browser.send('connect', { addresses: ['nas.local', 'nas.tail1234.ts.net'], token: 'secret-token', headers: [] });
    assert.deepEqual([answer.ok, answer.base, answer.each.map((/** @type {any} */ { ok }) => ok)], [true, `http://${HOME}/`, [true, true]]);
  });

  test('away from home it takes pages, PDFs, labels and rules', async () => {
    net.move({ [HOME]: 'silent' });
    await browser.doze();
    for (const [path, text] of [['away', /Unique text of away/], ['paper', /Hello from a PDF/]]) {
      const tab = await browser.visit(`${site.base}${path}`);
      assert.match((await until(`/${path} in Nogon`, () => nogon.document(`${site.base}${path}`))).text, /** @type {RegExp} */ (text));
      await browser.shut(tab);
    }
    assert.equal((await browser.storage()).status.link.base, `http://${AWAY}/`);
    const url = `${site.base}away`;
    assert.equal((await browser.send('label', { url, label: 'trip' })).ok, true);
    assert.equal((await nogon.document(url)).label, 'trip');
    const { ok, rule } = await browser.send('never', { url, scope: 'page' });
    assert.deepEqual([ok, (await nogon.rules()).skip], [true, [rule]]);
  });
});
