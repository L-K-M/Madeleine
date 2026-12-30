// The settings page: where Nogon is, what gets saved, and every page that's still waiting.

import { shortAddress, shown } from '../lib/address.js';
import { explainPage, explainServer } from '../lib/errors.js';
import { ago, count, duration, size, sizeOf } from '../lib/format.js';
import { NEEDS_USER } from '../lib/needs-user.js';
import { siteName } from '../lib/rules.js';
import { isUpdate } from '../lib/versions.js';
import { $, busy, follow, mac, make, send, write } from '../ui/dom.js';

const input = (/** @type {string} */ selector) => $(selector, HTMLInputElement);
/** Whether the form is about something else than what's in use. */
let edited = false;
let connecting = false;
/** How many of the addresses work, which one was in use then, and whether Nogon was just connected to in this page. */
let summary = { base: '', text: '', connected: false };
/** Where something else answered on the computer that Nogon should be on. */
let neighbour = { base: '', elsewhere: '' };
let list = '';
/** What "Discard all" was about when it was pressed. Pages that came later aren't meant. @type {string[]} */
let asked = [];

const data = await follow(render);
/** @returns {Settings} */
const settings = () => ({ addresses: [], token: '', headers: [], auto: true, delay: 1, pdfs: true, searches: true, label: '', ...data.settings });
const initial = settings();

// ---- Server ----

fill(initial.addresses.map(shown));
input('#token').value = initial.token;
$('#advanced').toggleAttribute('open', !!initial.headers.length);
for (const header of initial.headers) addHeader(header);
if (!initial.addresses.length) input('#address').focus();

/** Every address has a field and a line for what there is to say about it. The first is always there. @returns {Element[]} */
function rows() { return [$('#main'), ...$('#others').children]; }
/** @param {Element} row */
function fieldIn(row) { return /** @type {HTMLInputElement} */ (row.querySelector('input')); }

/** @param {string[]} addresses */
function fill([first = '', ...rest]) {
  const focused = document.activeElement;
  input('#address').value = first;
  const others = [...$('#others').children];
  others.forEach((row, i) => {
    if (i >= rest.length) return row.remove();
    fieldIn(row).value = rest[i];
    nameButton(row);
  });
  for (const address of rest.slice(others.length)) addOther(address);
  if (!focused?.isConnected) $('#connect').focus();
}

/** @param {string} [address] */
function addOther(address = '') {
  const field = make('input', { type: 'text', inputMode: 'url', autocomplete: 'off', spellcheck: false, value: address, ariaLabel: 'Other address' });
  const remove = make('button', { type: 'button', textContent: 'Remove' });
  const state = make('p', { id: `state-${crypto.randomUUID()}`, className: 'state', hidden: true });
  field.setAttribute('aria-describedby', state.id);
  const row = make('li', null, field, remove, state);
  remove.onclick = () => { row.remove(); changed(); $('#add-other').focus(); };
  nameButton(row);
  $('#others').append(row);
  return field;
}
/** What a button removes has to be heard, too. @param {Element} row */
function nameButton(row) { /** @type {Element} */ (row.querySelector('button')).ariaLabel = `Remove ${fieldIn(row).value}`.trim(); }
$('#add-other').onclick = () => { changed(); addOther().focus(); };

/** Says something about an address, right below it. @param {Element} row @param {string} [text] @param {'bad' | 'quiet' | ''} [kind] */
function say(row, text = '', kind = '') {
  const state = /** @type {HTMLElement} */ (row.querySelector('.state'));
  write(state, text);
  state.hidden = !text;
  state.className = `state ${kind}`;
}
/** @param {Element} row */
function sayNothing(row) {
  say(row);
  fieldIn(row).removeAttribute('aria-invalid');
}

/**
 * Says what's the matter with an address, unless the result says so already.
 * @param {Element} row
 * @param {import('../background/server.js').Found & { stranger?: boolean }} address
 * @param {{ works: string, token: boolean, said: string }} known an address that works, whether there's a token, and the title of the result
 */
