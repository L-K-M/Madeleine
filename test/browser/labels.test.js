// Labels: which page gets which, also when the timing is bad.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { ENTER, person } from './lib/person.js';
import { fakeNogon, website } from './lib/servers.js';
import { missing, open, until } from './lib/setup.js';

describe('labels', { skip: missing, timeout: 100_000 }, () => {
  /** @type {Awaited<ReturnType<typeof website>>} */ let site;
  /** @type {Awaited<ReturnType<typeof fakeNogon>>} */ let nogon;
  /** @type {Awaited<ReturnType<typeof open>>} */ let browser;
  before(async () => {
    [site, nogon] = await Promise.all([website(), fakeNogon()]);
    browser = await open({ settings: { address: nogon.base } });
  });
  after(async () => { await browser?.close(); await Promise.all([site?.close(), nogon?.close()]); });

  const { says, type, popup } = person(() => browser);
  const has = (/** @type {string} */ path, /** @type {string | undefined} */ label) => until(`/${path} to be labelled ${label}`, () => nogon.urls().includes(site.base + path) && nogon.label(site.base + path) === label);
  /** Opens a page and waits until Nogon is at work on it. @param {string} path */
  const send = async (path) => {
    const tab = await browser.visit(site.base + path);
    await until('Nogon to be at work', async () => (await browser.storage()).status.sending.some((/** @type {Sending} */ s) => s.url === site.base + path && s.stage === 'answer'));
    return tab;
  };
  const saved = async (/** @type {string} */ path) => (await browser.storage()).saved?.[site.base + path];
  const placeholder = () => browser.firefox.run(() => /** @type {HTMLInputElement} */ (document.getElementById('label-text')).placeholder);
  const field = () => browser.firefox.run(() => /** @type {HTMLInputElement} */ (document.getElementById('label-text')).value);

  test('one that is set while the page is on its way follows', async () => {
    nogon.mood = 'late';
    nogon.delay = 3000;
    const tab = await send('late');
    assert.deepEqual(await browser.send('label', { url: `${site.base}late`, label: 'soon' }), { ok: true });
    await has('late', 'soon');
    nogon.mood = undefined;
    await until('the popup to know', async () => (await saved('late'))?.label === 'soon');
    await browser.shut(tab);
  });

  test('one that is set on the way is not lost with the connection and the background', async () => {
    nogon.mood = 'hang';
    const tab = await send('lost');
    await browser.send('label', { url: `${site.base}lost`, label: 'found' });
    // That request never gets an answer. The next one does.
    nogon.mood = undefined;
    await browser.restart();
    await has('lost', 'found');
    await browser.shut(tab);
  });

  test('if Nogon takes the page but not the label that was set meanwhile, both go again', async () => {
    nogon.delay = 2000;
    nogon.mood = ({ path }) => path === '/api/label' ? 400 : 'late';
    const tab = await send('picky');
    await browser.send('label', { url: `${site.base}picky`, label: 'odd' });
    await until('the label to be refused', async () => {
      const { waiting, failed } = (await browser.storage()).status;
      assert.equal(failed.count, 0, 'that’s not the last word');
      return waiting.items.some((/** @type {Item} */ item) => item.tries === 1);
    });
    nogon.mood = undefined;
    await browser.send('retry');
    await has('picky', 'odd');
    await browser.shut(tab);
  });

  test('a label that is taken away before the page is sent is gone in Nogon, too', async () => {
    nogon.mood = undefined;
    const url = `${site.base}live?cleared`;
    const tab = await browser.visit(url);
    await until('the page to be saved', async () => await saved('live?cleared'));
    await browser.send('label', { url, label: 'old' });
    await has('live?cleared', 'old');
    await nogon.stop();
    await browser.firefox.run(() => /** @type {any} */ (globalThis).change(`Something else. ${'More words. '.repeat(40)}`));
    assert.equal((await browser.send('save', { tabId: await browser.idOf(url) })).ok, true);
    assert.deepEqual(await browser.send('label', { url, label: '' }), { ok: true });
    await nogon.start();
    await browser.send('retry');
    await has('live?cleared', '');
    await browser.shut(tab);
  });

  test('a label for a page that was refused reaches the version that Nogon has', async () => {
    const url = `${site.base}live?refused`;
    const tab = await browser.visit(url);
    await until('the page to be saved', async () => await saved('live?refused'));
    nogon.mood = ({ path }) => path === '/api/add' ? 400 : undefined;
    await browser.firefox.run(() => /** @type {any} */ (globalThis).change(`Something else. ${'More words. '.repeat(40)}`));
    assert.equal((await browser.send('save', { tabId: await browser.idOf(url) })).ok, true);
    await until('the new version to be refused', async () => (await browser.storage()).status.failed.count === 1);
    assert.equal((await browser.send('label', { url, label: 'kept' })).ok, true);
    await has('live?refused', 'kept');
    // One that Nogon doesn't have in any version keeps the label for when it's sent again.
    const other = await browser.visit(`${site.base}refused`);
    await until('that to be refused as well', async () => (await browser.storage()).status.failed.count === 2);
    assert.deepEqual(await browser.send('label', { url: `${site.base}refused`, label: 'later' }), { ok: true });
    nogon.mood = undefined;
    await browser.send('retry');
    await has('refused', 'later');
    await browser.shut(other);
    await browser.shut(tab);
  });

  test('a label on its way does not hold up the page when another server is set up', async () => {
    nogon.delay = 2000;
    nogon.mood = ({ path }) => path === '/api/label' ? 'hang' : 'late';
    const tab = await send('moving');
    await browser.send('label', { url: `${site.base}moving`, label: 'packed' });
    await until('the label to be on its way', () => nogon.attempts.some(({ path, body }) => path === '/api/label' && body.label === 'packed'));
    const other = await fakeNogon();
    const form = { token: '', headers: [] };
    await browser.send('connect', { ...form, addresses: [other.base] });
    await until('both to arrive there', () => other.label(`${site.base}moving`) === 'packed', 8000);
    nogon.mood = undefined;
    await browser.send('connect', { ...form, addresses: [nogon.base] });
    await other.close();
    await browser.shut(tab);
  });

  test('the one from the settings is for new pages only', async () => {
    const old = await browser.visit(`${site.base}live`);
    await has('live', undefined);
    await browser.send('label', { url: `${site.base}live`, label: 'by hand' });
    await has('live', 'by hand');
    await browser.send('settings', { changes: { label: 'usual' } });
    // Its content changes, so it's sent again.
    const before = nogon.stored.length;
    await browser.firefox.run(() => /** @type {any} */ (globalThis).change(`Something else. ${'More words. '.repeat(40)}`));
    assert.equal((await browser.send('save', { tabId: await browser.idOf(`${site.base}live`) })).ok, true);
    await until('the new version to arrive', () => nogon.stored.slice(before).some((r) => r.path === '/api/add' && r.body.url.endsWith('live')));
    await has('live', 'by hand');
    const fresh = await browser.visit(`${site.base}fresh`);
    await has('fresh', 'usual');
    await until('the popup to know', async () => (await saved('fresh'))?.label === 'usual');
    await browser.shut(fresh);
    await browser.shut(old);
  });

  test('the popup remembers a label through later versions, which are sent without it', async () => {
    const url = `${site.base}live?again`;
    const tab = await browser.visit(url);
    await has('live?again', 'usual');
    await browser.send('label', { url, label: 'kept' });
    await has('live?again', 'kept');
    const first = await until('the popup to know', async () => { const page = await saved('live?again'); return page?.label === 'kept' && page; });
    const tabId = await browser.idOf(url);
    const change = (/** @type {string} */ text) => browser.firefox.run((more) => /** @type {any} */ (globalThis).change(more), `${text} ${'More words. '.repeat(40)}`);
    await change('Second version.');
    assert.equal((await browser.send('save', { tabId })).ok, true);
    const second = await until('the second version to be saved', async () => { const page = await saved('live?again'); return page.taken > first.taken && page; });
    assert.equal(second.label, 'kept');
    // The next one can't be sent for now.
    await nogon.stop();
    await change('Third version.');
    assert.equal((await browser.send('save', { tabId })).ok, true);
    await until('it to wait', async () => { const { waiting, link } = (await browser.storage()).status; return waiting.count === 1 && link.state === 'down'; });
    const view = await popup(url);
    await says(/^Waiting for Nogon/);
    assert.equal(await field(), 'kept');
    await browser.shut(view);
    await nogon.start();
    await browser.send('retry');
    await until('it to arrive', async () => (await saved('live?again')).taken > second.taken);
    assert.deepEqual([(await saved('live?again')).label, nogon.label(url)], ['kept', 'kept']);
    await browser.shut(tab);
  });

  test('the field shows what a page will get, and keeps what is typed when the page is saved meanwhile', async () => {
    nogon.mood = 'late';
    nogon.delay = 6000;
    const tab = await send('typing');
    const view = await popup(`${site.base}typing`);
    await says(/^Saving…/);
    await browser.firefox.click('css selector', 'summary');
    await browser.firefox.click('css selector', '#label-text');
    await type('mine');
    await says(/^Saved just now/, 12_000);
    nogon.mood = undefined;
    await browser.firefox.keys(ENTER);
    await says(/Label set to “mine”/);
    await has('typing', 'mine');
    assert.equal(await placeholder(), '');
    await browser.shut(view);
    await browser.shut(tab);

    await nogon.stop();
    const waiting = await browser.visit(`${site.base}waiting`);
    await until('it to wait', async () => (await browser.storage()).status.waiting.count === 1);
    const other = await popup(`${site.base}waiting`);
    await says(/^Waiting for Nogon/);
    assert.equal(await placeholder(), 'usual');
    await nogon.start();
    await browser.send('retry');
    await has('waiting', 'usual');
    await browser.shut(other);
    await browser.shut(waiting);
  });

  test('the extension reports no errors of its own', async () => {
    assert.deepEqual(await browser.problems(), []);
  });
});
