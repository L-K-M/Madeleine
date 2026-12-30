// The popup and the settings page, used the way a person would.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { ENTER, person, TAB } from './lib/person.js';
import { fakeNogon, website } from './lib/servers.js';
import { missing, open, sleep, until } from './lib/setup.js';

describe('popup and settings', { skip: missing, timeout: 100_000 }, () => {
  /** @type {Awaited<ReturnType<typeof website>>} */ let site;
  /** @type {Awaited<ReturnType<typeof fakeNogon>>} */ let nogon;
  /** @type {Awaited<ReturnType<typeof open>>} */ let browser;
  before(async () => {
    [site, nogon] = await Promise.all([website(), fakeNogon({ token: 'right' })]);
    browser = await open({ settings: null });
  });
  after(async () => { await browser?.close(); await Promise.all([site?.close(), nogon?.close()]); });

  const { says, press, type, focused, settings, popup: popupFor } = person(() => browser);
  const popup = (/** @type {string} */ path) => popupFor(site.base + path);
  const arrives = (/** @type {string} */ path) => until(`/${path} to arrive`, () => nogon.urls().includes(site.base + path));

  test('without a server the popup leads to the settings', async () => {
    const page = await browser.visit(`${site.base}first`);
    await sleep(1500);
    const view = await popup('first');
    await says(/Nogon isn’t set up yet/);
    const before = (await browser.firefox.handles()).length;
    await press('Set up Nogon');
    await until('the settings page', async () => (await browser.firefox.handles()).length !== before || !(await browser.firefox.handles()).includes(view));
    for (const tab of await browser.firefox.handles()) if (![browser.inside, browser.first, page].includes(tab)) await browser.shut(tab);
    await browser.shut(page);
  });

  test('setting up takes a few keys and no mouse', async () => {
    const tab = await settings();
    assert.equal(await focused(), 'address');
    await type('not an address');
    await browser.firefox.keys(ENTER);
    await says(/This isn’t a web address/);
    assert.equal(await focused(), 'address');
    await browser.firefox.run(() => /** @type {HTMLInputElement} */ (document.activeElement).select());
    await type(`127.0.0.1:${nogon.port}`);
    await browser.firefox.keys(TAB);
    assert.equal(await focused(), 'token');
    await type('wrong');
    await browser.firefox.keys(ENTER);
    await says(/Nogon doesn’t accept the token\s+Check the access token above/);
    await browser.firefox.run(() => { const field = /** @type {HTMLInputElement} */ (document.getElementById('token')); field.focus(); field.select(); });
    await type('right');
    await browser.firefox.keys(ENTER);
    await says(/Connected to Nogon test at 127\.0\.0\.1/);
    await browser.shut(tab);
  });

  test('an address where nothing runs, and one where something else does', async () => {
    const tab = await settings();
    const fill = (/** @type {string} */ value) => browser.firefox.run((v) => { const field = /** @type {HTMLInputElement} */ (document.getElementById('address')); field.value = v; field.dispatchEvent(new Event('input', { bubbles: true })); }, value);
    await fill('http://127.0.0.1:1');
    await press('Connect');
    await says(/Firefox can’t connect to|Nothing answers at/);
    await says(/Use this address anyway/);
    assert.equal((await browser.storage('local')).settings.addresses[0].base, nogon.base, 'the working address is kept');
    await fill(site.base);
    await press('Connect');
    await says(/isn’t Nogon/);
    await fill(nogon.base);
    await press('Connect');
    await says(/Connected to Nogon/);
    await browser.shut(tab);
  });

  test('a saved page, its label, and a rule with undo', async () => {
    const page = await browser.visit(`${site.base}essay`);
    await arrives('essay');
    const view = await popup('essay');
    await says(/^Saved just now\s+Page essay/);
    await browser.firefox.click('css selector', 'summary');
    await browser.firefox.click('css selector', '#label-text');
    await type('to read');
    await browser.firefox.keys(ENTER);
    await says(/Label set to “to read”/);
    await press('Never save this page');
    await says(/won’t be saved by itself any more/);
    assert.equal(nogon.rules.skip.length, 1);
    await press('Undo');
    await until('the rule to be gone', () => !nogon.rules.skip.length);
    await until('the note to be gone', async () => !/any more/.test(await browser.text()));
    await browser.shut(view);
    await browser.shut(page);
  });

  test('while Nogon is away the popup says so, fits, and gets things going again', async () => {
    await nogon.stop();
    const pages = [];
    for (const path of ['w1', 'w2', 'w3', 'w4', 'w5', 'w6']) {
      pages.push(await browser.visit(site.base + path));
      await until(`${path} to be kept`, async () => (await browser.storage()).status.waiting.items.some((/** @type {any} */ i) => i.url.endsWith(path)));
    }
    const view = await popup('w6');
    const text = await says(/5 other pages waiting/);
    assert.match(text, /^Waiting for Nogon/);
    assert.match(text, /Nothing answers at 127\.0\.0\.1/);
    assert.match(text, /Next try in \d+ s|Trying…/);
    await browser.firefox.narrow(350);
    const height = await browser.firefox.run(() => document.body.getBoundingClientRect().height);
    assert.ok(height <= 600, `the popup would be ${height} px tall, Firefox shows 600`);
    const badge = await browser.within(async () => { const { action } = /** @type {any} */ (globalThis).browser; return [await action.getBadgeText({}), await action.getTitle({})]; });
    assert.deepEqual(badge, ['6', `Madeleine\nNothing answers at 127.0.0.1:${nogon.port}\n6 pages waiting`]);
    // When it's due, it takes a moment until it starts. Here that moment lasts, because nobody wakes up to do it.
    await browser.doze();
    await browser.within(async () => {
      const { alarms, storage: { session } } = /** @type {any} */ (globalThis).browser;
      await alarms.clearAll();
      const { status } = await session.get('status');
      await session.set({ status: { ...status, link: { ...status.link, state: 'down', next: Date.now() } } });
    });
    await says(/Change address\s+Trying…/);
    await nogon.start();
    await press('Try now');
    await says(/^Saved just now/);
    for (const path of ['w1', 'w2', 'w3', 'w4', 'w5', 'w6']) await arrives(path);
    await until('the badge to be gone', () => browser.within(async () => await /** @type {any} */ (globalThis).browser.action.getBadgeText({}) === ''));
    await browser.shut(view);
    for (const tab of pages) await browser.shut(tab);
  });

  test('waiting pages can be discarded, one by one and all, but not by accident', async () => {
    await nogon.stop();
    const pages = [];
    for (const path of ['d1', 'd2', 'd3']) {
      pages.push(await browser.visit(site.base + path));
      await until(`${path} to be kept`, async () => (await browser.storage()).status.waiting.items.some((/** @type {any} */ i) => i.url.endsWith(path)));
    }
    const tab = await settings('#waiting');
    await says(/3 pages, /);
    await browser.firefox.click('css selector', '#pages li:first-child button');
    await says(/2 pages, /);
    await press('Discard all');
    await says(/Discard 2 pages\? What hasn’t reached Nogon can’t be brought back/);
    assert.equal(await focused(), 'discard-no');
    await press('Keep them');
    assert.equal((await browser.storage()).status.waiting.count, 2);
    await press('Discard all');
    await press('Discard 2 pages');
    await says(/None\. Pages are listed here/);
    assert.equal((await browser.storage()).status.waiting.count, 0);
    await browser.shut(tab);
    for (const page of pages) await browser.shut(page);
    await nogon.start();
  });

  test('saving by hand, with the button and with the shortcut', async () => {
    await browser.send('settings', { changes: { auto: false } });
    const page = await browser.visit(`${site.base}byhand`);
    await until('the page', () => browser.firefox.run(() => document.readyState === 'complete').catch(() => false));
    const view = await popup('byhand');
    await says(/Pages are saved only when you ask/);
    await press('Save this page');
    await says(/^Saved just now/);
    await arrives('byhand');
    await browser.shut(view);
    await browser.shut(page);
    const other = await browser.visit(`${site.base}shortcut`);
    await until('the page', () => browser.firefox.run(() => document.readyState === 'complete').catch(() => false));
    await sleep(500);
    await browser.firefox.shortcut();
    await arrives('shortcut');
    await browser.shut(other);
    await browser.send('settings', { changes: { auto: true } });
  });

  test('the shortcut is about the page it was pressed on', async (t) => {
    await browser.send('settings', { changes: { auto: false } });
    t.after(() => browser.send('settings', { changes: { auto: true } }));
    await t.test('even if the website hasn’t answered yet', async () => {
      const tab = await browser.firefox.newTab();
      await browser.firefox.switchTo(tab);
      await browser.firefox.run((url) => { location.href = url; }, `${site.base}patient?wait=2000`);
      const now = () => browser.within(async () => (await /** @type {any} */ (globalThis).browser.tabs.query({ status: 'loading' })).map((/** @type {any} */ { url }) => url));
      await until('Firefox to load it', async () => (await now()).length);
      assert.deepEqual(await now(), ['about:blank']);
      await browser.firefox.shortcut();
      await arrives('patient?wait=2000');
      await browser.shut(tab);
      // That it's a PDF shows even later, and its address doesn't say so.
      const paper = await browser.firefox.newTab();
      await browser.firefox.switchTo(paper);
      await browser.firefox.run((url) => { location.href = url; }, `${site.base}paper?wait=1500`);
      await until('Firefox to load it', async () => (await now()).includes('about:blank'));
      await browser.firefox.shortcut();
      await arrives('paper?wait=1500');
      await browser.shut(paper);
    });
    await t.test('even if somebody has moved on before the extension is awake', async () => {
      const wanted = await browser.visit(`${site.base}wanted`);
      const other = await browser.visit(`${site.base}other`);
      await browser.firefox.switchTo(wanted);
      await browser.doze();
      await browser.firefox.shortcut();
      await browser.firefox.switchTo(other);
      await until('a page to arrive', () => nogon.urls().some((url) => /wanted|other/.test(url)));
      assert.deepEqual(nogon.urls().filter((url) => /wanted|other/.test(url)), [`${site.base}wanted`]);
      await browser.shut(other);
      await browser.shut(wanted);
    });
  });

  test('a fault of its own is called that, without looking for others', async () => {
    const page = await browser.visit(`${site.base}fault`);
    await arrives('fault');
    const view = await popup('fault');
    await says(/^Saved/);
    const fail = (/** @type {boolean} */ on) => browser.within(async (value) => {
      const { SubtleCrypto } = await /** @type {any} */ (globalThis).browser.runtime.getBackgroundPage();
      SubtleCrypto.prototype.works ??= SubtleCrypto.prototype.digest;
      SubtleCrypto.prototype.digest = value ? () => { throw new Error('Made up by a test'); } : SubtleCrypto.prototype.works;
    }, on);
    await fail(true);
    await press('Save again');
    await says(/^Not saved\s+Page fault\s+Madeleine couldn’t process this page\. That’s a fault in the extension/);
    await sleep(1500);
    assert.doesNotMatch(await browser.text(), /Firefox doesn’t let extensions read/);
    assert.equal((await browser.problems()).filter((/** @type {string} */ error) => /Made up by a test/.test(error)).length, 1);
    await fail(false);
    await press('Try again');
    await says(/^Saved just now/);
    await browser.shut(view);
    await browser.shut(page);
  });

  test('pages Firefox keeps to itself are named as such', async () => {
    const page = await browser.visit('about:license');
    const view = await browser.popup(await browser.idOf('about:license'));
    await says(/This page can’t be saved\s+Firefox keeps extensions out of its own pages/);
    await browser.shut(view);
    // The shortcut has nothing to say it with but the button.
    await browser.firefox.switchTo(page);
    await browser.firefox.shortcut();
    await sleep(300);
    await browser.shut(page);
  });

  test('the icon keeps its shape when the toolbar button is drawn', async () => {
    const shape = await browser.within(async () => {
      const image = new Image();
      image.src = '/icons/madeleine.svg';
      await image.decode();
      return [image.naturalWidth, image.naturalHeight];
    });
    assert.equal(shape[0], shape[1]);
  });

  test('what changes in the very moment the popup opens is not missed', async () => {
    const missed = await browser.within(async () => {
      const { browser } = /** @type {any} */ (globalThis);
      const { follow } = await import(browser.runtime.getURL('src/ui/dom.js'));
      const { recent } = await browser.storage.session.get('recent');
      const missed = [];
      for (let i = 0; i < 60; i++) {
        const opening = follow(() => {});
        for (let trips = i % 6; trips > 0; trips--) await browser.runtime.getPlatformInfo();
        await browser.storage.session.set({ recent: [{ url: `change ${i}` }] });
        const data = await opening;
        await new Promise((resolve) => setTimeout(resolve, 20));
        if (data.recent[0].url !== `change ${i}`) missed.push(i % 6);
      }
      await browser.storage.session.set({ recent });
      return missed;
    });
    assert.deepEqual(missed, []);
  });

  test('recent pages are keyboard-accessible links, only for web addresses', async () => {
    const page = await browser.visit(`${site.base}first`);
    await arrives('first');
    const view = await popup('first');
    await says(/^Saved/);
    // The open page is filtered out of the recent list (o.url !== page.key),
    // so the synthetic entries must use different addresses.
    const webUrl = `${site.base}other`;
    const fixture = [
      { url: webUrl, title: 'Other page', kind: 'page', at: Date.now(), level: 0, manual: false },
      { url: 'about:blank', title: 'Not a web page', kind: 'page', at: Date.now(), level: 0, manual: false },
    ];
    // Save the prior data and set the fixture inside the extension context.
    const prior = await browser.within(async (rows) => {
      const { browser } = /** @type {any} */ (globalThis);
      const { recent } = await browser.storage.session.get('recent');
      await browser.storage.session.set({ recent: rows });
      return recent;
    }, fixture);
    await until('the recent list to show the link', () => browser.firefox.run(() => document.querySelectorAll('#recent a').length === 1).catch(() => false));
    const look = await browser.firefox.run(() => {
      const link = document.querySelector('#recent a');
      const items = [...document.querySelectorAll('#recent li')];
      return {
        tag: link?.tagName,
        href: link?.href,
        count: items.length,
        spans: items.filter((li) => li.querySelector('span') && !li.querySelector('a')).length,
      };
    });
    assert.equal(look.tag, 'A');
    assert.equal(look.href, webUrl);
    assert.equal(look.count, 2);
    assert.equal(look.spans, 1, 'non-web addresses are not links');
    // Focus survives a rebuild triggered by a changed timestamp. Wait for the
    // row's time text to actually change, not for a fixed delay.
    await browser.firefox.run(() => document.querySelector('#recent a').focus());
    const timeBefore = await browser.firefox.run(() => document.querySelector('#recent li span:last-child')?.textContent);
    await browser.within(async (rows) => {
      const { browser } = /** @type {any} */ (globalThis);
      await browser.storage.session.set({ recent: rows });
    }, fixture.map((row) => ({ ...row, at: row.at - 60_000 })));
    await until('the row time to change', async () => {
      const now = await browser.firefox.run(() => document.querySelector('#recent li span:last-child')?.textContent);
      return now !== timeBefore;
    });
    const stillFocused = await browser.firefox.run((expected) => {
      const el = document.activeElement;
      return el?.tagName === 'A' && el.href === expected;
    }, webUrl);
    assert.ok(stillFocused, 'focus stays on the link after a timestamp change rebuilds the list');
    // Restore the prior data.
    await browser.within(async (rows) => {
      const { browser } = /** @type {any} */ (globalThis);
      await browser.storage.session.set({ recent: rows });
    }, prior);
    await browser.shut(view);
    await browser.shut(page);
  });

  test('the extension reports no errors of its own', async () => {
    assert.deepEqual((await browser.problems()).filter((/** @type {string} */ error) => !/Made up by a test/.test(error)), []);
  });
});