function describe(row, address, { works, token, said }) {
  if (address.stranger) return say(row, 'This is another Nogon. Pages would end up there whenever the other addresses don’t answer.', 'bad');
  // Not needed for saving pages, but it's better to know before "Open Nogon" leads nowhere.
  if (address.ok) return say(row, address.host && `Nogon’s own pages don’t open here, only at ${shortAddress(address.info?.baseUrl ?? '')}. That’s server.base_url in its configuration.`, 'quiet');
  const { title, help } = explainServer(address.code, { address: address.base, detail: address.detail, elsewhere: address.elsewhere, token, mac, here: true, reached: reached(address.base), works });
  if (title !== said) say(row, `${title}. ${help}`, NEEDS_USER.has(address.code ?? '') ? 'bad' : '');
}

/** Whether Nogon has answered there before. @param {string} base */
function reached(base) { return settings().addresses.some((address) => address.base === base && !address.typed); }

/** @param {Header} [header] */
function addHeader({ name, value } = { name: '', value: '' }) {
  const remove = make('button', { type: 'button', textContent: 'Remove' });
  const row = make('li', null,
    make('input', { type: 'text', value: name, placeholder: 'Name', ariaLabel: 'Header name', spellcheck: false }),
    make('input', { type: 'text', value, placeholder: 'Value', ariaLabel: 'Header value', spellcheck: false }),
    remove);
  remove.onclick = () => { row.remove(); changed(); $('#add-header').focus(); };
  nameButton(row);
  $('#headers').append(row);
  return row;
}
$('#add-header').onclick = () => addHeader().querySelector('input')?.focus();

$('#reveal').onclick = () => {
  const show = input('#token').type === 'password';
  input('#token').type = show ? 'text' : 'password';
  $('#reveal').ariaPressed = String(show);
  $('#reveal').textContent = show ? 'Hide' : 'Show';
};

/** @param {string} title @param {string} [help] @param {'bad' | ''} [kind] */
function result(title, help = '', kind = '') {
  $('#result').className = kind;
  write($('#result-title'), title);
  write($('#result-help'), help);
}

