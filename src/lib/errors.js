// What went wrong, in words: what happened, what it means for the pages, and what helps.

import { isLocalNetwork, isLoopback, shortAddress } from './address.js';
import { size } from './format.js';

/**
 * @typedef {object} Explanation
 * @property {string} title
 * @property {string} help
 * @property {Remedy} [action] what the user can do about it, besides trying again
 *
 * @typedef {'setup' | 'address' | 'token' | 'headers' | 'open' | 'allow'} Remedy the first four are fields of the settings page
 */

/**
 * @typedef {object} Context
 * @property {string} [address] the server's address
 * @property {string} [detail] more from Firefox or Nogon
 * @property {boolean} [token] whether a token is set
 * @property {number} [limit] the most Nogon takes, in bytes
 * @property {boolean} [mac]
 * @property {boolean} [here] said on the settings page, next to the fields
 * @property {boolean} [reached] whether Nogon has answered there before
 * @property {string} [elsewhere] where something else answers on the same computer
 * @property {boolean} [several] whether Nogon has more addresses than this one
 * @property {string} [works] another address where Nogon answers
 */

/** @param {string} address */
const hostOf = (address) => {
  try { return new URL(address).hostname; } catch { return address; }
};

/** @param {string} detail */
const said = (detail) => `It said “${detail.replace(/[.\s]+$/, '')}”.`;

/**
 * Trouble with reaching or using the server. It holds up every page.
 * @param {Code | undefined} code
 * @param {Context} [context]
 * @returns {Explanation}
 */
export function explainServer(code, { address = '', detail = '', token = false, mac = false, here = false, reached = false, elsewhere = '', several = false, works = '' } = {}) {
  const at = shortAddress(address);
  const host = hostOf(address);
  const there = here ? 'above' : 'in the settings';
  const alive = elsewhere && `Something else answers at ${shortAddress(elsewhere)}, so the computer is there.`;
  // If one of its addresses said any more than that, this would be about that one.
  if (several && (code === 'timeout' || code === 'unknown-host' || code === 'network')) return { title: 'Nogon can’t be reached', help: 'None of its addresses answers. Its computer may be off or asleep, or your VPN may be off.' };
  switch (code) {
    case 'no-server': return { title: 'Nogon isn’t set up yet', help: 'Enter the address of your Nogon server to start saving pages.', action: 'setup' };
    case 'offline': return { title: 'Firefox is offline', help: 'Pages will be sent once you’re online again.' };
    case 'refused': return {
      title: `Nothing answers at ${at}`,
      help: [
        alive,
        isLoopback(host) ? `Check whether Nogon is running. This address stands for the computer you’re using. If Nogon runs on another one, enter that one’s address ${there}.`
          // Someone who is setting it up may not know that yet.
          : here && !reached ? works ? `Nogon may only listen at ${shortAddress(works)}. That’s server.address in its configuration.`
            : 'If Nogon is running there, it may only accept connections from its own computer, as it does by default. That’s server.address in its configuration.'
            : 'Check whether Nogon is running there.',
        // If something else on that computer answers, this isn't it.
        mac && !alive && isLocalNetwork(host) && 'macOS may also be keeping Firefox away from it. Look in System Settings under Privacy & Security, Local Network.',
      ].filter(Boolean).join(' '),
      action: isLoopback(host) ? 'address' : undefined,
    };
    case 'unknown-host': return { title: `${host} can’t be found`, help: `Check the address ${there}. A name from your home network or VPN only works while you’re connected to it.`, action: 'address' };
    case 'timeout': return { title: `${at} doesn’t answer`, help: alive ? `${alive} A firewall may keep this port closed.` : 'The computer Nogon runs on may be off or asleep, or you may be on another network.' };
    case 'broken': return { title: `The connection to ${at} was cut`, help: 'Nogon may be restarting, or the network may be unstable.' };
    case 'certificate': return { title: `Firefox doesn’t trust ${at}`, help: `${detail && `${detail} `}Open Nogon in a tab to look at its certificate.`, action: 'open' };
    case 'https-only': return { title: `Firefox insists on HTTPS for ${at}`, help: `That doesn’t work there. Enter the server’s IP address instead of its name ${there}, or turn off HTTPS-Only Mode in Firefox.`, action: 'address' };
    case 'scheme': return detail.startsWith('https:')
      ? { title: `Nogon only uses HTTPS at ${shortAddress(detail)}`, help: `Enter the address with https:// ${there}.`, action: 'address' }
      : { title: `Nogon doesn’t use HTTPS at ${shortAddress(detail)}`, help: `Enter the address with http:// ${there}. The connection isn’t encrypted then.`, action: 'address' };
    case 'wrong-host': return { title: `Nogon doesn’t accept the address ${host}`, help: `Since version 0.23 it only accepts the one in its configuration, server.base_url. Enter that one ${there}, too.`, action: 'address' };
    case 'gateway': return { title: 'Nogon is down', help: `The proxy at ${at} answers, but Nogon behind it doesn’t. Check whether it’s running.` };
    case 'busy': return { title: 'Nogon is busy', help: 'It asked to try again in a moment.' };
    case 'auth': return token
      ? { title: 'Nogon doesn’t accept the token', help: `Check the access token ${there}.`, action: 'token' }
      : { title: 'Nogon asks who you are', help: `Enter an access token ${there}, or sign in to Nogon in a tab.`, action: 'token' };
    case 'proxy': return { title: 'Something in front of Nogon asks who you are', help: `Sign in to it in a tab, or enter the extra headers it expects ${there}.`, action: 'open' };
    case 'read-only': return { title: 'This token can’t save pages', help: 'Nogon lets it search only. Enter one that may also save.', action: 'token' };
    case 'not-nogon': return { title: `${at} isn’t Nogon`, help: 'Something else answers there, for example a sign-in page. Open it in a tab to see what it is.', action: 'open' };
    case 'permission': return { title: 'Firefox doesn’t let Madeleine see pages', help: 'Without access to websites nothing can be saved.', action: 'allow' };
    case 'server-error': return { title: 'Nogon fails on every page', help: 'Its log says why. Pages are tried one at a time until it recovers.' };
    case 'slow': return { title: 'Nogon is very slow', help: 'It took minutes over several pages. Pages are tried one at a time until it recovers.' };
    case 'stuck': return { title: 'Pages don’t get through to Nogon', help: 'It answers, but what’s sent to it gets lost on the way. A VPN, proxy or firewall in between may be the reason. Pages are tried one at a time until they arrive.' };
    case 'invalid': return detail === 'header'
      ? { title: 'The request can’t be sent', help: `One of the extra headers ${there} isn’t valid.`, action: 'headers' }
      : { title: `${at} refuses the request`, help: detail ? said(detail) : 'Something other than Nogon may be answering there. Open it in a tab to see what it is.', action: 'open' };
    default: return { title: `Firefox can’t connect to ${at}`, help: detail && !detail.startsWith('NS_') ? detail : `Check the address ${there}.`, action: 'address' };
  }
}

