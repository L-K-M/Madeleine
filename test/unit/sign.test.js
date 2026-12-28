import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const manifest = JSON.parse(readFileSync(join(ROOT, 'manifest.json'), 'utf8'));
const { version, browser_specific_settings: { gecko: { id, update_url, strict_min_version } } } = manifest;
const XPI = `Madeleine-v${version}-firefox.xpi`;
const KEY = 'user:12345:67';
const SECRET = 'secret';

const folder = mkdtempSync(join(tmpdir(), 'madeleine-sign-test-'));
after(() => rmSync(folder, { recursive: true, force: true }));
let count = 0;
const fresh = () => join(folder, String(++count));

/** A copy of the project with things lying around, because the script leaves its results where it is. */
const project = fresh();
for (const name of ['LICENSE', 'README.md', 'manifest.json', 'package.json', 'web-ext-config.cjs', 'icons', 'scripts', 'src']) cpSync(join(ROOT, name), join(project, name), { recursive: true });
symlinkSync(join(ROOT, 'node_modules'), join(project, 'node_modules'));
mkdirSync(join(project, 'notes'));
writeFileSync(join(project, 'notes/private.txt'), 'Not for Mozilla.');
const DIST = join(project, 'dist');
const released = () => existsSync(DIST) ? readdirSync(DIST).sort() : [];

/** Packs like Mozilla: with a signature, and without the line break at the end of the manifest. @param {Buffer} upload @param {Record<string, string>} [changes] */
function signed(upload, changes = {}) {
  const work = fresh();
  mkdirSync(join(work, 'META-INF'), { recursive: true });
  writeFileSync(join(work, 'upload.zip'), upload);
  execFileSync('unzip', ['-q', 'upload.zip'], { cwd: work });
  rmSync(join(work, 'upload.zip'));
  writeFileSync(join(work, 'META-INF/mozilla.rsa'), 'signature');
  writeFileSync(join(work, 'manifest.json'), readFileSync(join(work, 'manifest.json'), 'utf8').trimEnd());
  for (const [path, content] of Object.entries(changes)) writeFileSync(join(work, path), content);
  execFileSync('zip', ['-qr', '../signed.zip', '.'], { cwd: work });
  const file = readFileSync(join(folder, 'signed.zip'));
  rmSync(join(folder, 'signed.zip'));
  return file;
}
/** What `web-ext` makes of this folder. */
const built = (() => {
  const work = fresh();
  execFileSync(join(project, 'node_modules/.bin/web-ext'), ['build', '--artifacts-dir', work, '--filename', 'a.zip'], { cwd: project });
  return readFileSync(join(work, 'a.zip'));
})();

// ---- A stand-in for Mozilla ----

/** @typedef {{ status: 'unreviewed' | 'public' | 'disabled', content: Buffer }} Version */
/** @type {Version | undefined} */
let known;
/** How often this version was handed in. */
let handedIn = 0;
/** @type {Map<string, Buffer>} */
const uploads = new Map();
/** What goes differently: called before every answer, may give one itself. @type {(request: string) => { status: number, json?: object } | 'hang up' | void} */
let twist = () => {};
let damage = false;

