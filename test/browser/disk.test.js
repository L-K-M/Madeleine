// When Firefox can't write to its storage, for example because the disk is full.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { person } from './lib/person.js';
import { fakeNogon, website } from './lib/servers.js';
import { missing, open, sleep, until } from './lib/setup.js';

describe('a full disk', { skip: missing, timeout: 100_000 }, () => {
  /** Longer than the pause between two signs of life, see awake.js. */
  const IDLE = 15_000;
  /** @type {Awaited<ReturnType<typeof website>>} */ let site;
  /** @type {Awaited<ReturnType<typeof fakeNogon>>} */ let nogon;
  /** @type {Awaited<ReturnType<typeof open>>} */ let browser;
  before(async () => {
    [site, nogon] = await Promise.all([website(), fakeNogon()]);
    browser = await open({ settings: { address: nogon.base }, prefs: { 'extensions.background.idle.timeout': IDLE } });
    await nogon.stop();
  });
  after(async () => { await browser?.close(); await Promise.all([site?.close(), nogon?.close()]); });

  const { says, popup } = person(() => browser);
  const running = () => browser.within(() => !!/** @type {any} */ (globalThis).browser.extension.getBackgroundPage());
  /** Makes writing or removing fail in the background, until it's stopped or told otherwise. @param {'put' | 'delete'} what @param {boolean} fails */
  const fail = (what, fails) => browser.within(async (name, on) => {
    const page = await /** @type {any} */ (globalThis).browser.runtime.getBackgroundPage();
    const { prototype } = page.IDBObjectStore;
    page.untouched ??= { put: prototype.put, delete: prototype.delete };
    prototype[name] = on ? () => { throw new page.DOMException('The disk is full', 'QuotaExceededError'); } : page.untouched[name];
  }, what, fails);
  /** @returns {Promise<number>} pages on disk */
  const onDisk = () => browser.within(() => new Promise((resolve, reject) => {
    const opening = indexedDB.open('waiting');
    opening.onerror = () => reject(opening.error);
    opening.onsuccess = () => {
      const counting = opening.result.transaction('contents').objectStore('contents').count();
      counting.onsuccess = () => { opening.result.close(); resolve(counting.result); };
    };
  }));
  const status = async () => (await browser.storage()).status;

  test('pages that exist only in memory outlive an idle background, and reach the disk once there is room', async () => {
    await fail('put', true);
    const tab = await browser.visit(`${site.base}memory`);
    await until('the page to be kept in memory', async () => { const { waiting, unsaved } = await status(); return waiting.count === 1 && unsaved; });
    assert.equal(await onDisk(), 0);
    const view = await popup(`${site.base}memory`);
    await says(/Firefox can’t write to its storage, so waiting pages are lost when it closes/);
    await browser.shut(view);
    await sleep(IDLE + 5000);
    assert.equal(await running(), true);
    assert.equal((await status()).waiting.count, 1);

    await fail('put', false);
    const other = await browser.visit(`${site.base}room`);
    await until('both to be on disk', async () => await onDisk() === 2);
    await until('the warning to be gone', async () => !(await status()).unsaved);
    await browser.shut(other);
    await browser.shut(tab);
  });

  test('a discarded page is not sent later, even if it could not be removed from the disk', async () => {
    await fail('delete', true);
    const { waiting } = await status();
    const { id } = waiting.items.find((/** @type {Item} */ item) => item.url.endsWith('memory'));
    await browser.send('discard', { ids: [id] });
    await until('the list to be shorter', async () => (await status()).waiting.count === 1);
    assert.equal(await onDisk(), 2);
    // With everything on disk again, nothing keeps it from stopping.
    await until('the background to be stopped', async () => !await running(), IDLE + 15_000);
    await nogon.start();
    await browser.send('retry');
    await until('the other page to arrive', () => nogon.urls().some((url) => url.endsWith('room')));
    await until('the disk to be empty', async () => await onDisk() === 0);
    assert.deepEqual(nogon.attempts.map(({ body }) => body.url), [`${site.base}room`]);
  });
});