/**
 * Why one page didn't make it, while others may.
 * @param {Code | undefined} code
 * @param {Context} [context]
 * @returns {Explanation}
 */
export function explainPage(code, { detail = '', limit = 0 } = {}) {
  switch (code) {
    case 'rule': return { title: 'A rule keeps this page out', help: 'Nogon’s rules exclude this address.' };
    case 'sensitive': return { title: 'Nogon found a secret on this page', help: 'Its filter for keys and tokens matched, so it didn’t store the page.' };
    case 'too-large': return {
      title: 'This page is too large',
      help: detail === 'proxy' ? 'The proxy in front of Nogon doesn’t let uploads of this size through.' : `Nogon takes up to ${size(limit || 0)}. That’s server.max_batch_body_size in its configuration.`,
    };
    case 'server-error': return { title: 'Nogon failed on this page', help: detail && !/^internal server error$/i.test(detail) ? said(detail) : 'Its log says why.' };
    case 'slow': return { title: 'Nogon took too long', help: 'There was no answer within five minutes.' };
    case 'invalid': return { title: 'Nogon refused this page', help: detail && said(detail) };
    case 'gateway': return { title: 'The proxy in front of Nogon gave up on this page', help: 'Nogon may take longer for it than the proxy waits.' };
    case 'busy': return { title: 'Nogon was busy', help: 'It asked to try again in a moment.' };
    case 'internal': return { title: 'Madeleine couldn’t process this page', help: 'That’s a fault in the extension, not in the page or in Nogon.' };
    case 'pdf-gone': return { title: 'The PDF couldn’t be read', help: detail || 'Firefox couldn’t get it a second time.' };
    case 'lost': return { title: 'The stored page is gone', help: 'Open it again to save it.' };
    case 'storage': return { title: 'The stored page couldn’t be read', help: 'Firefox had trouble with its own storage.' };
    case 'not-nogon': return { title: 'Something else took this page', help: 'The answer didn’t come from Nogon. A proxy may treat this page differently.' };
    case 'auth': return { title: 'This page was turned away', help: 'Nogon accepts your token, so a proxy or firewall in front of it may have refused the page.' };
    default: return { title: 'The upload was cut off', help: 'Nogon is there, but this page didn’t get through.' };
  }
}
