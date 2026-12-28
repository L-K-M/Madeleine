// Pages that keep changing. Nogon counts every version as a visit, so the next one waits for a while, but not for nothing.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { fakeNogon, website } from './lib/servers.js';
import { missing, open, sleep, until } from './lib/setup.js';

describe('pages that keep changing', { skip: missing, timeout: 110_000 }, () => {
  /** @type {Awaited<ReturnType<typeof website>>} */ let site;
  /** @type {Awaited<ReturnType<typeof fakeNogon>>} */ let nogon;
  /** @type {Awaited<ReturnType<typeof open>>} */ let browser;
  /** A page in a window of its own, for the second test. Both have to wait, so they do that together. @type {{ tab: string, since: number }} */
  let aisle;
  before(async () => {
    [site, nogon] = await Promise.all([website(), fakeNogon()]);
    browser = await open({ settings: { address: nogon.base }, prefs: { 'extensions.background.idle.timeout': 5000 } });
    const tab = await browser.firefox.newTab('window');
    await browser.firefox.switchTo(tab);
    await browser.firefox.go(`${site.base}aisle/1`);
    await until('the page to arrive', () => at('aisle/1').length);
    aisle = { tab, since: Date.now() };
    await browser.firefox.switchTo(browser.first);
  });
  after(async () => { await browser?.close(); await Promise.all([site?.close(), nogon?.close()]); });

  const at = (/** @type {string} */ path) => nogon.stored.filter((r) => r.path === '/api/add' && r.body.url === site.base + path);
  const updates = async () => (await browser.storage()).status.waiting.updates;

  test('what changed goes a minute later, even if the tab is closed and the background was stopped', async () => {
    const tab = await browser.visit(`${site.base}page`);
    await until('the page to arrive', () => at('page').length);
    const saved = Date.now();
    await browser.firefox.run(() => { document.body.append(document.createElement('p'), 'A comment that somebody wrote. '.repeat(5)); });
    await browser.shut(tab);
    await until('the change to be kept', async () => await updates() === 1);

    // Meanwhile a page with a clock, whose reader looks elsewhere now and then.
    const clock = await browser.visit(`${site.base}clock`);
    await until('the clock to arrive', () => at('clock').length);
    const before = at('clock')[0].body.html;
    for (let i = 0; i < 3; i++) {
      await sleep(2000);
      const other = await browser.firefox.newTab();
      await browser.firefox.switchTo(other);
      await sleep(300);
      await browser.firefox.close();
      await browser.firefox.switchTo(clock);
    }
    const popup = await browser.popup(await browser.idOf(`${site.base}clock`));
    const text = await until('the popup to say so', async () => { const text = await browser.text().catch(() => ''); return /follows in/.test(text) && text; });
    assert.match(text, /^Saved\s+(just now|\d+ s ago)\s+Clock\s+What has changed since then follows in (10|9) min\./);
    assert.doesNotMatch(text, /waiting/, 'nothing is wrong, so nothing is said to wait');
    assert.equal(await browser.within(() => /** @type {any} */ (globalThis).browser.action.getBadgeText({})), '');
    await browser.shut(popup);
    // A label needn't wait for that.
    assert.equal((await browser.send('label', { url: `${site.base}clock`, label: 'time' })).ok, true);
    await until('the label to arrive', () => nogon.label(`${site.base}clock`) === 'time');
    await browser.shut(clock);
    assert.equal(at('clock').length, 1);

    await until('the background to be stopped', () => browser.within(() => !/** @type {any} */ (globalThis).browser.extension.getBackgroundPage()), 20_000);
    assert.equal(at('page').length, 1);
    await until('the change to follow', () => at('page').some((r) => r.body.html.includes('A comment that somebody wrote.')), 60_000);
    assert.ok(Date.now() - saved > 55_000, 'not before its time');
    assert.equal(at('page').length, 2);

    // Whoever doesn't want to wait can have it at once.
    await browser.send('retry');
    await until('the clock to follow', () => at('clock').length === 2);
    assert.notEqual(at('clock')[1].body.html, before);
    assert.equal(at('clock')[1].body.label, 'time');
    await until('nothing to be left', async () => await updates() === 0);
  });

  test('what came in the meantime is not lost when a button leads on in place', async () => {
    const { firefox } = browser;
    // The look after a minute is over by then, and the next is due after three.
    await sleep(Math.max(0, aisle.since + 73_000 - Date.now()));
    await firefox.switchTo(aisle.tab);
    await firefox.run(() => { document.querySelector('main')?.append('Words that came later. '.repeat(20)); });
    await sleep(500);
    assert.equal(at('aisle/1').length, 1);
    await firefox.click('css selector', 'button');
    await until('the last state of the page to arrive', () => at('aisle/1').some((r) => r.body.html.includes('Words that came later.')), 4000);
    assert.ok(!at('aisle/1').some((r) => r.body.html.includes('Second aisle')));
    await browser.shut(aisle.tab);
  });

  test('the extension reports no errors of its own', async () => {
    assert.deepEqual(await browser.problems(), []);
  });
});
