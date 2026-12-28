// Everything that's asked of the server besides taking pages: is it there, what are its rules, labels.

import { candidates, isOnServer } from '../lib/address.js';
import { pageRule, siteRule } from '../lib/rules.js';
import { parcel, probe, send } from './nogon.js';
import { saveServer, saveSettings, state } from './state.js';

/** @typedef {Awaited<ReturnType<typeof probe>> & Pick<Address, 'host'> & { elsewhere?: string }} Found `elsewhere` is where something else answers on the same computer */

const RULES_AGE = 30 * 60_000;
/** Once Nogon has answered at one address, how long those that are preferred to it may still take. */
const MOMENT = 300;

/**
 * Whether it's still the same server that's used. An answer to an earlier question may be about another one.
 * @param {Settings} settings the ones it was asked with
 */
const same = ({ addresses, token }) => addresses === state.settings.addresses && token === state.settings.token;

/** @param {number} ms @returns {Promise<undefined>} */
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms, undefined));

/** @param {string} base what a server says about itself may be anything */
const hostIn = (base) => URL.canParse(base) ? new URL(base).host : '';

/** @param {string} base @param {Settings} [settings] @returns {Access} */
const accessTo = (base, { token, headers, addresses } = state.settings) => ({ token, headers, host: addresses.find((address) => address.base === base)?.host });

/** The hosts that Nogon may go by. The one it named itself is the best guess. @param {string[]} bases its addresses */
const hostsOf = (bases) => [...new Set([state.server?.baseUrl ?? '', ...bases].map(hostIn))].filter(Boolean);

/**
 * Asks who's at an address, without giving anything secret away but the extra headers. Since version 0.23, Nogon only
 * accepts requests for the host in its configuration (`server.base_url`). Where it turns us away, it's asked for by that
 * host, the way a proxy in front of it would do.
 * @param {string} base
 * @param {Access} access with the host that worked there last, if it takes one
 * @param {string[]} hosts what else may work
 * @returns {Promise<Found>}
 */
async function meet(base, access, hosts) {
  /** @type {Found | undefined} */
  let refusal;
  for (const host of new Set([access.host, undefined, ...hosts.filter((other) => other !== hostIn(base))])) {
    const answer = { ...await probe(base, { ...access, host, token: '' }), host };
    if (answer.info || !answer.status) return answer;
    // Only what's said to the address itself counts. Others may not know that host at all.
    if (!host) refusal = answer;
    if (!host && answer.code !== 'wrong-host') break;
  }
  return /** @type {Found} */ (refusal);
}

/** Asks Nogon whether it accepts the token. @param {Found} nogon @param {Access} access @returns {Promise<Found>} */
const introduce = async (nogon, access) =>
  access.token ? { ...await probe(nogon.base, { ...access, host: nogon.host }), host: nogon.host } : nogon;

/** Asks one of its addresses whether the server is there. @param {string} base @returns {Promise<Found>} */
export async function ask(base, access = accessTo(base), hosts = hostsOf(state.settings.addresses.map((address) => address.base))) {
  const answer = await meet(base, access, hosts);
  return answer.info ? introduce(answer, access) : answer;
}

/**
 * Asks the server whether it's there, at all of its addresses at once. The first in the list that answers counts. One
 * where it was never found is looked for in every likely place again.
 * @returns {Promise<Found>}
 */
export async function reach() {
  const { settings } = state;
  const { addresses } = settings;
  if (!addresses.length) return { ok: false, code: 'no-server', status: 0, base: '' };
  const hosts = hostsOf(addresses.map(({ base }) => base));
  /** @type {Found[]} */
  const answers = [];
  const asking = addresses.map(async ({ base, typed }, i) => {
    const answer = await (typed ? find(typed, settings, hosts) : ask(base, accessTo(base, settings), hosts));
    answers[i] = answer;
    if (answer.info && same(settings)) void noteDown(i, answer);
    if (!answer.ok) throw answer.code;
  });
  const best = () => answers.findIndex((answer) => answer?.ok);
  await Promise.any(asking).then(() => Promise.race([Promise.allSettled(asking.slice(0, best())), pause(MOMENT)]), () => {});
  const answer = answers[best()] ?? mostTelling(answers);
  if (answer.info && same(settings)) {
    const { version, limit, history, authMode, baseUrl } = answer.info;
    const known = state.server;
    if (!known || known.version !== version || known.limit !== limit || known.history !== history || known.authMode !== authMode || known.baseUrl !== baseUrl) await saveServer(answer.info);
    // By now there may be a new token, which is none of this address's business.
    if (answer.ok && same(settings)) void refreshRules(answer.base);
  }
  return answer;
}

/**
 * Keeps what was found out about the way to an address. It's still the same server, so `same` mustn't notice.
 * @param {number} i its place in the list
 * @param {Found} answer
 */