/** @param {boolean} anyway */
async function connect(anyway) {
  const headers = [...$('#headers').children].map((row) => {
    const [name, value] = row.querySelectorAll('input');
    return { name: name.value.trim(), value: value.value.trim() };
  }).filter(({ name }) => name);
  // Those that were left empty don't count.
  const filled = rows().filter((row) => fieldIn(row).value.trim());
  const asked = filled.length ? filled : rows().slice(0, 1);
  const form = { addresses: asked.map((row) => fieldIn(row).value.trim()), token: input('#token').value.trim(), headers, anyway };
  rows().forEach(sayNothing);
  connecting = true;
  // Typing goes on while Nogon is looked for. What came in meanwhile is left alone.
  edited = false;
  $('#anyway').hidden = true;
  result('Looking for Nogon…');
  try {
    const answer = await send('connect', form);
    if (answer.wrong !== undefined) {
      edited = true;
      result('');
      const row = asked[answer.wrong];
      say(row, fieldIn(row).value.trim() ? 'This isn’t a web address.' : 'Enter the address you open Nogon with.', 'bad');
      fieldIn(row).ariaInvalid = 'true';
      // With the next letter it may be one.
      fieldIn(row).addEventListener('input', () => sayNothing(row), { once: true });
      fieldIn(row).focus();
      return;
    }
    neighbour = { base: answer.base, elsewhere: answer.elsewhere ?? '' };
    /** @type {(import('../background/server.js').Found & { shown: string })[]} */
    const each = answer.each;
    const several = each.length > 1;
    const working = each.filter(({ ok }) => ok).length;
    summary = { base: answer.base, connected: answer.ok, text: !several ? '' : working < each.length ? `${working} of ${each.length} addresses ${working === 1 ? 'works' : 'work'} from here.` : working === 2 ? 'Both addresses work from here.' : `All ${working} addresses work from here.` };
    const { title, help } = explainServer(answer.code, { address: answer.base, detail: answer.detail, elsewhere: answer.elsewhere, token: !!form.token, mac, here: true, reached: reached(answer.base), several });
    const typing = edited;
    const used = answer.info || anyway;
    // What was typed is now the full address that worked.
    if (used && !typing) fill(each.map((address) => address.shown));
    if (!typing) each.forEach((address, i) => describe((used ? rows() : asked)[i], address, { works: answer.ok ? answer.base : '', token: !!form.token, said: answer.ok ? '' : title }));
    if (used || answer.inUse) showServer();
    else {
      result(title, help, 'bad');
      // What just turned out to be the wrong address isn't worth keeping.
      $('#anyway').hidden = answer.code === 'scheme' || answer.code === 'wrong-host';
      $('#anyway').textContent = several ? 'Use these addresses anyway' : 'Use this address anyway';
      // This is about the form. What's known about the address in use must not replace it.
      edited = true;
    }
    $('#result').scrollIntoView({ block: 'nearest' });
  } finally {
    connecting = false;
    render();
  }
}
$('#server').onsubmit = (event) => {
  event.preventDefault();
  void busy($('#connect', HTMLButtonElement), () => connect(false));
};
$('#anyway').onclick = () => busy($('#anyway', HTMLButtonElement), () => connect(true));
$('#server').oninput = ({ target }) => {
  changed();
  const row = /** @type {Element} */ (target).closest('li');
  if (row) nameButton(row);
};
/** The form is about something new, which counts once it's connected. */
function changed() {
  edited = true;
  $('#connect').classList.add('main');
}

/** The state of the server in use. */
function showServer() {
  const { link } = data.status;
  const { addresses, token } = settings();
  const base = link.base || addresses[0]?.base;
  const at = shortAddress(base);
  // Once it works there's nothing to press, unless something else has been typed meanwhile.
  $('#connect').classList.toggle('main', edited || link.state !== 'ok');
  if (link.code && link.state !== 'ok') {
    const { title, help } = explainServer(link.code, { address: base, detail: link.detail, token: !!token, mac, here: true, reached: reached(base), several: addresses.length > 1, elsewhere: neighbour.base === base ? neighbour.elsewhere : '' });
    result(title, help, 'bad');
  } else if (link.state === 'ok') {
    // What was found out by connecting here goes with that connection. The reminder of Nogon's own extension belongs to the
    // moment of connecting: later on it would only hide what the line above has to say.
    const said = summary.base === base ? [summary.text, summary.connected && 'If the official Nogon extension is installed, turn it off. Otherwise every page is sent twice.'].filter(Boolean).join(' ') : '';
    result(`Connected to Nogon${data.server?.version ? ` ${data.server.version}` : ''} at ${at}`, said);
    // While it's looked for, what was known still stands.
  } else if (link.state !== 'checking') result('');
}

// ---- What gets saved ----

const SWITCHES = /** @type {const} */ (['auto', 'pdfs', 'searches']);
const delay = $('#delay', HTMLSelectElement);
const label = input('#default-label');
for (const name of SWITCHES) input(`#${name}`).onchange = () => change({ [name]: input(`#${name}`).checked });
delay.onchange = () => change({ delay: Number(delay.value) });
label.onchange = () => change({ label: label.value.trim() });

/** @param {Partial<Settings>} changes */
function change(changes) {
  // It takes a moment to come back from the background. Until then nothing may jump back.
  data.settings = { ...settings(), ...changes };
  showChoices();
  return send('settings', { changes });
}

