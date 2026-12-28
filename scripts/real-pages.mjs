// Opens real websites and compares what reaches Nogon with what a person sees. Test pages are tidy, the web isn't.
// Usage: node scripts/real-pages.mjs [address …], with Firefox and geckodriver like the browser tests.
import { fakeNogon } from '../test/browser/lib/servers.js';
import { open, sleep, until } from '../test/browser/lib/setup.js';

const PAGES = [
  'https://en.wikipedia.org/wiki/Madeleine_(cake)', 'https://github.com/mozilla/web-ext', 'https://stackoverflow.com/questions/11227809',
  'https://news.ycombinator.com/', 'https://www.srf.ch/news', 'https://www.theguardian.com/international', 'https://www.heise.de/',
  'https://meta.discourse.org/t/96331', 'https://www.youtube.com/watch?v=jNQXAC9IVRw', 'https://www.reddit.com/r/firefox/',
  'https://lit.dev/', 'https://web.dev/articles/shadowdom-v1', 'https://bsky.app/profile/bsky.app', 'https://react.dev/learn',
  'https://www.ikea.com/ch/en/', 'https://store.steampowered.com/app/620/Portal_2/', 'https://duckduckgo.com/?q=madeleine+cake', 'https://www.w3.org/TR/css-grid-1/',
];
/** How much of the visible text has to arrive. Some words only touch on screen, so it's never quite all of it. */
const ENOUGH = 0.98;

const host = (/** @type {string} */ url) => { try { return new URL(url).hostname; } catch { return ''; } };
const words = (/** @type {string} */ text) => text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];
const nogon = await fakeNogon();
const browser = await open({ settings: { address: nogon.base } });
const { firefox } = browser;
const status = async () => (await browser.storage()).status;
let bad = 0;

for (const address of process.argv.length > 2 ? process.argv.slice(2) : PAGES) {
  const start = Date.now();
  const tab = await browser.visit(address);
  const here = await until('the page to open', async () => host(await firefox.run(() => location.href).catch(() => '')), 30_000);
  const versions = () => nogon.stored.filter((r) => r.at > start && host(r.body.url) === here);
  const arrived = await until('it to arrive', () => versions().length, 12_000).catch(() => 0);
  await sleep(1500);
  const visible = words(await firefox.run(() => document.body.innerText).catch(() => ''));
  if (!arrived) {
    const known = Object.values((await browser.storage()).tabs).find(({ url }) => host(url) === here);
    if (known?.skip !== 'error-page') bad++;
    console.log(`${known?.skip === 'error-page' ? '– ' : '✖ '}${here}: ${known?.skip === 'error-page' ? `the website answered with an error (${known.status})` : `never arrived (${known?.skip || 'no reason known'})`}`);
    await browser.shut(tab);
    continue;
  }
  // Closed now, its last state follows. That may wait a while, unless it's asked for.
  await browser.shut(tab);
  await sleep(1500);
  await browser.send('retry');
  await until('nothing to be left', async () => { const { waiting, sending } = await status(); return !waiting.count && !sending.length; });
  const { body } = /** @type {import('../test/browser/lib/servers.js').Received} */ (versions().at(-1));
  const text = body.text ?? await browser.within((html) => {
    const page = new DOMParser().parseFromString(html, 'text/html');
    for (const element of page.querySelectorAll('script, style, noscript')) element.remove();
    return page.body.textContent;
  }, body.html);
  const all = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const missing = visible.filter((word) => !all.includes(word));
  const share = 1 - missing.length / (visible.length || 1);
  if (share < ENOUGH) bad++;
  console.log(`${share < ENOUGH ? '✖ ' : '✔ '}${here}: ${(100 * share).toFixed(1)} % of ${visible.length} words, ${Math.round(JSON.stringify(body).length / 1000)} kB${missing.length ? `. Not found: ${[...new Set(missing)].slice(0, 8).join(', ')}` : ''}`);
}
await browser.close();
await nogon.close();
process.exit(bad ? 1 : 0);