async function noteDown(i, { base, host }) {
  const { addresses } = state.settings;
  const known = addresses[i];
  if (!known.typed && known.host === host) return;
  addresses[i] = { base: known.typed ? base : known.base, ...(host && { host }) };
  await saveSettings({});
}

/** The rules being fetched, and from where. @type {{ base: string, settings: Settings, done: Promise<void> } | undefined} */
let refreshing;
/**
 * Fetches the rules when the copy here is getting old.
 * @param {string} base
 * @param {number} [age] ms the copy may be old
 */
export function refreshRules(base, age = RULES_AGE) {
  if (refreshing?.base === base && same(refreshing.settings)) return refreshing.done;
  if (state.server && Date.now() - state.server.rulesAt < age) return Promise.resolve();
  const mine = { base, settings: state.settings, done: Promise.resolve() };
  refreshing = mine;
  mine.done = send({ base, path: 'api/rules', access: accessTo(base, mine.settings) }).then(async (answer) => {
    if (same(mine.settings) && answer.ok && answer.json) await saveServer({ rules: rulesIn(answer.json), rulesAt: Date.now() });
  }).finally(() => { if (refreshing === mine) refreshing = undefined; });
  return mine.done;
}

/** @param {any} json */
const rulesIn = (json) => ({ allow: strings(json.allow), skip: strings(json.skip) });
/** @param {unknown} list @returns {string[]} */
const strings = (list) => Array.isArray(list) ? list.filter((entry) => typeof entry === 'string') : [];

/**
 * Changes the rules on the server that keep pages out.
 * @param {string} base
 * @param {(skip: string[]) => string[]} change
 * @returns {Promise<Answer>}
 */
async function changeRules(base, change) {
  // New settings may arrive meanwhile. A new token has no business at the old address.
  const { settings } = state;
  const access = accessTo(base);
  const current = await send({ base, path: 'api/rules', access });
  if (!current.ok || !current.json) return current.ok ? { ok: false, code: 'not-nogon', status: current.status } : current;
  const rules = rulesIn(current.json);
  const skip = change(rules.skip);
  // Only this group is sent. Nogon leaves the others as they are.
  const answer = await send({
    base, path: 'api/rules', method: 'POST', access, limit: 15_000,
    body: new URLSearchParams({ skip: skip.join(' ') }).toString(), type: 'application/x-www-form-urlencoded',
  });
  if (answer.ok && same(settings)) await saveServer({ rules: { ...rules, skip }, rulesAt: Date.now() });
  return answer;
}

/** @param {string} base @param {string} url @param {'page' | 'site'} scope */
export async function addRule(base, url, scope) {
  const rule = scope === 'site' ? siteRule(url) : pageRule(url);
  return { ...await changeRules(base, (skip) => skip.includes(rule) ? skip : [...skip, rule]), rule };
}

/** @param {string} base @param {string} rule */
export const removeRule = (base, rule) => changeRules(base, (skip) => skip.filter((r) => r !== rule));

/**
 * @param {string} base
 * @param {string} url
 * @param {string} label
 * @param {{ access: Access, signal?: AbortSignal }} [how]
 */
export const setLabel = (base, url, label, how = { access: accessTo(base) }) =>
  send({ ...how, base, path: 'api/label', method: 'POST', limit: 15_000, body: JSON.stringify({ url, label }) });

/**
 * Sends a page and sees to its label.
 * @param {Item} item
 * @param {Uint8Array<ArrayBuffer>} content
 * @param {{ base: string, signal: AbortSignal, onProgress: (sent: number, total: number, stage: 'upload' | 'answer') => void }} how
 * @returns {Promise<Answer>}
 */
export async function deliver(item, content, how) {
  const { base, signal } = how;
  const access = accessTo(base);
  const { label: usual } = state.settings;
  // Sent along, a label replaces the one that Nogon has. So the one from the settings is only for pages that are new there.
  if (item.label === undefined && usual && item.kind !== 'search') {
    const there = await send({ base, path: `api/document?url=${encodeURIComponent(item.url)}`, method: 'HEAD', access, signal });
    if (there.status === 404) item.label ??= usual;
    else if (!there.ok) return there;
  }
  // Sent along, an empty one would be ignored. It follows afterwards, too.
  let label = item.label || undefined;
  let answer = await send({ ...how, ...parcel(item, content), method: 'POST', access });
  // One that was set while the page was on its way follows. If that fails, the page goes again.
  while (answer.ok && item.label !== label) {
    label = item.label;
    answer = await setLabel(base, item.url, label ?? '', { access, signal });
    // Whatever Nogon has against the label, it has taken the page. So this isn't the last word about it.
    if (!answer.ok && answer.status) answer = { ...answer, code: 'server-error' };
  }
  return answer;
}

