// The popup: how the page in front is doing, what's waiting, and why.

import { isOnServer, pageUrl, shortAddress } from '../lib/address.js';
import { explainServer } from '../lib/errors.js';
import { ago, count, duration } from '../lib/format.js';
import { NEEDS_USER } from '../lib/needs-user.js';
import { describePage } from '../lib/page-state.js';
import { siteName } from '../lib/rules.js';
import { isUpdate } from '../lib/versions.js';
import { $, busy, follow, mac, make, send, write } from '../ui/dom.js';

/** Rows per list. The settings page shows all. */
const ROWS = 4;
/** Other pages come and go within a second. Only what takes longer is worth a line. */
const NOTICEABLE = 1500;
const WEB = { origins: ['http://*/*', 'https://*/*'] };
/** @type {Record<import('../lib/errors.js').Remedy, string>} */
const REMEDIES = { setup: 'Set up Nogon', address: 'Change address', token: 'Change token', headers: 'Change headers', open: 'Open it in a tab', allow: 'Allow access' };

const asked = Number(new URLSearchParams(location.search).get('tab'));
const tab = asked ? await browser.tabs.get(asked) : (await browser.tabs.query({ active: true, currentWindow: true }))[0];
const tabId = /** @type {number} */ (tab?.id);
let url = pageUrl(tab?.url ?? '');
let title = tab?.title ?? '';
let loading = tab?.status === 'loading';
/** The page that has been asked for, until it's there. It may have to load first. */
let wanted = '';
/** The page's place in the queue, if it's too far back to be in the list. @type {Item | undefined} */
let far;
let drawn = '';
/** The keyboard shortcut for saving a page, as shown to people. Empty if none is set. */
let shortcut = '';
/** What the shortcut hints currently show, to avoid touching the DOM when nothing changed. @type {string | null} */
let hinted = null;
void browser.commands?.getAll().then((commands) => {
  const raw = commands.find(({ name }) => name === 'save-page')?.shortcut;
  if (raw) shortcut = mac ? raw.replace('MacCtrl', 'Control').replace('Alt', 'Option').replaceAll('+', '-') : raw;
  updateShortcutHints();
});

/**
 * Adds or removes the shortcut hints beside the save buttons. Done separately from
 * rebuilding the buttons, so that the buttons keep their focus and their exact text
 * when the shortcut arrives late. The hint is a sibling of the button, not a child,
 * so the button's accessible name stays the action's label alone.
 */
function updateShortcutHints() {
  if (hinted === shortcut) return;
  hinted = shortcut;
  for (const el of $('#actions').querySelectorAll('.shortcut-hint')) el.remove();
  for (const btn of $('#actions').querySelectorAll('button')) {
    btn.removeAttribute('aria-keyshortcuts');
    btn.removeAttribute('title');
  }
  if (!shortcut) return;
  for (const btn of /** @type {NodeListOf<HTMLButtonElement>} */ ($('#actions').querySelectorAll('button[data-action="save"]'))) {
    btn.setAttribute('aria-keyshortcuts', shortcut);
    btn.title = `${btn.textContent} (${shortcut})`;
    btn.after(make('kbd', { className: 'shortcut-hint', textContent: shortcut }));
  }
}
/** The page whose label is in the field, or being typed there. */
let labelFor = '';

const data = await follow(render);
const settings = () => /** @type {Settings} */ ({ addresses: [], auto: true, label: '', ...data.settings });

function view() {
  return describePage({ url, known: data.tabs[tabId], status: data.status, saved: data.saved, recent: data.recent, settings: settings(), server: data.server, item: far, loading, asked: wanted === url });
}

