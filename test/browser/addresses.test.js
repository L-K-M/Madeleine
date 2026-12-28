// Pages that change their address without being loaded again: which of them are new ones, and what belongs to which.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { fakeNogon, website } from './lib/servers.js';
import { missing, open, sleep, until } from './lib/setup.js';

describe('changing addresses', { skip: missing, timeout: 100_000 }, () => {
  /** @type {Awaited<ReturnType<typeof website>>} */ let site;
  /** @type {Awaited<ReturnType<typeof fakeNogon>>} */ let nogon;
  /** @type {Awaited<ReturnType<typeof open>>} */ let browser;
  before(async () => {
    [site, nogon] = await Promise.all([website(), fakeNogon()]);
    browser = await open({ settings: { address: nogon.base } });
  });
  after(async () => { await browser?.close(); await Promise.all([site?.close(), nogon?.close()]); });

  const at = (/** @type {string} */ path) => nogon.stored.filter((r) => r.body.url === site.base + path);
  /** @param {string} path @param {string} text @param {number} [ms] */
  const arrives = (path, text, ms) => until(`/${path} to arrive with "${text}"`, () => at(path).some((r) => r.body.html.includes(text)), ms);

  test('a page that loads others in place is saved as it was when a link is followed', async () => {
    const { firefox } = browser;
    const tab = await browser.visit(`${site.base}app`);
    await arrives('app', 'Start of the app.');
    await firefox.run((words) => { /** @type {HTMLElement} */ (document.querySelector('main')).innerHTML = `<p>Comments that came later. ${words}</p>`; }, 'More words. '.repeat(20));
    await firefox.click('css selector', 'a');
    await arrives('app', 'Comments that came later.', 3000);
    assert.ok(!at('app').some((r) => r.body.html.includes('Content of linked')));
    await arrives('app/linked', 'Content of linked', 10_000);
    await browser.shut(tab);
  });

  test('nothing is stored under an address that a page took on the moment it was left', async () => {
    // Many websites write something down there when a link is followed. The background hears of it too late.
    const { firefox } = browser;
    const tab = await browser.visit(`${site.base}sends-on`);
    await arrives('sends-on', 'Unique text');
    await firefox.run(() => document.body.append('Something new, so it’s ready to be left.'));
    await sleep(300);
    await firefox.run(() => {
      history.replaceState(null, '', '/sends-on?clicked=3');
      location.href = '/sent-on';
    });
    await arrives('sent-on', 'Unique text');
    assert.equal(at('sends-on?clicked=3').length, 0);
    await browser.shut(tab);
  });

  test('a page that keeps changing its address is saved after the usual time', async () => {
    await browser.send('settings', { changes: { delay: 5 } });
    const tab = await browser.visit(`${site.base}list`);
    await arrives('list', 'The quick brown fox', 12_000);
    await browser.shut(tab);
    await browser.send('settings', { changes: { delay: 1 } });
  });

  test('nor does it start all over when its address changes, as long as that means the same page', async () => {
    const { firefox } = browser;
    const tidy = await browser.visit(`${site.base}tidy?utm_source=letter`);
    await arrives('tidy', 'The quick brown fox');
    await browser.shut(tidy);
    // To Nogon every number is another page. But nobody clicked, and it isn't saved yet.
    const counting = await browser.visit(`${site.base}counting`);
    await until('/counting to arrive', () => nogon.stored.some((r) => r.body.url.startsWith(`${site.base}counting`)));
    await browser.shut(counting);
    // This one changes it all the time, for example while it's scrolled.
    const tab = await browser.visit(`${site.base}list`);
    await until('its address to change', () => firefox.run(() => location.search !== '').catch(() => false));
    await arrives('list', 'The quick brown fox');
    await firefox.run(() => { /** @type {HTMLElement} */ (document.querySelector('p')).textContent = `Further down the list. ${'More words. '.repeat(200)}`; });
    await sleep(1500);
    await browser.shut(tab);
    await arrives('list', 'Further down the list.', 3000);
  });

  test('after a click it may be another page, even if the website says so only later', async () => {
    const { firefox } = browser;
    const open = async () => {
      const tab = await browser.visit(`${site.base}shop?p=1`);
      await until('it to load', () => firefox.run(() => !!document.querySelector('button')).catch(() => false));
      return tab;
    };
    const left = await open();
    await arrives('shop', 'First page');
    await firefox.click('css selector', 'button');
    await sleep(300);
    await browser.shut(left);
    const tab = await open();
    await firefox.click('css selector', 'button');
    await arrives('shop?p=2', 'Second page', 8000);
    await firefox.back();
    await sleep(300);
    await browser.shut(tab);
    await sleep(1000);
    assert.deepEqual(at('shop').filter((r) => r.body.html.includes('Second page')), []);
  });

  test('nor is a page stored under the one that somebody just came back from', async () => {
    const { firefox } = browser;
    const tab = await browser.visit(`${site.base}aisle/1`);
    await arrives('aisle/1', 'First aisle.');
    await firefox.click('css selector', 'button');
    // Not long enough for the second one to be saved. The website still calls the first one by its name after that.
    await sleep(3000);
    await firefox.back();
    await sleep(2000);
    await browser.shut(tab);
    await sleep(1000);
    assert.deepEqual(at('aisle/2').map((r) => r.body.html.match(/\w+ aisle/)?.[0]), []);
  });

  test('the extension reports no errors of its own', async () => {
    assert.deepEqual(await browser.problems(), []);
  });
});