/** Failures from most to least telling. @type {Code[]} */
const TELLING = ['scheme', 'wrong-host', 'permission', 'proxy', 'invalid', 'gateway', 'busy', 'server-error', 'not-nogon', 'auth', 'https-only', 'certificate', 'broken', 'refused', 'timeout', 'unknown-host', 'offline', 'network'];
/**
 * The answer that says most about where Nogon is or what keeps it away. Of equals it's the first.
 * @template {Answer & { info?: object }} T
 * @param {T[]} answers
 */
export const mostTelling = (answers) => {
  const rank = (/** @type {T} */ { ok, info, code = 'network' }) => ok ? -2 : info ? -1 : TELLING.indexOf(code);
  return answers.toSorted((a, b) => rank(a) - rank(b))[0];
};
/** What it may look like when https meets http, or a proxy that has nothing else. @type {Set<Code | undefined>} */
const MIXED_UP = new Set(['certificate', 'broken', 'invalid', 'not-nogon', 'refused']);
/** What answers at the usual ports of a computer at home when Nogon isn't behind them. @type {Set<Code | undefined>} */
const ELSE = new Set(['not-nogon', 'broken', 'invalid']);

/** @param {string} base */
const portOf = (base) => new URL(base).port;

/**
 * Finds Nogon at what was typed. Nothing secret is given to a guess: the token goes only where Nogon answered,
 * and the extra headers, which may be needed to get that far, only where the connection is as safe as can be.
 * Where a secure connection is the first guess, one without encryption is only pointed out, not used.
 * @param {string} typed a web address, however incomplete
 * @param {Access} access
 * @param {string[]} hosts what Nogon may go by
 * @returns {Promise<Found>}
 */
async function find(typed, access, hosts) {
  const guesses = candidates(typed);
  /** @type {Found[]} */
  const answers = [];
  const secure = guesses[0].startsWith('https:');
  const asking = guesses.map((base, i) => meet(base, { token: '', headers: secure && base.startsWith('http:') ? [] : access.headers }, hosts).then((answer) => {
    answers[i] = answer;
    return answer.info ? answer : Promise.reject(answer);
  }));
  // The first that answers isn't necessarily the best guess. The others get a moment.
  const all = Promise.allSettled(asking);
  await Promise.any(asking).then(() => Promise.race([all, pause(1000)]), () => {});
  let nogon = answers.find((answer) => answer?.info);
  const pointOut = (/** @type {string} */ open) => ({ ok: false, code: /** @type {Code} */ ('scheme'), detail: open, status: 0, base: guesses[0] });
  if (secure && nogon?.base.startsWith('http:')) {
    const open = nogon.base;
    // A secure connection gets all the time it needs.
    await all;
    nogon = answers.find((answer) => answer.info && answer.base.startsWith('https:'));
    if (!nogon) return pointOut(open);
  }
  if (nogon) return introduce(nogon, access);
  // The right address with the wrong scheme is an easy mistake, and Firefox's reasons for the failure don't say so.
  if (/^\s*https:/i.test(typed)) {
    const open = await Promise.all(guesses.map((base, i) => MIXED_UP.has(answers[i].code) ? probe(base.replace('https:', 'http:'), { token: '', headers: [] }) : undefined));
    const there = open.find((answer) => answer?.info && answer.base.startsWith('http:'));
    if (there) return pointOut(there.base);
  }
  const news = answers.filter(({ code, detail }, i) => {
    // That HTTPS is wanted is no news where it was tried, too.
    if (code === 'scheme') return !guesses.includes(detail ?? '');
    // Where someone talks without encryption, HTTPS can't work. Firefox calls it much the same as a bad certificate.
    const open = portOf(guesses[i]) ? answers[guesses.indexOf(guesses[i].replace('https:', 'http:'))] : undefined;
    return !(code === 'certificate' && open && open.code !== 'scheme' && (open.heard || open.status));
  });
  // A NAS or a router has pages of its own. What's the matter with Nogon shows at its own port.
  const own = portOf(guesses[0]);
  const other = own && news.find(({ code, base }) => ELSE.has(code) && portOf(base) !== own);
  if (!other) return mostTelling(news.length ? news : answers);
  return { ...mostTelling(news.filter(({ code, base }) => portOf(base) === own || code === 'gateway' || code === 'proxy' || code === 'wrong-host')), elsewhere: other.base };
}

/**
 * Looks for Nogon at everything that was typed.
 * @param {string[]} addresses
 * @param {Access} access
 */
export const findAll = (addresses, access) => {
  const hosts = hostsOf(addresses.flatMap((typed) => candidates(typed).slice(0, 1)));
  return Promise.all(addresses.map((typed) => find(typed, access, hosts)));
};

/** Nogon's own pages aren't saved. @param {string} url */
export const isNogon = (url) => [state.server?.baseUrl, ...state.settings.addresses.map(({ base }) => base)].some((base) => base && isOnServer(url, base));
