// The settings page when things happen while somebody is using it.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { ENTER, person, TAB } from './lib/person.js';
import { fakeNogon, network, website } from './lib/servers.js';
import { missing, open, until } from './lib/setup.js';

/** The same Nogon by another name. */
const AWAY = 'nas.tail1234.ts.net:4433';

describe('the settings page in use', { skip: missing, timeout: 100_000 }, () => {
  /** @type {Awaited<ReturnType<typeof website>>} */ let site;
  /** @type {Awaited<ReturnType<typeof fakeNogon>>} */ let nogon;
  /** @type {Awaited<ReturnType<typeof fakeNogon>>} */ let another;
  /** @type {Awaited<ReturnType<typeof network>>} */ let net;
  /** @type {Awaited<ReturnType<typeof open>>} */ let browser;
  before(async () => {
    [site, nogon, another, net] = await Promise.all([website(), fakeNogon(), fakeNogon(), network()]);
    net.move({ [AWAY]: nogon.port });
    browser = await open({ settings: { address: nogon.base }, prefs: net.prefs });
  });
  after(async () => { await browser?.close(); await Promise.all([site, nogon, another, net].map((server) => server?.close())); });

  const { popup, says, press, type, settings } = person(() => browser);
  /** Puts something into the address field and leaves the cursor there. @param {string} text */
  const address = async (text) => {
    await browser.firefox.run(() => { const field = /** @type {HTMLInputElement} */ (document.getElementById('address')); field.focus(); field.select(); });
    await type(text);
  };
  /** Opens a page while Nogon is away. @param {string} path */
  const keep = async (path) => {
    const tab = await browser.visit(site.base + path);
    await until(`${path} to be kept`, async () => (await browser.storage()).status.waiting.items.some((/** @type {Item} */ item) => item.url === site.base + path));
    return tab;
  };
  /** What the page has in its fields, and what it says below them. @returns {Promise<{ addresses: string[], notes: string[] }>} */
  const form = () => browser.firefox.run(() => {
    const rows = [document.getElementById('main'), .../** @type {HTMLElement} */ (document.getElementById('others')).children];
    return { addresses: rows.map((row) => row?.querySelector('input')?.value), notes: rows.map((row) => /** @type {HTMLElement} */ (row?.querySelector('.state')).innerText.trim()) };
  });
  const known = async () => (await browser.storage('local')).settings.addresses.map((/** @type {Address} */ { base }) => base);
  /** The button or row that has the focus. */
  const focused = () => browser.firefox.run(() => { const element = /** @type {HTMLElement} */ (document.activeElement); return element.ariaLabel ?? `${element.tagName}: ${element.querySelector('p')?.textContent}`; });

  test('Connect without a change asks again, and Nogon coming back is noticed', async () => {
    const tab = await settings();
    await says(/Connected to Nogon/);
    await nogon.stop();
    await press('Connect');
    const text = await says(/Nothing answers at/);
    assert.doesNotMatch(text, /Use this address anyway/, 'it is in use already');
    await nogon.start();
    await says(/Connected to Nogon/, 15_000);
    await browser.shut(tab);
  });

  test('the settings say what is saved, and remind of Nogon’s own extension only when a connection was made here', async () => {
    const tab = await settings();
    // Nothing was connected in this page, so the reminder isn’t repeated.
    assert.doesNotMatch(await says(/Connected to Nogon/), /official Nogon extension/);
    assert.equal(await browser.firefox.run(() => document.getElementById('auto-help')?.textContent), 'Pages you’re signed in to are saved as well, for example webmail. Leave a website out with the “Never save” button for that website, under “Label and rules” in Madeleine’s popup.');
    assert.equal(await browser.firefox.run(() => document.getElementById('auto')?.getAttribute('aria-describedby')), 'auto-help', 'the switch says what it does to whoever asks');
    await press('Connect');
    await says(/Connected to Nogon[^]*If the official Nogon extension is installed, turn it off/);
    // An empty address is asked for in so many words.
    await browser.fill({ address: '', others: [] });
    await press('Connect');
    await says(/Enter the address you open Nogon with\./);
    assert.equal(await browser.firefox.run(() => document.activeElement?.id), 'address');
    await browser.shut(tab);
    // What the help points to is there and called that, in the popup, under "Label and rules".
    const page = await browser.visit(`${site.base}rules`);
    const view = await popup(`${site.base}rules`);
    await says(/Label and rules/);
    assert.equal(await browser.firefox.run(() => document.querySelector('#more summary')?.textContent), 'Label and rules');
    assert.deepEqual(await browser.firefox.run(() => ['never-page', 'never-site'].map((id) => document.getElementById(id)?.textContent)), ['Never save this page', `Never save ${new URL(site.base).hostname}`]);
    await browser.shut(view);
    await browser.shut(page);
  });

  test('what is typed while Nogon is looked for stays', async () => {
    const tab = await settings();
    await says(/Connected to Nogon/);
    nogon.wait = 3000;
    await address(`127.0.0.1:${nogon.port}`);
    await browser.firefox.keys(ENTER);
    await says(/Looking for Nogon…/);
    await type('/more');
    await says(/Connected to Nogon/);
    nogon.wait = 0;
    assert.equal(await browser.firefox.run(() => /** @type {HTMLInputElement} */ (document.getElementById('address')).value), `127.0.0.1:${nogon.port}/more`);
    assert.equal(await browser.firefox.run(() => document.getElementById('connect')?.className), 'main', 'it isn’t connected yet');
    await browser.shut(tab);
  });

  test('another address is added and removed without a mouse', async () => {
    const tab = await settings();
    await says(/Connected to Nogon/);
    await browser.firefox.run(() => document.getElementById('add-other')?.focus());
    await browser.firefox.keys(ENTER);
    assert.equal(await focused(), 'Other address');
    await type('nas.tail1234.ts.net');
    await browser.firefox.keys(ENTER);
    await says(/Connected to Nogon[^]*Both addresses work from here\./);
    assert.deepEqual(await form(), { addresses: [nogon.base, `http://${AWAY}/`], notes: ['', ''] });
    assert.deepEqual(await known(), [nogon.base, `http://${AWAY}/`]);
    const heard = () => browser.firefox.run(() => [...document.querySelectorAll('#others button')].map((button) => button.ariaLabel));
    assert.deepEqual(await heard(), [`Remove http://${AWAY}/`]);
    await press('Add address');
    assert.deepEqual(await heard(), [`Remove http://${AWAY}/`, 'Remove']);
    await type('nas');
    assert.deepEqual(await heard(), [`Remove http://${AWAY}/`, 'Remove nas']);
    await browser.firefox.run(() => /** @type {HTMLElement} */ (document.querySelector('#others li:last-child button')).click());
    await browser.firefox.run(() => /** @type {HTMLElement} */ (document.querySelector('#others button')).focus());
    await browser.firefox.keys(ENTER);
    assert.equal(await browser.firefox.run(() => document.activeElement?.id), 'add-other', 'the focus has a place to go');
    assert.deepEqual(await known(), [nogon.base, `http://${AWAY}/`], 'nothing changes before it’s connected');
    await press('Connect');
    await until('the other address to be gone', async () => (await known()).length === 1);
    assert.doesNotMatch(await says(/Connected to Nogon/), /addresses work/);
    await browser.shut(tab);
  });

  test('what isn’t an address is pointed out where it is, and fields left empty don’t count', async () => {
    const tab = await settings();
    await browser.fill({ others: ['', 'two words', AWAY] });
    // It takes no answer from anyone to see that.
    nogon.wait = 6000;
    await press('Connect');
    await says(/This isn’t a web address\./, 4000);
    nogon.wait = 0;
    assert.deepEqual((await form()).notes, ['', '', 'This isn’t a web address.', '']);
    assert.deepEqual(await browser.firefox.run(() => { const field = /** @type {HTMLInputElement} */ (document.activeElement); return [field.value, field.ariaInvalid, document.getElementById(field.getAttribute('aria-describedby') ?? '')?.innerText]; }), ['two words', 'true', 'This isn’t a web address.']);
    assert.deepEqual(await known(), [nogon.base]);
    await type('.');
    assert.deepEqual([(await form()).notes, await browser.firefox.run(() => document.querySelectorAll('[aria-invalid]').length)], [['', '', '', ''], 0], 'by now it may be one');
    // The first field is like the others. What's in the next one moves up.
    await browser.fill({ address: '', others: ['', AWAY] });
    await press('Connect');
    await says(new RegExp(`Connected to Nogon test at ${AWAY}`));
    assert.deepEqual([(await form()).addresses, await known()], [[`http://${AWAY}/`], [`http://${AWAY}/`]]);
    await browser.shut(tab);
  });

  test('two that lead to the same place are one, and another Nogon is pointed out', async () => {
    const tab = await settings();
    await browser.fill({ address: nogon.base, others: [`127.0.0.1:${nogon.port}`] });
    await press('Connect');
    await says(new RegExp(`Connected to Nogon test at 127\\.0\\.0\\.1:${nogon.port}`));
    assert.deepEqual([(await form()).addresses, await known()], [[nogon.base], [nogon.base]]);
    await browser.fill({ others: [another.base] });
    await press('Connect');
    await says(/This is another Nogon\./);
    assert.deepEqual((await form()).notes.map((note) => /another Nogon/.test(note)), [false, true]);
    await browser.fill({ others: [] });
    await press('Connect');
    await until('it to be gone', async () => (await known()).length === 1);
    await browser.shut(tab);
  });

  test('another address that is typed while Nogon is looked for stays', async () => {
    const tab = await settings();
    await says(/Connected to Nogon/);
    nogon.wait = 3000;
    await press('Connect');
    await says(/Looking for Nogon…/);
    await press('Add address');
    await type('nas.tail');
    await says(/Connected to Nogon/);
    nogon.wait = 0;
    assert.equal(await focused(), 'Other address');
    assert.deepEqual((await form()).addresses, [nogon.base, 'nas.tail']);
    await browser.shut(tab);
  });

  test('both addresses from version 0.1.0 are still there', async () => {
    const { settings: now } = await browser.storage('local');
    const { addresses: _, ...rest } = { ...now, auto: false };
    const old = { ...rest, address: nogon.base, fallback: `http://${AWAY}/` };
    await browser.within((/** @type {any} */ stored) => /** @type {any} */ (globalThis).browser.storage.local.set({ settings: stored }), old);
    await browser.restart();
    const tab = await settings();
    assert.deepEqual((await form()).addresses, [nogon.base, `http://${AWAY}/`]);
    const { settings: moved } = await browser.storage('local');
    assert.deepEqual(moved, { ...rest, addresses: [{ base: nogon.base }, { base: `http://${AWAY}/` }] });
    await browser.send('settings', { changes: { auto: true } });
    await browser.shut(tab);
    await browser.send('connect', { addresses: [nogon.base], token: '', headers: [] });
  });

  test('what the popup changes shows here, too', async () => {
    const tab = await settings();
    const shows = () => browser.firefox.run(() => {
      const [auto, delay] = ['auto', 'delay'].map((id) => /** @type {any} */ (document.getElementById(id)));
      return { auto: auto.checked, disabled: delay.disabled, delay: delay.value };
    });
    assert.deepEqual(await shows(), { auto: true, disabled: false, delay: '1' });
    await browser.send('settings', { changes: { auto: false, delay: 5 } });
    await until('the switch to follow', async () => !(await shows()).auto, 3000);
    assert.deepEqual(await shows(), { auto: false, disabled: true, delay: '5' });
    // Pressed here, it doesn't jump back.
    await browser.firefox.run(() => document.getElementById('auto')?.click());
    for (let i = 0; i < 20; i++) assert.equal((await shows()).auto, true);
    await until('the background to know', async () => (await browser.storage('local')).settings.auto);
    await browser.send('settings', { changes: { delay: 1 } });
    await browser.shut(tab);
  });

  test('a label that is still being typed when the tab is closed counts', async () => {
    const tab = await settings();
    await browser.firefox.run(() => document.getElementById('default-label')?.focus());
    await type('garden');
    await browser.shut(tab);
    await until('the label to be kept', async () => (await browser.storage('local')).settings.label === 'garden', 3000);
    await browser.send('settings', { changes: { label: '' } });
  });

  test('how long to wait counts for pages that are open, too', async () => {
    const wait = (/** @type {string} */ seconds) => browser.firefox.run((value) => {
      const select = /** @type {HTMLSelectElement} */ (document.getElementById('delay'));
      select.value = value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }, seconds);
    const tab = await settings();
    await wait('60');
    await browser.firefox.switchTo(await browser.firefox.newTab('window'));
    await browser.firefox.go(`${site.base}patience`);
    await until('the page to be known', async () => Object.values((await browser.storage()).tabs ?? {}).some((known) => known.key === `${site.base}patience`));
    const page = await browser.firefox.handle();
    await browser.firefox.switchTo(tab);
    assert.ok(!nogon.urls().includes(`${site.base}patience`));
    await wait('1');
    await until('the page to arrive', () => nogon.urls().includes(`${site.base}patience`), 5000);
    await browser.shut(page);
    await browser.shut(tab);
  });

  test('"Discard all" means the pages that were there when it was pressed', async () => {
    await nogon.stop();
    const pages = [await keep('one'), await keep('two')];
    const tab = await settings('#waiting');
    await says(/2 pages, /);
    await press('Discard all');
    await says(/Discard 2 pages\?/);
    pages.push(await keep('later'));
    await browser.firefox.switchTo(tab);
    await press('Discard 2 pages');
    await says(/1 page, /);
    assert.deepEqual((await browser.storage()).status.waiting.items.map((/** @type {Item} */ item) => item.url), [`${site.base}later`]);
    await browser.shut(tab);
    for (const page of pages) await browser.shut(page);
  });

  test('the question goes away with the last of its pages, and the focus finds a new place', async () => {
    const more = await keep('more');
    const tab = await settings('#waiting');
    await press('Discard all');
    await says(/Discard 2 pages\?/);
    const { ids } = await browser.send('queued');
    await browser.send('discard', { ids: ids.slice(1) });
    // It says how many are left of those.
    assert.doesNotMatch(await says(/Discard 1 page\?/), /Discard 2/);
    await browser.send('discard', { ids });
    await until('the question to be gone', async () => !/Discard 1 page/.test(await browser.text()));
    assert.equal(await focused(), 'H2: undefined');
    await browser.shut(tab);
    await browser.shut(more);
    await browser.shut(await keep('later'));
  });

  test('the focus stays in the list of pages when rows come and go', async () => {
    const pages = [await keep('b1'), await keep('b2')];
    const tab = await settings('#waiting');
    await says(/3 pages, /);
    await browser.firefox.run(() => /** @type {HTMLElement} */ (document.querySelector('[aria-label="Discard: Page b1"]')).focus());
    pages.push(await keep('b3'));
    await browser.firefox.switchTo(tab);
    await says(/4 pages, /);
    assert.equal(await focused(), 'Discard: Page b1');
    await browser.firefox.keys(ENTER);
    await says(/3 pages, /);
    // The row that took its place, not its button: pressing Enter twice must not discard two pages.
    assert.equal(await focused(), 'LI: Page later');
    // It stays there when another one comes in above it.
    pages.push(await keep('b4'));
    await browser.firefox.switchTo(tab);
    await says(/4 pages, /);
    assert.equal(await focused(), 'LI: Page later');
    await browser.firefox.keys(ENTER);
    await browser.firefox.keys(TAB);
    assert.equal(await focused(), 'Discard: Page later');
    assert.equal((await browser.storage()).status.waiting.count, 4);
    await browser.shut(tab);
    for (const page of pages) await browser.shut(page);
    await nogon.start();
  });

  test('the extension reports no errors of its own', async () => {
    assert.deepEqual(await browser.problems(), []);
  });
});