const amo = createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  const { pathname } = new URL(request.url ?? '', 'http://amo');
  const reply = (/** @type {number} */ status, /** @type {object} */ json) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(json));

  const [claim, signature] = (/^JWT (.+)\.(.+)$/.exec(request.headers.authorization ?? '') ?? []).slice(1);
  const { iss, iat, exp } = JSON.parse(Buffer.from(claim?.split('.')[1] ?? 'e30', 'base64url').toString());
  if (iss !== KEY || exp - iat > 300 || createHmac('sha256', SECRET).update(claim).digest('base64url') !== signature) return reply(401, { detail: 'Unknown JWT iss (issuer).' });

  const base = `http://${request.headers.host}`;
  const detail = () => known && { id: 7, version, edit_url: 'https://amo.example/edit', file: { status: known.status, url: `${base}/files/madeleine.xpi`, hash: `sha256:${createHash('sha256').update(known.content).digest('hex')}` } };
  const asked = `${request.method} ${pathname}`;
  const special = twist(asked);
  if (special === 'hang up') return request.socket.destroy();
  if (special) return reply(special.status, special.json ?? {});

  if (asked === 'POST /api/v5/addons/upload/') {
    const form = await new Response(body, { headers: { 'content-type': request.headers['content-type'] ?? '' } }).formData();
    const uuid = `upload-${uploads.size}`;
    uploads.set(uuid, Buffer.from(await /** @type {File} */ (form.get('upload')).arrayBuffer()));
    assert.equal(form.get('channel'), 'unlisted');
    return reply(201, { uuid });
  }
  if (asked.startsWith('GET /api/v5/addons/upload/')) return reply(200, { uuid: pathname.split('/').at(-2), processed: true, valid: true });
  if (asked === `PUT /api/v5/addons/addon/${id}/`) {
    handedIn++;
    if (known) return reply(409, { version: [`Version ${version} already exists.`] });
    const { upload } = JSON.parse(body.toString()).version;
    known = { status: 'unreviewed', content: signed(/** @type {Buffer} */ (uploads.get(upload))) };
    if (twist('taken') === 'hang up') return request.socket.destroy();
    return reply(200, { guid: id, version: detail() });
  }
  if (asked === `GET /api/v5/addons/addon/${id}/versions/v${version}/`) return known ? reply(200, /** @type {object} */ (detail())) : reply(404, { detail: 'Not found.' });
  if (asked === 'GET /files/madeleine.xpi' && known?.status === 'public') return response.end(damage ? known.content.subarray(1) : known.content);
  reply(404, { detail: 'Not found.' });
});
await new Promise((resolve) => amo.listen(0, '127.0.0.1', () => resolve(undefined)));
after(() => amo.close());
const address = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (amo.address()).port}/api/v5/`;

/** Runs the script like the release does. @param {{ patience?: number, env?: NodeJS.ProcessEnv }} [how] */
async function sign({ patience = 20, env = {} } = {}) {
  const child = spawn(process.execPath, ['scripts/sign.mjs', '--patience', String(patience), '--pause', '0.05'], {
    cwd: project, env: { ...process.env, GITHUB_ACTIONS: '', WEB_EXT_API_KEY: KEY, WEB_EXT_API_SECRET: SECRET, WEB_EXT_AMO_BASE_URL: address, ...env },
  });
  let said = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { said += chunk; });
  const code = await new Promise((resolve) => child.on('close', resolve));
  return { code, said, files: released() };
}
/** Mozilla approves after so many questions. @param {number} questions */
const approveAfter = (questions) => (/** @type {string} */ asked) => {
  if (known && asked.includes('/versions/') && --questions < 0) known.status = 'public';
};

beforeEach(() => {
  known = undefined;
  handedIn = 0;
  uploads.clear();
  twist = () => {};
  damage = false;
  rmSync(DIST, { recursive: true, force: true });
});

test('a new version is handed in, waited for and put down with what installed copies need to know', async () => {
  twist = approveAfter(3);
  const { code, said, files } = await sign();
  assert.equal(code, 0, said);
  assert.equal(handedIn, 1);
  assert.deepEqual(files, [XPI, 'updates.json']);
  const xpi = readFileSync(join(DIST, XPI));
  assert.deepEqual(xpi, known?.content);
  writeFileSync(join(folder, 'uploaded.zip'), /** @type {Buffer} */ (uploads.get('upload-0')));
  const contents = execFileSync('unzip', ['-Z1', join(folder, 'uploaded.zip')], { encoding: 'utf8' }).split('\n').filter((path) => path && !path.endsWith('/'));
  assert.deepEqual(contents.filter((path) => !/^(LICENSE|manifest\.json|icons\/.+\.svg|src\/.+\.(js|html|css))$/.test(path)), []);
  assert.ok(contents.includes('LICENSE'));

  const { addons } = JSON.parse(readFileSync(join(DIST, 'updates.json'), 'utf8'));
  assert.deepEqual(addons, { [id]: { updates: [{
    version,
    update_link: `https://github.com/L-K-M/Madeleine/releases/download/v${version}/${XPI}`,
    update_hash: `sha256:${createHash('sha256').update(xpi).digest('hex')}`,
    applications: { gecko: { strict_min_version } },
  }] } });
  // Installed copies look there forever, so this must never change.
  assert.equal(update_url, 'https://github.com/L-K-M/Madeleine/releases/latest/download/updates.json');
});

