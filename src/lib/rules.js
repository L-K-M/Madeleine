// Nogon's rules are Go regular expressions. Checking them here saves uploading pages the server would
// refuse. The server keeps the last word: a pattern JavaScript can't read the same way is left to it.

/** @typedef {{ allow: string[], skip: string[] }} Rules */

/** @type {Map<string, RegExp | null>} */
const compiled = new Map();

/**
 * @param {string} pattern
 * @returns {RegExp | null} null when only the server can judge it
 */
export function toRegExp(pattern) {
  const known = compiled.get(pattern);
  if (known !== undefined) return known;
  let result = null;
  const [, flag, body] = /^(\(\?i\))?([^]*)$/.exec(pattern) ?? [];
  // Syntax that Go has and JavaScript lacks or reads differently.
  if (!/\(\?(?!:)|\\[AzQECpPax]|\[\[:|\[\^?\]|[*+?}]\+/.test(body) && !mayExplode(body)) {
    try {
      result = new RegExp(body, flag ? 'i' : '');
    } catch {}
  }
  compiled.set(pattern, result);
  return result;
}

/**
 * Whether a pattern could keep JavaScript busy for minutes. Go reads a text once, JavaScript tries every
 * way through it, and there's no end of ways when something variable is repeated, as in `(.*\.)*`.
 * @param {string} pattern
 */
function mayExplode(pattern) {
  /** For every open group, whether it's variable. */
  const groups = [false];
  for (let i = 0; i < pattern.length; i++) {
    const rest = pattern.slice(i);
    const skip = /^\\[^]|^\[(\\[^]|[^\]\\])*\]/.exec(rest);
    if (skip) i += skip[0].length - 1;
    else if (pattern[i] === '(') groups.push(false);
    else if (pattern[i] === ')') {
      const variable = groups.pop();
      if (variable && /^\)([*+]|\{\d+,?\d*\})/.test(rest)) return true;
      groups[groups.length - 1] ||= !!variable;
    } else if (/^([*+?|]|\{\d+,)/.test(rest)) groups[groups.length - 1] = true;
  }
  return false;
}

/**
 * @param {string} url
 * @param {Rules | null | undefined} rules
 * @returns {boolean} true only when the server is sure to refuse the page
 */
export function isSkipped(url, rules) {
  if (!rules) return false;
  const allow = rules.allow.map(toRegExp);
  if (allow.length && allow.every((r) => r && !r.test(url))) return true;
  return rules.skip.some((pattern) => toRegExp(pattern)?.test(url));
}

/** @param {string} text */
const escape = (text) => text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&').replace(/\s/g, '%20');

/** A rule for exactly this page. @param {string} url */
export const pageRule = (url) => `^${escape(url)}$`;

/** A rule for every page on this host, with or without www. @param {string} url */
export function siteRule(url) {
  const { hostname } = new URL(url);
  return `^https?://(www\\.)?${escape(hostname.replace(/^www\./, ''))}(:[0-9]+)?/`;
}

/** The site's name as shown to people. @param {string} url */
export function siteName(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}