/** The settings as they are. The popup can change them as well. */
function showChoices() {
  const now = settings();
  for (const name of SWITCHES) input(`#${name}`).checked = now[name];
  // Set again while it's open, the list would lose what's being chosen.
  if (delay.value !== String(now.delay)) delay.value = String(now.delay);
  if (document.activeElement !== label) label.value = now.label;
  // These only matter for pages saved automatically.
  delay.disabled = input('#pdfs').disabled = !now.auto;
}

void browser.commands?.getAll().then((commands) => {
  const shortcut = commands.find(({ name }) => name === 'save-page')?.shortcut;
  $('#shortcut').hidden = false;
  $('#shortcut kbd').textContent = !shortcut ? 'none' : mac ? shortcut.replace('MacCtrl', 'Control').replace('Alt', 'Option').replaceAll('+', '-') : shortcut;
  const { openShortcutSettings } = /** @type {any} */ (browser.commands);
  $('#shortcut button').hidden = !openShortcutSettings;
  $('#shortcut button').onclick = () => openShortcutSettings.call(browser.commands);
});

// ---- Waiting pages ----

function render() {
  if (!connecting && !edited && settings().addresses.length) showServer();
  showChoices();
  const now = Date.now();
  const { link, sending, waiting, failed, unsaved } = data.status;
  const total = sending.length + waiting.count + failed.count;
  const stuck = link.code && link.state !== 'ok';

  const parts = [`${count(total, 'page')}, ${size(waiting.stored)}.`];
  if (failed.count) parts.push(`${count(failed.count, 'page')} couldn’t be saved.`);
  if (waiting.count && stuck) parts.push(link.state !== 'checking' && link.next > now ? `Next try in ${duration(link.next - now)}.` : 'Trying to reach Nogon…');
  if (unsaved) parts.push('Firefox can’t write to its storage, so they’re lost when it closes. The disk may be full.');
  write($('#summary'), total ? parts.join(' ') : 'None. Pages are listed here while Nogon can’t be reached, or if it can’t take them.');

  /** @type {{ item: Item | Sending, state: string, actions?: boolean, share?: number | null }[]} */
  const rows = [
    ...failed.items.map((item) => ({ item, state: reason(item), actions: true })),
    ...sending.map((item) => ({ item, state: item.stage === 'answer' ? `Nogon is adding it, ${duration(now - item.since)} so far` : `Uploading, ${sizeOf(item.sent, item.total)}`, share: item.stage === 'answer' ? null : item.sent / (item.total || 1) })),
    ...waiting.items.map((item) => ({ item, state: item.tries ? `${reason(item)}${item.next > now ? ` Next try in ${duration(item.next - now)}.` : ''}` : isUpdate(item, now) && data.saved[item.url] ? `already saved, changes follow in ${duration(item.next - now)}` : `kept ${ago(item.at, now)}, ${size(item.stored)}`, actions: true })),
  ];
  // Once none of those pages is there any more, there's nothing left to confirm.
  if (total === rows.length) {
    const left = rows.filter(({ item }) => asked.includes(item.id)).length;
    if (left) question(left);
    else asked = [];
  }
  const focused = /** @type {HTMLElement} */ (document.activeElement);
  $('#confirm').hidden = !asked.length;
  $('#all').hidden = !total || !!asked.length;
  // A button that's hidden takes the focus with it.
  if (focused.closest('#waiting') && !focused.checkVisibility()) (total ? $('#discard-all') : $('#waiting h2')).focus();
  // The buttons are rebuilt only when the rows change, so they keep the focus while times count on.
  const shape = JSON.stringify(rows.map(({ item, actions }) => [item.id, item.title, actions, 'tries' in item && item.tries > 0]));
  if (shape !== list) {
    list = shape;
    const lines = [...$('#pages').children];
    const line = lines.findIndex((li) => li.contains(document.activeElement));
    const focus = { id: lines[line]?.id, label: document.activeElement?.ariaLabel };
    $('#pages').replaceChildren(...rows.map(({ item, actions, share }) => {
      const name = item.title || item.url;
      const again = make('button', { textContent: 'Try now', ariaLabel: `Try now: ${name}` });
      again.onclick = () => busy(again, () => send('retry', { ids: [item.id] }));
      const discard = make('button', { textContent: 'Discard', ariaLabel: `Discard: ${name}` });
      discard.onclick = () => busy(discard, () => send('discard', { ids: [item.id] }));
      return make('li', { id: item.id, tabIndex: -1 },
        make('div', { className: 'page' },
          make('p', { textContent: name, title: item.url }),
          ...(share === undefined ? [] : [make('progress')]),
          make('p', { className: 'quiet' })),
        // Pages that wait for the server all go together, so trying one of them makes no sense.
        ...(actions ? [make('div', { className: 'row' }, ...('tries' in item && item.tries ? [again] : []), discard)] : []));
    }));
    // The focus stays where it was. If that's gone it goes to the row that took its place, not to a button there:
    // another press would discard a page nobody looked at.
    if (line >= 0) {
      const row = [...$('#pages').children].find(({ id }) => id === focus.id);
      const same = [...row?.querySelectorAll('button') ?? []].find((button) => button.ariaLabel === focus.label);
      /** @type {HTMLElement} */ (same ?? row ?? $('#pages').children[Math.min(line, rows.length - 1)] ?? $('#waiting h2')).focus();
    }
  }
  rows.forEach(({ item, state, share }, i) => {
    const row = $('#pages').children[i];
    write(/** @type {Element} */ (row.querySelector('.quiet')), `${siteName(item.url)}${/^[a-z]/.test(state) ? ', ' : ': '}${state}`);
    const bar = row.querySelector('progress');
    if (bar && typeof share === 'number') bar.value = share;
    else bar?.removeAttribute('value');
  });
  const more = total - rows.length;
  $('#rest').hidden = !more;
  write($('#rest'), `And ${count(more, 'more page')}.`);
}