test('if Mozilla takes long, running it again goes on from there, also after it was done', async () => {
  const first = await sign({ patience: 0.2 });
  assert.equal(first.code, 1);
  assert.match(first.said, /hasn't approved it yet, which can take a day\. Run this again later/);
  assert.deepEqual(first.files, []);

  /** @type {Version} */ (known).status = 'public';
  for (let i = 0; i < 2; i++) {
    const { code, said, files } = await sign();
    assert.equal(code, 0, said);
    assert.deepEqual(files, [XPI, 'updates.json']);
  }
  assert.equal(handedIn, 1);
});

test('trouble that passes does not matter: Mozilla is down for a moment, or its answer gets lost', async () => {
  let hiccups = 4;
  const approve = approveAfter(2);
  twist = (asked) => {
    if (asked === 'taken') return 'hang up';
    if (known && asked.includes('/versions/') && hiccups-- > 0) return hiccups % 2 ? 'hang up' : { status: 502 };
    return approve(asked);
  };
  const { code, said, files } = await sign();
  assert.equal(code, 0, said);
  assert.equal(handedIn, 1);
  assert.deepEqual(files, [XPI, 'updates.json']);
});

test('a different package under the same number is not released', async () => {
  known = { status: 'public', content: signed(built, { 'src/background/main.js': '// something else', 'src/new.js': '' }) };
  const { code, said, files } = await sign();
  assert.equal(code, 1);
  assert.match(said, /A version number can't be used twice, so raise it\. Different: src\/background\/main\.js, src\/new\.js/);
  assert.deepEqual(files, []);
});

test('what Mozilla turns down, does not take or damages on the way is not released, and the reason is named', async () => {
  known = { status: 'disabled', content: built };
  let result = await sign();
  assert.match(result.said, /has turned .+ down or disabled it\. The reason is at https:\/\/amo\.example\/edit/);
  assert.equal(result.code, 1);

  known = undefined;
  twist = (asked) => asked.startsWith('PUT') ? { status: 400, json: { version: ['The developer agreement has changed.'] } } : undefined;
  for (let i = 1; i < 3; i++) {
    result = await sign();
    assert.match(result.said, /The developer agreement has changed[\s\S]+Mozilla hasn't taken .+\. The reason is above/);
    assert.equal(result.code, 1);
    assert.equal(uploads.size, i, 'each try uploads anew');
  }

  known = { status: 'public', content: signed(built) };
  twist = () => {};
  damage = true;
  result = await sign();
  assert.match(result.said, /arrived damaged/);
  assert.equal(result.code, 1);
  assert.deepEqual(result.files, []);
});

test('missing and wrong keys are called that, also at the top of a run on GitHub', async () => {
  let result = await sign({ env: { WEB_EXT_API_SECRET: '' } });
  assert.match(result.said, /secrets AMO_JWT_ISSUER and AMO_JWT_SECRET/);
  assert.equal(result.code, 1);

  result = await sign({ env: { WEB_EXT_API_SECRET: 'wrong', GITHUB_ACTIONS: 'true' } });
  assert.match(result.said, /^::error::Mozilla doesn't accept the keys \(401, .*Unknown JWT iss/m);
  assert.equal(result.code, 1);
  assert.equal(uploads.size, 0);
  assert.ok(!result.said.includes('wrong'), 'the secret stays out of the log');
});

test('a web-ext that cannot start or is killed is not mistaken for Mozilla', async () => {
  const modules = join(project, 'node_modules');
  const restore = () => {
    rmSync(modules, { recursive: true, force: true });
    symlinkSync(join(ROOT, 'node_modules'), modules);
  };
  rmSync(modules, { recursive: true, force: true });
  try {
    let result = await sign();
    assert.match(result.said, /web-ext doesn't start/);
    assert.doesNotMatch(result.said, /Mozilla hasn't taken/);
    assert.equal(result.code, 1);

    mkdirSync(join(modules, '.bin'), { recursive: true });
    writeFileSync(join(modules, '.bin', 'web-ext'), '#!/bin/sh\nkill -TERM $$\n', { mode: 0o755 });
    result = await sign();
    assert.match(result.said, /web-ext was stopped by SIGTERM/);
    assert.doesNotMatch(result.said, /Mozilla hasn't taken/);
    assert.equal(result.code, 1);
  } finally {
    restore();
  }
});
