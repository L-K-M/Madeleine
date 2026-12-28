// Takes the picture in the README, docs/popup.png: the popup during an upload, without Nogon, and afterwards.
// Needs Firefox and geckodriver, like the browser tests, and port 4433.
import { mkdirSync, writeFileSync } from 'node:fs';
import { fakeNogon, serve } from '../test/browser/lib/servers.js';
import { open, sleep, until } from '../test/browser/lib/setup.js';

const WIDTH = 350;
const GAP = 24;
const HOST = 'nogon.home';
const TITLES = ['How tides work', 'Nine essays on walking', 'The bridges of Bern', 'Sourdough, step by step', 'Collected letters, 1835 to 1852'];
const words = 'The quick brown fox jumps over the lazy dog while the archive quietly grows. ';

let sheet = '';
const site = await serve((request, response) => {
  const title = TITLES[Number(request.url?.slice(1))];
  if (!title && request.url !== '/sheet') return response.writeHead(404).end();
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(title ? `<!doctype html><title>${title}</title><p>${words.repeat(title.startsWith('Collected') ? 36_000 : 9)}</p>` : sheet);
});
const nogon = await fakeNogon({ port: 4433 });
const browser = await open({
  settings: { address: `http://${HOST}:4433/` },
  prefs: { 'network.dns.localDomains': HOST, 'layout.css.devPixelsPerPx': '2.0', 'layout.css.prefers-color-scheme.content-override': 1 },
});
const { firefox } = browser;
await firefox.resize(1000, 900);
const status = async () => (await browser.storage()).status;
const saved = (/** @type {number} */ page) => until(`page ${page} to be saved`, async () => (await browser.storage()).saved?.[`${site.base}${page}`]);
const waits = (/** @type {number} */ page) => until(`page ${page} to wait`, async () => (await status()).waiting.items.some((/** @type {Item} */ item) => item.url === `${site.base}${page}`));
/** @type {{ data: string, height: number }[]} */
const pictures = [];

/** Opens the popup for a page and takes its picture once it says something. @param {number} page @param {RegExp} says */
async function take(page, says) {
  const popup = await browser.popup(await browser.idOf(`${site.base}${page}`));
  await firefox.narrow(WIDTH);
  await until(`the popup to say ${says}`, async () => says.test(await browser.text().catch(() => '')));
  await sleep(300);
  const height = await firefox.run(() => Math.ceil(document.body.getBoundingClientRect().height));
  pictures.push({ data: (await firefox.screenshot()).toString('base64'), height });
  await browser.shut(popup);
}

for (const page of [0, 1]) {
  await browser.visit(`${site.base}${page}`);
  await saved(page);
}
nogon.mood = 'slow';
await browser.visit(`${site.base}4`);
await until('a good part of the upload', async () => { const [upload] = (await status()).sending; return upload?.stage === 'upload' && upload.sent / upload.total > 0.35; });
await take(4, /Uploading/);
await saved(4);

nogon.mood = undefined;
await nogon.stop();
for (const page of [2, 3]) {
  await browser.visit(`${site.base}${page}`);
  await waits(page);
}
await take(3, /Next try in/);

await nogon.start();
await browser.send('retry');
await saved(3);
await take(3, /^Saved/);

sheet = `<!doctype html><title>Popup</title><style>
  body { margin: 0; padding: ${GAP}px; display: flex; align-items: start; gap: ${GAP}px; background: #dedbd7; }
  div { width: ${WIDTH}px; overflow: hidden; border-radius: 8px; box-shadow: 0 1px 6px #0004; }
  img { display: block; }
</style>${pictures.map(({ data, height }) => `<div style="height: ${height}px"><img style="zoom: 0.5" src="data:image/png;base64,${data}"></div>`).join('')}`;
const width = pictures.length * (WIDTH + GAP) + GAP;
const height = Math.max(...pictures.map((picture) => picture.height)) + 2 * GAP;
await browser.visit(`${site.base}sheet`);
await until('the pictures', () => firefox.run((n) => document.readyState === 'complete' && document.images.length === n, pictures.length).catch(() => false));
const [w, h] = await firefox.run(() => [outerWidth - innerWidth, outerHeight - innerHeight]);
await firefox.resize(width + w, height + h);
await sleep(500);
const folder = new URL('../docs/', import.meta.url);
mkdirSync(folder, { recursive: true });
writeFileSync(new URL('popup.png', folder), await firefox.screenshot());
await browser.close();
process.exit();