function render() {
  const now = Date.now();
  const { link, sending, waiting, failed, dropped, unsaved, allowed } = data.status;
  const page = view();
  write($('#heading'), page.heading);
  write($('#when'), page.when ?? '');
  write($('#title'), page.key ? title || url : '');
  write($('#text'), page.text ?? '');
  $('#progress').hidden = !page.progress;
  if (page.progress) {
    const bar = /** @type {HTMLProgressElement} */ ($('#progress progress'));
    if (page.progress.value === null) bar.removeAttribute('value');
    else bar.value = page.progress.value;
    write($('#amount'), page.progress.label);
  }
  const buttons = JSON.stringify([page.actions, page.item?.id]);
  if (buttons !== drawn) {
    drawn = buttons;
    $('#actions').replaceChildren(...page.actions.map(({ label, action }, i) => {
      // Something that's saved needs no emphasis on doing it again.
      const button = make('button', { textContent: label, className: i || page.heading === 'Saved' ? '' : 'main' });
      button.dataset.action = action;
      button.onclick = () => busy(button, () => act(action));
      return button;
    }));
    hinted = null;
  }
  updateShortcutHints();

  // Label and rules
  const saved = data.saved[page.key ?? ''];
  const mine = page.item ?? saved ?? sending.find((s) => s.url === page.key);
  $('#more').hidden = !page.key;
  $('#label').hidden = !mine;
  const ruled = data.tabs[tabId]?.skip === 'rule';
  $('#never-page').hidden = $('#never-site').hidden = ruled;
  write($('#never-site'), `Never save ${siteName(url)}`);
  if ((page.item || saved) && labelFor !== page.key) {
    labelFor = page.key ?? '';
    // A later version that's still waiting may have none of its own. Then it keeps the one that Nogon has.
    $('#label-text', HTMLInputElement).value = page.item?.label ?? saved?.label ?? '';
  }
  // Until it's saved, the one from the settings may still be used.
  $('#label-text', HTMLInputElement).placeholder = saved || page.item?.label !== undefined ? '' : settings().label;
  if (ruled && !mine) $('#more').hidden = true;

  // Trouble with the server
  const code = !settings().addresses.length ? undefined : !allowed ? 'permission' : link.state === 'ok' ? undefined : link.code;
  $('#trouble').hidden = !code;
  if (code) {
    const { title: what, help, action } = explainServer(code, { ...circumstances(), detail: link.detail });
    write($('#trouble h2 span'), what);
    // Red only where nothing goes on without the user. The rest passes by itself.
    $('#trouble').className = NEEDS_USER.has(code) ? 'act' : '';
    write($('#trouble p'), help);
    $('#try').hidden = code === 'permission';
    $('#fix').hidden = !action;
    write($('#fix'), action ? REMEDIES[action] : '');
    $('#fix').dataset.action = action;
    // From the moment it's due, it takes a little until it starts.
    const trying = link.state === 'checking' || (waiting.count && link.next <= now);
    write($('#next'), code === 'permission' ? '' : trying ? 'Trying…' : waiting.count ? `Next try in ${duration(link.next - now)}` : '');
  }

  // Other pages. Later versions of what Nogon has are no news.
  const held = waiting.items.filter((i) => !isUpdate(i, now));
  const late = (/** @type {number} */ since) => !!code || now - since > NOTICEABLE;
  const others = [
    ...sending.filter((s) => s.url !== page.key && late(s.since)).map((s) => row(s, s.stage === 'answer' ? 'Nogon is adding it' : `${Math.floor((100 * s.sent) / (s.total || 1))}%`)),
    ...held.filter((i) => i.url !== page.key && late(i.at)).map((i) => row(i, i.next > now ? `again in ${duration(i.next - now)}` : ago(i.at, now))),
  ];
  const here = Number(held.some((i) => i.url === page.key));
  const total = others.length && waiting.count - waiting.updates - here + sending.filter((s) => s.url !== page.key).length;
  const lost = failed.count - Number(failed.items.some((i) => i.url === page.key));
  $('#queue').hidden = !total && !lost && !dropped && !unsaved;
  write($('#queue h2'), [total && `${count(total, code || here ? 'other page' : 'page')} waiting`, lost && `${count(lost, 'page')} couldn’t be saved`].filter(Boolean).join(', ') || 'Waiting pages');
  $('#show-all').hidden = !total && !lost;
  list($('#queue ul'), others.slice(0, ROWS));
  $('#dropped').hidden = !dropped;
  write($('#dropped span'), `${count(dropped, 'older page')} had to make room for newer ones.`);
  $('#unsaved').hidden = !unsaved;

  // While something needs attention, what went well can wait.
  const before = !code && $('#queue').hidden ? data.recent.filter((o) => o.url !== page.key).slice(0, ROWS) : [];
  $('#recent').hidden = !before.length;
  list($('#recent ul'), before.map((o) => row(o, o.code ? 'not saved' : ago(o.at, now))));

  $('#auto', HTMLInputElement).checked = settings().auto;
  $('footer').hidden = !settings().addresses.length;
}

/** @param {{ title: string, url: string }} page @param {string} state */
const row = (page, state) => [page.title || page.url, state, page.url];

/** @param {Element} parent @param {string[][]} rows */
function list(parent, rows) {
  const text = JSON.stringify(rows);
  if (parent.getAttribute('data-rows') === text) return;
  parent.setAttribute('data-rows', text);
  parent.replaceChildren(...rows.map(([name, state, address]) => make('li', { title: address }, make('span', { textContent: name }), make('span', { textContent: state }))));
}

/**
 * Says something below the page's status, such as why a button had no effect.
 * @param {string} text
 * @param {{ bad?: boolean, undo?: () => Promise<unknown> }} [how]
 */
function note(text, { bad = false, undo } = {}) {
  const [span, button] = $('#note').children;
  $('#note').hidden = !text;
  span.textContent = text;
  span.className = bad ? 'bad' : '';
  const undoing = /** @type {HTMLButtonElement} */ (button);
  undoing.hidden = !undo;
  undoing.textContent = 'Undo';
  undoing.onclick = () => busy(undoing, async () => undo?.());
}
/** @param {Answer} answer */
const complain = (answer) => {
  const { title: what, help } = explainServer(answer.code, { ...circumstances(), detail: answer.detail });
  note(`${what}. ${help}`, { bad: true });
};

