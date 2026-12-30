// How the page in front is doing, in words. Everything the popup says about it is decided here.

import { namesPdf, pageUrl, storedUrl } from './address.js';
import { explainPage } from './errors.js';
import { ago, duration, sizeOf } from './format.js';
import { isUpdate } from './versions.js';

/**
 * @typedef {'save' | 'retry' | 'discard' | 'settings' | 'rules' | 'normal'} Action
 * @typedef {object} View
 * @property {string} heading
 * @property {string} [when] how long ago, to go with the heading
 * @property {string} [text]
 * @property {{ value: number | null, label: string }} [progress] a share from 0 to 1, or null while there's no telling
 * @property {{ label: string, action: Action }[]} actions the first is the obvious one
 * @property {Item} [item] the page in the queue
 * @property {string} [key] the address it's stored under, if there's a page at all
 */

/** After this time without an answer it's worth saying how long it takes. */
const LONG = 3000;

/**
 * @param {object} given
 * @param {string} given.url the address in the tab
 * @param {TabState} [given.known] what the background knows about the tab
 * @param {Status} given.status
 * @param {Record<string, SavedPage>} given.saved
 * @param {Outcome[]} given.recent
 * @param {Settings} given.settings
 * @param {ServerInfo | null} [given.server]
 * @param {Item} [given.item] the page as it was queued when the popup opened, in case it's too far back to be listed
 * @param {boolean} [given.loading] whether the tab is still loading
 * @param {boolean} [given.asked] whether the user has asked for the page and it's not here yet
 * @param {boolean} [given.unheard] whether the page has finished loading, has had time to be heard from, and nothing came
 * @param {number} [given.now]
 * @returns {View}
 */
export function describePage(given) {
  const { url, known, status, saved, recent, settings, server, item, loading, asked, unheard = false, now = Date.now() } = given;
  if (!settings.addresses.length) return { heading: 'Nogon isn’t set up yet', text: 'Enter the address of your Nogon server to start saving pages.', actions: [{ label: 'Set up Nogon', action: 'settings' }] };
  // Until the website has answered, a new tab shows an empty page of Firefox's own.
  if (!/^https?:/.test(url) && loading) return { heading: 'Not saved yet', text: 'It’s still loading.', actions: [] };
  // Firefox's reader shows a page of the web under an address of its own.
  const article = readerOf(url);
  if (article) return inReader(describePage({ ...given, url: article, known: undefined, loading: false, asked: false, unheard: false }));
  if (!/^https?:/.test(url)) return {
    heading: 'This page can’t be saved',
    text: /^file:/i.test(url) ? 'Madeleine saves pages from the web, not files from this computer.' : 'Firefox keeps extensions out of its own pages.',
    actions: [],
  };

  const current = known?.url === pageUrl(url) ? known : undefined;
  const key = current?.key ?? pageUrl(url);
  const what = current?.kind === 'pdf' ? 'PDF' : 'page';
  const save = { label: `Save this ${what}`, action: /** @type {const} */ ('save') };
  const anyway = { label: 'Save it anyway', action: /** @type {const} */ ('save') };
  if (current?.skip === 'nogon') return { heading: 'This is Nogon', text: 'Its own pages aren’t saved.', actions: [] };

  const sending = status.sending.find((s) => s.url === key);
  if (sending) {
    const long = now - sending.since > LONG ? `, ${duration(now - sending.since)} so far` : '';
    return {
      heading: 'Saving…', key,
      progress: sending.stage === 'upload' ? { value: sending.sent / (sending.total || 1), label: `Uploading, ${sizeOf(sending.sent, sending.total)}` } : { value: null, label: `Nogon is adding it${long}` },
      actions: [],
    };
  }
  if (current?.reading) return { heading: 'Saving…', key, progress: { value: null, label: 'Reading the PDF' }, actions: [] };

  const outcome = recent.find((o) => o.url === key);
  const cut = status.waiting.count > status.waiting.items.length || status.failed.count > status.failed.items.length;
  const settled = Math.max(saved[key]?.at ?? 0, outcome?.at ?? 0);
  const queued = status.failed.items.find((i) => i.url === key) ?? status.waiting.items.find((i) => i.url === key) ?? (cut && item?.url === key && item.at > settled ? item : undefined);
  // Without a record of an earlier version nothing is called saved.
  if (queued && saved[key] && isUpdate(queued, now)) {
    const when = status.link.code && status.link.state !== 'ok' ? 'once Nogon is there again' : `in ${duration(queued.next - now)}`;
    return { heading: 'Saved', when: ago(saved[key].at, now), text: `What has changed since then follows ${when}.`, key, actions: [{ label: 'Save again', action: 'save' }] };
  }
  if (queued?.failed) {
    const { title, help } = explainPage(queued.code, { detail: queued.detail, limit: server?.limit });
    return { heading: 'Not saved', text: sentences(title, help), key, item: queued, actions: [{ label: 'Try again', action: 'retry' }, { label: 'Discard', action: 'discard' }] };
  }
  if (queued) {
    if (status.link.code && status.link.state !== 'ok') return { heading: 'Waiting for Nogon', text: `This ${what} is kept in Firefox and sent as soon as possible.`, key, item: queued, actions: [] };
    if (!queued.tries) return { heading: 'Saving…', text: status.link.state === 'checking' ? 'Looking for Nogon…' : 'Other pages go first.', key, item: queued, actions: [] };
    const { title, help } = explainPage(queued.code, { detail: queued.detail, limit: server?.limit });
    return { heading: 'Not saved yet', text: sentences(title, help, queued.next > now ? `Next try in ${duration(queued.next - now)}.` : ''), key, item: queued, actions: [{ label: 'Try now', action: 'retry' }, { label: 'Discard', action: 'discard' }] };
  }

  if (saved[key] && !(outcome?.code && outcome.at > saved[key].at)) {
    const { at, level } = saved[key];
    return { heading: 'Saved', when: ago(at, now), text: ['', 'Without pictures, because it was too large.', 'As plain text, because Nogon couldn’t take all of it.'][level], key, actions: [{ label: 'Save again', action: 'save' }] };
  }
  // Rules that were looked up after the page was refused know better.
  if (outcome?.code && !(outcome.code === 'rule' && current && current.skip !== 'rule' && (server?.rulesAt ?? 0) > outcome.at)) {
    const { title, help } = explainPage(outcome.code, { detail: outcome.detail, limit: server?.limit });
    return { heading: 'Not saved', text: sentences(title, help), key, actions: outcome.code === 'rule' ? [anyway, { label: 'Edit rules', action: 'rules' }] : [{ label: 'Try again', action: 'save' }] };
  }
  switch (current?.skip) {
    case 'rule': return { heading: 'Not saved', text: 'Nogon’s rules exclude this address.', key, actions: [anyway, { label: 'Edit rules', action: 'rules' }] };
    case 'error-page': return { heading: 'Not saved', text: `The website answered with an error (${current.status}).`, key, actions: [anyway] };
    case 'empty': return { heading: 'Not saved', text: 'There’s no text on this page.', key, actions: [anyway] };
    case 'pdf-off': return { heading: 'Not saved', text: 'PDFs are saved only when you ask.', key, actions: [save] };
    case 'off': return { heading: 'Not saved', text: 'Pages are saved only when you ask.', key, actions: [save] };
    case 'kind': return { heading: 'Not saved', text: `Madeleine doesn’t save ${aKindOf(current.type)}. It saves web pages, PDFs and plain text.`, key, actions: [] };
    case '': return { heading: 'Not saved yet', text: `This ${what} will be saved in a moment.`, key, actions: [{ label: 'Save it now', action: 'save' }] };
    default:
      // Nothing came from the page although it is all there. It has no script of ours, because it was open before Madeleine
      // was installed or updated, so nothing will happen by itself. A file whose address ends in .pdf needs none, for it is
      // read once more when somebody asks for it, so that can be tried all the same. While a page is being asked for, it is
      // not called unreadable: the answer to that is still out.
      if (!known && unheard && !loading && !asked) return namesPdf(url)
        ? { heading: 'Not saved', text: 'Madeleine can’t read this page by itself. If it was open before Madeleine was installed or updated, reload it, or save it now.', key, actions: [save] }
        : { heading: 'Not saved', text: 'Madeleine can’t read this page. If it was open before Madeleine was installed or updated, reload it.', key, actions: [] };
      return { heading: 'Not saved yet', text: !loading ? '' : asked ? 'It’s still loading and will be saved after that.' : 'It’s still loading.', key, actions: [save] };
  }
}

