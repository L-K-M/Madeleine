// Has Mozilla sign the version in manifest.json, because Firefox keeps nothing else, and puts into dist/
// what a release consists of: the package, and updates.json, from which copies that are already installed
// learn about it (`update_url` in manifest.json).
//
//   WEB_EXT_API_KEY=… WEB_EXT_API_SECRET=… npm run sign
//
// Mozilla takes every version only once, and approving one can take a day. `web-ext sign` alone gives up
// before that, and trying again fails, because the version is already there. So this asks Mozilla first and
// hands the version in only if it's new. It can be run again at any time and goes on where it stopped.

import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const WEB_EXT = join(ROOT, 'node_modules/.bin/web-ext');
/** How often in a row Mozilla may fail to answer before that counts as a failure. */
const HICCUPS = 12;

const { values: options } = parseArgs({ options: {
  /** Seconds to wait for Mozilla's approval. */
  patience: { type: 'string', default: '1500' },
  /** Seconds between two questions. */
  pause: { type: 'string', default: '10' },
} });
const { WEB_EXT_API_KEY: key, WEB_EXT_API_SECRET: secret, WEB_EXT_AMO_BASE_URL: api = 'https://addons.mozilla.org/api/v5/' } = process.env;
const { name, version, homepage_url: home, browser_specific_settings: { gecko: { id, strict_min_version } } } = JSON.parse(readFileSync(join(ROOT, 'manifest.json'), 'utf8'));

/** Asks Mozilla for something, in the name of whoever the keys belong to. @param {string} url */
function get(url) {
  const encode = (/** @type {object} */ part) => Buffer.from(JSON.stringify(part)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  // Mozilla doesn't accept more than five minutes.
  const claim = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ iss: key, jti: randomUUID(), iat: now, exp: now + 300 })}`;
  const token = `${claim}.${createHmac('sha256', String(secret)).update(claim).digest('base64url')}`;
  return fetch(url, { headers: { accept: 'application/json', authorization: `JWT ${token}` }, signal: AbortSignal.timeout(60_000) });
}

/**
 * What Mozilla knows about this version, or undefined if it was never handed in.
 * @returns {Promise<{ edit_url: string, file: { status: string, url: string, hash: string } } | undefined>}
 */
async function ask() {
  for (let i = 1; ; i++) {
    const { status, text } = await get(`${api}addons/addon/${id}/versions/v${version}/`)
      .then(async (answer) => ({ status: answer.status, text: await answer.text() }))
      .catch((error) => ({ status: 0, text: String(error.cause ?? error) }));
    if (status === 200) return JSON.parse(text);
    if (status === 404) return undefined;
    const trouble = `${status || 'no answer'}, ${text.slice(0, 300)}`;
    if (status === 401) throw new Error(`Mozilla doesn't accept the keys (${trouble}).`);
    // Without an answer, or when Mozilla has trouble of its own, it may work in a moment.
    if ((status && status < 500 && status !== 429) || i >= HICCUPS) throw new Error(`Mozilla doesn't say whether it has ${version} (${trouble}).`);
    await sleep(Number(options.pause) * 1000);
  }
}

/** Waits until Mozilla has approved the version. */
async function approved() {
  const end = Date.now() + Number(options.patience) * 1000;
  for (;;) {
    const known = await ask();
    if (known?.file.status === 'public') return known;
    if (known?.file.status === 'disabled') throw new Error(`Mozilla has turned ${version} down or disabled it. The reason is at ${known.edit_url}. The next try needs a new version number.`);
    if (Date.now() > end) throw new Error(`Mozilla has ${version} but hasn't approved it yet, which can take a day. Run this again later. It goes on from here.`);
    await sleep(Number(options.pause) * 1000);
  }
}

/** Everything in a package except the signature. @param {string} file @param {string} folder an empty one to unpack it */
function contents(file, folder) {
  execFileSync('unzip', ['-q', file, '-d', folder]);
  const paths = readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => relative(folder, join(entry.parentPath, entry.name)));
  return new Map(paths.filter((path) => !path.startsWith('META-INF/')).map((path) => {
    const content = readFileSync(join(folder, path));
    // Mozilla writes the manifest anew, so only what it says can be compared.
    return [path, path === 'manifest.json' ? JSON.parse(content.toString()) : content];
  }));
}

/** @param {string} work an empty folder */
async function main(work) {
  if (!key || !secret) throw new Error("WEB_EXT_API_KEY and WEB_EXT_API_SECRET aren't set. On GitHub they come from the repository's secrets AMO_JWT_ISSUER and AMO_JWT_SECRET.");

  if (await ask()) console.log(`Mozilla already has ${version}.`);
  else {
    const { status, signal, error } = spawnSync(WEB_EXT, ['sign', '--channel=unlisted', '--approval-timeout=0'], { cwd: ROOT, stdio: 'inherit' });
    if (error) throw new Error(`web-ext doesn't start (${error.message}). "npm install" gets it.`);
    // It would use the same upload again next time, however old that is by then.
    rmSync(join(ROOT, '.amo-upload-uuid'), { force: true });
    // If only the answer got lost, Mozilla has the version all the same.
    if (status !== 0 && !await ask()) {
      if (signal) throw new Error(`web-ext was stopped by ${signal} before Mozilla took ${version}. Run this again.`);
      throw new Error(`Mozilla hasn't taken ${version}. The reason is above.`);
    }
  }

  console.log('Waiting for Mozilla to approve it.');
  const { file } = await approved();
  const answer = await get(file.url);
  if (!answer.ok) throw new Error(`Mozilla has signed ${version} but doesn't hand it out: ${answer.status}. Run this again.`);
  const signed = Buffer.from(await answer.arrayBuffer());
  const hash = `sha256:${createHash('sha256').update(signed).digest('hex')}`;
  if (hash !== file.hash) throw new Error('The signed package arrived damaged. Run this again.');

  // Mozilla may have got this version earlier, from another commit.
  writeFileSync(join(work, 'signed.xpi'), signed);
  execFileSync(WEB_EXT, ['build', '--artifacts-dir', join(work, 'built'), '--filename', 'built.zip'], { cwd: ROOT });
  const theirs = contents(join(work, 'signed.xpi'), join(work, 'theirs'));
  const ours = contents(join(work, 'built/built.zip'), join(work, 'ours'));
  const different = [...new Set([...theirs.keys(), ...ours.keys()])].filter((path) => !isDeepStrictEqual(theirs.get(path), ours.get(path))).sort();
  if (different.length) throw new Error(`Mozilla got a different ${version} before, so what it signed isn't this one. A version number can't be used twice, so raise it. Different: ${different.join(', ')}`);

  const xpi = `${name}-v${version}-firefox.xpi`;
  const update = { version, update_link: `${home}/releases/download/v${version}/${xpi}`, update_hash: hash, applications: { gecko: { strict_min_version } } };
  const out = join(ROOT, 'dist');
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, xpi), signed);
  writeFileSync(join(out, 'updates.json'), `${JSON.stringify({ addons: { [id]: { updates: [update] } } }, null, 2)}\n`);
  console.log(`Signed: ${join(out, xpi)}`);
}

const work = mkdtempSync(join(tmpdir(), 'madeleine-sign-'));
try {
  await main(work);
} catch (error) {
  // GitHub shows this at the top of the run.
  console.error(`${process.env.GITHUB_ACTIONS ? '::error::' : ''}${/** @type {Error} */ (error).message.replace(/\s+/g, ' ')}`);
  process.exitCode = 1;
} finally {
  rmSync(work, { recursive: true, force: true });
}