const base = () => data.status.link.base || settings().addresses[0]?.base;
/** While Nogon answers at one of its addresses, trouble is about that one, not about all of them. */
const circumstances = () => ({ address: base(), token: !!settings().token, several: data.status.link.state !== 'ok' && settings().addresses.length > 1, mac });
/** @param {string} address */
async function leave(address) {
  await browser.tabs.create({ url: address });
  close();
}
/** Opens a page of Nogon's own. If it only accepts the host in its configuration, they're nowhere but there. @param {string} [path] */
async function openNogon(path = '') {
  const { baseUrl } = data.server ?? {};
  const { addresses } = settings();
  const used = addresses.findIndex((address) => address.base === base());
  if (!baseUrl || !addresses[used]?.host) return leave(base() + path);
  // If one that's preferred to the address in use worked, it would be the one in use.
  if (addresses.slice(0, used).some((address) => isOnServer(address.base, baseUrl))) {
    return note(`Nogon’s own pages only open at ${shortAddress(baseUrl)}, which doesn’t answer from here. If ${shortAddress(base())} works everywhere, set it as server.base_url in Nogon’s configuration.`, { bad: true });
  }
  return leave(baseUrl.replace(/\/?$/, '/') + path);
}
/** @param {string} [part] */
async function openSettings(part = '') {
  await browser.tabs.create({ url: browser.runtime.getURL(`src/options/options.html${part}`) });
  close();
}

/** @param {import('../lib/page-state.js').Action} action */
async function act(action) {
  note('');
  const id = view().item?.id;
  if (action === 'settings') return openSettings();
  if (action === 'rules') return openNogon('rules');
  if (action === 'retry' || action === 'discard') {
    await send(action, { ids: [id] });
    return look();
  }
  wanted = url;
  render();
  const { ok, code } = await send('save', { tabId }).finally(() => { wanted = ''; });
  if (!ok && code === 'left') note('This tab has moved on to another page. Try again if you want to save that one.', { bad: true });
  if (!ok && code === 'loading') note('This page takes very long to load. Try again once it’s there.', { bad: true });
  if (!ok && code === 'unreadable') note('Firefox doesn’t let extensions read this page. If it was open before Madeleine was installed, reload it.', { bad: true });
}

$('#try').onclick = () => busy($('#try', HTMLButtonElement), () => send('retry'));
$('#fix').onclick = async () => {
  const { action } = $('#fix').dataset;
  if (action === 'open') await leave(base());
  else if (action !== 'allow') await openSettings(`#${action}`);
  else await browser.permissions.request(WEB);
};
$('#show-all').onclick = () => openSettings('#waiting');
$('#dropped button').onclick = () => send('noted');
$('#settings').onclick = () => openSettings();
$('#open').onclick = () => openNogon();
$('#auto').onchange = () => send('settings', { changes: { auto: $('#auto', HTMLInputElement).checked } });
$('#label-text').oninput = () => { labelFor = view().key ?? ''; };
$('#label').onsubmit = (event) => {
  event.preventDefault();
  const label = $('#label-text', HTMLInputElement).value.trim();
  void busy($('#label button', HTMLButtonElement), async () => {
    const answer = await send('label', { url: view().key, label });
    if (answer.ok) note(label ? `Label set to “${label}”.` : 'Label removed.');
    else if (answer.status === 404) note('Nogon doesn’t have this page any more. Save it again to give it a label.', { bad: true });
    else complain(answer);
  });
};
for (const scope of ['page', 'site']) {
  const button = $(`#never-${scope}`, HTMLButtonElement);
  button.onclick = () => busy(button, async () => {
    const { key = '' } = view();
    const answer = await send('never', { url: key, scope });
    if (!answer.ok) return complain(answer);
    const what = scope === 'site' ? `Pages from ${siteName(key)} won’t` : 'This page won’t';
    note(`${what} be saved by itself any more. What Nogon already has stays there.`, {
      undo: async () => {
        const undone = await send('allow', { rule: answer.rule });
        if (undone.ok) note('');
        else complain(undone);
        await look();
      },
    });
    await look();
  });
}

browser.tabs.onUpdated.addListener((id, changes) => {
  if (id !== tabId) return;
  if (changes.url) url = pageUrl(changes.url);
  title = changes.title ?? title;
  if (changes.status) loading = changes.status === 'loading';
  render();
});
/** Asks how it is with the page, and by the way whether Nogon is there. */
async function look() {
  far = (await send('look', { tabId }))?.item;
  render();
}
setInterval(render, 1000);
render();
// Nothing above waits for this.
void look();