/** What a document of another kind is, in words. @param {string | undefined} type its content type */
const aKindOf = (type) => {
  const [sort, name] = (type ?? '').split('/');
  if (sort === 'image') return name === 'svg+xml' ? 'a drawing' : 'an image';
  if (sort === 'video') return 'a video';
  if (sort === 'audio') return 'a sound recording';
  if (name === 'json') return 'a JSON document';
  if (/xml$/.test(name)) return 'an XML document';
  return 'a file of another kind';
};

/**
 * The page that Firefox's reader shows, if this is one. The reader has an address of its own, with the page's in it.
 * @param {string} url
 * @returns {string} the page's address the way pages are stored, or an empty string
 */
export function readerOf(url) {
  if (!url.startsWith('about:reader?')) return '';
  try {
    const page = new URL(url).searchParams.get('url') ?? '';
    return /^https?:$/.test(new URL(page).protocol) ? storedUrl(pageUrl(page)) : '';
  } catch {
    return '';
  }
}

/**
 * A page in Reader Mode. Of the article under it all that is known holds, but nothing can be handed over from the reader,
 * so nothing can be saved there.
 * @param {View} view about the article
 * @returns {View}
 */
function inReader(view) {
  const actions = view.actions.filter(({ action }) => action !== 'save');
  // Nothing waits for the article and Nogon has none of it: the reader keeps Madeleine out, and that is all that is wrong.
  if (!actions.length && view.heading === 'Not saved yet') return { heading: 'Not saved', key: view.key, text: 'Madeleine can’t save pages in Reader Mode. Open the normal page to have it saved.', actions: [{ label: 'Open the normal page', action: 'normal' }] };
  return { ...view, actions };
}

/** @param {...string} parts */
const sentences = (...parts) => parts.filter(Boolean).map((part) => /[.!?…]$/.test(part) ? part : `${part}.`).join(' ');