/** @param {Item} item */
function reason(item) {
  const { title, help } = explainPage(item.code, { detail: item.detail, limit: data.server?.limit });
  return `${title}. ${help}`.trim();
}

$('#send-all').onclick = () => busy($('#send-all', HTMLButtonElement), () => send('retry'));
$('#discard-all').onclick = () => busy($('#discard-all', HTMLButtonElement), async () => {
  const { ids, pages } = await send('queued');
  if (!pages) return;
  question(pages);
  asked = ids;
  render();
  $('#discard-no').focus();
});
/** What is asked before that. @param {number} pages */
function question(pages) {
  write($('#confirm p'), `Discard ${count(pages, 'page')}? What hasn’t reached Nogon can’t be brought back.`);
  write($('#discard-yes'), `Discard ${count(pages, 'page')}`);
}
$('#discard-yes').onclick = () => busy($('#discard-yes', HTMLButtonElement), async () => {
  await send('discard', { ids: asked });
  asked = [];
  render();
});
$('#discard-no').onclick = () => {
  asked = [];
  render();
};

setInterval(render, 1000);
render();
void send('look');
// Without waiting pages the background has no reason to ask again. Somebody looking at this page is one.
setInterval(() => {
  const { link, sending, waiting } = data.status;
  if (link.state === 'down' && !sending.length && !waiting.count && !document.hidden) void send('look');
}, 5000);
// The popup points to what needs changing.
const used = Math.max(0, initial.addresses.findIndex(({ base }) => base === data.status.link.base));
const target = /^#(setup|address)$/.test(location.hash) ? fieldIn(rows()[used]) : location.hash.length > 1 && document.getElementById(location.hash.slice(1));
if (target) {
  target.closest('details')?.setAttribute('open', '');
  target.scrollIntoView({ block: location.hash === '#waiting' ? 'start' : 'center' });
  if (target instanceof HTMLInputElement) target.select();
}
