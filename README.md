# Madeleine

> [!IMPORTANT]
> LLM disclosure: This codebase was written with substantial help from large language models: AI coding agents working from the [`AGENTS.md`](AGENTS.md) brief in this repo.

**Version:** v<!-- version -->0.2.0<!-- /version --> · [Releases](https://github.com/L-K-M/Madeleine/releases)

Madeleine is a Firefox extension that saves the pages you visit to your own [Nogon](https://github.com/asciimoo/nogon) server, so you can search them later. It takes the place of Nogon's own extension and isn't part of the Nogon project.

- **Pages don't get lost.** Every page is kept in Firefox until Nogon has confirmed it. If Nogon is down, restarting or slow, pages wait and are sent later, even if you've closed the tab or restarted Firefox.
- **You can see what's happening.** The popup shows the upload, how long Nogon has been working on a page, what's waiting and when the next try is due.
- **It works at home and away.** Enter every address your Nogon has, for example one at home and one in Tailscale. Madeleine uses the one that works where you are.
- **It says what's wrong.** "Nogon doesn't accept the token" or "nas.local can't be found", and what helps, instead of "Failed to send page data to server".
- **There's less to send.** Scripts, style sheets and larger embedded pictures stay behind. Nogon doesn't read them.

![The popup three times: while a page is being uploaded, while Nogon can't be reached, and after a page was saved](docs/popup.png)

## Compared with Nogon's extension

Both extensions got the same pages and the same trouble, in Firefox 162 with a stand-in for the server. Each page was open for about three seconds, then its tab was closed.

| What happened | Madeleine 0.1.0 | Nogon's extension 0.34.0 |
| --- | --- | --- |
| Nothing special | 4 of 4 saved, after 1.1 s | 4 of 4 saved, after 0.1 s |
| The server was down and came back later | 3 of 3 saved | 0 of 3 |
| The server answered with an error once | saved | lost, 4 times out of 4 |
| The server was reloading for 4 seconds | saved | lost, 3 times out of 4 |
| The token was wrong at first, then corrected | 3 of 3 saved | 0 of 3 |
| The server needed 40 seconds for a page | saved | lost |
| A page was larger than the server's limit | saved without pictures | lost |
| The connection was cut once | saved | saved |

Madeleine waits a second before it saves a page, so that the page can finish building. You can change that in the settings.

## Install

You need Firefox 142 or newer on a computer and a Nogon server. Madeleine was tested with Nogon 0.22 and 0.23. It hasn't been tested on Android.

In Firefox, open the [latest release](https://github.com/L-K-M/Madeleine/releases/latest) and click the `.xpi` file, then "Continue to Installation" and "Add". It's signed by Mozilla, so Firefox keeps it. New versions install themselves.

**To try a change of your own**, open `about:debugging#/runtime/this-firefox`, choose "Load Temporary Add-on…" and select `manifest.json` in this folder. Firefox removes it again when it closes. If you install a release in the meantime, that one takes over with the next start of Firefox and keeps your settings and waiting pages.

## Set up

The settings open by themselves after the installation.

1. Enter the address you open Nogon with. `192.168.1.20` or `nogon.example.org` is enough, Madeleine finds the port and the rest.
2. Enter the access token if your Nogon has one (`app.access_token` in its configuration). If you're signed in to Nogon in Firefox, you don't need it.
3. Press "Connect".
4. Turn off Nogon's own extension in `about:addons`. Otherwise every page is sent twice.

### At home and away

If your Nogon has different addresses at home and elsewhere, enter the one at home under "Address" and the others under "Other addresses", for example `nas.tail1234.ts.net` for a computer in your Tailscale network. "Connect" tells you which of them work from where you are. As long as one does, the others are kept and tried again later.

When Madeleine hasn't heard from Nogon for 15 seconds, it asks all addresses at once before it sends the next page, and uses the first in your list that answers. So at home, pages take the short way, and elsewhere they take the other one. If you change networks in the middle of a page, that one takes about five seconds longer.

Nogon has to do its part:

- **It has to listen at all of these addresses.** `server.address` in its configuration decides that. `[::]:4433` covers all of them, `192.168.1.20:4433` only that one.
- **Browsers can open Nogon only at the address in `server.base_url`**, since version 0.23. Everywhere else they get an empty page. That doesn't stop Madeleine from saving pages, but it goes for "Open Nogon" in the popup. If you want to search away from home, too, set `server.base_url` to an address that works everywhere, such as `http://nas.tail1234.ts.net:4433`.

## Use

Pages are saved by themselves, and again when they've changed. Nogon counts every version it gets as a visit, so what changed follows a minute later, or ten minutes later if it's only a little. That also works after you've closed the tab.

The button in the toolbar tells you how it's going:

| Button | Meaning |
| --- | --- |
| plain | All is well. |
| a number | So many pages are held up or couldn't be saved. |
| an exclamation mark | Nothing gets saved until you do something. The popup says what. |
| a bar | An upload that takes longer than a second. |
| a tick or a cross | How it went with a page you saved by hand. |
| pale | Pages are saved only when you ask. |

- **Save a page now** with the popup or with Alt+Shift+S (Option-Shift-S on a Mac). That also works for pages a rule keeps out.
- **Never save a page or a website:** Open "Label and rules" in the popup. The rule is stored in Nogon and applies in all your browsers. What Nogon already has stays there.
- **Label a page** in the same place. The settings have a label for new pages. Pages that Nogon already has keep theirs.
- **Waiting pages** are listed in the settings. You can send or discard them there.

A page that's too large for Nogon is sent without pictures, and as plain text if that isn't enough. Nogon's limit is `server.max_batch_body_size` in its configuration.

## What's saved, and where it goes

- Every page with text that you look at for a second or longer in a normal window is saved, unless a rule keeps it out. **That includes pages you're signed in to, such as webmail or your bank.** Exclude what you don't want in Nogon, or turn off "Save pages automatically". You can also set a longer time than a second.
- Some websites swap one page for the next without loading it anew. There it takes four seconds, because until then the old text may still be on screen. A few pages keep changing their address and never hold still that long. What they show later is saved only when you ask.
- Pages you read in **Reader Mode** aren't saved from there. A page is saved if it was on screen for long enough in its normal view before you switched. Otherwise the popup offers to open the normal page.
- Images, videos and other documents that aren't web pages aren't saved either. The popup says so when you open it on one, as it does for a page that was open before Madeleine was installed and needs a reload.
- Private windows, Firefox's own pages, Nogon's pages and error pages are left out.
- Pages go to your Nogon server and nowhere else. There are no statistics. Once a day, Firefox asks GitHub whether there's a new version of Madeleine.
- With an `http://` address, pages and the token travel unencrypted. Use one only at home. For a server elsewhere, Madeleine uses HTTPS unless you type `http://` yourself. Addresses in a Tailscale network count as home, because it encrypts everything itself.
- In another network, your address at home may belong to someone else's computer. If you've entered several addresses, Madeleine therefore asks who's there before it sends pages or the token, and only a Nogon gets them. Extra headers go along with that question. Someone who pretends to be Nogon would get everything. If that worries you, enter only the address in your Tailscale network. It works at home as well while Tailscale is on.
- Waiting pages are stored in your Firefox profile, unencrypted, up to 5,000 pages or 500 MB. Beyond that the oldest ones make room, those you saved by hand last, and the popup tells you.
- What changes on a page is kept when you leave or close it, when you quit Firefox, and now and then in between. If Firefox crashes, up to half an hour of changes can be missing, and if you quit it with a page of more than 3 MB in front, its last changes. The same goes for the last changes on a page that you leave with "Back", if the website swaps its pages in place.
- If the disk is full, waiting pages stay in memory until there's room again. They're lost if Firefox closes before that. The popup tells you that, too. A page you discard while the disk is full may come back after a restart.
- When you open a result on Google, DuckDuckGo, Kagi, Brave or Ecosia, Nogon learns what you searched for and puts that result first when you search for the same there. You can turn that off.

Madeleine can't search or delete what Nogon has. Use Nogon itself for that. "Open Nogon" in the popup takes you there.

## Development

There is no build step. What's in `src/` is what runs. You need Node 22 or newer for the tools.

```bash
npm install
npm start          # try it in a fresh Firefox profile
npm run types      # check the types in the comments
npm run lint       # Mozilla's checks
npm test           # unit tests
npm run build      # unsigned package in web-ext-artifacts/
```

The browser tests drive a real Firefox with [geckodriver](https://github.com/mozilla/geckodriver/releases) and take a few minutes:

```bash
FIREFOX=/path/to/firefox GECKODRIVER=/path/to/geckodriver NOGON=/path/to/nogon npm run test:browser
```

`FIREFOX` and `GECKODRIVER` are found by themselves if they're in the usual places. Without `NOGON`, the tests with a real server are skipped. [`AGENTS.md`](AGENTS.md) explains how the code is organised.

## Releases

`scripts/release.sh X.Y.Z --push` sets the version, tags it and pushes. The tag starts [`release.yml`](.github/workflows/release.yml), which has Mozilla sign the extension and publishes it here. Copies that are already installed find it through `updates.json` in the latest release. Mozilla doesn't list the extension publicly.

The repository needs two secrets for that, `AMO_JWT_ISSUER` and `AMO_JWT_SECRET`, from your [Mozilla Add-ons account](https://addons.mozilla.org/developers/addon/api/key/).

Mozilla usually signs within minutes, but it can take a day. If the workflow fails because of that or for another reason, run its job again later. It goes on where it stopped. Mozilla takes every version number only once, so a change always needs a new one.

To sign on your own computer with the same keys:

```bash
WEB_EXT_API_KEY=… WEB_EXT_API_SECRET=… npm run sign
```

## License

Madeleine's own code is released under the [Unlicense](LICENSE). It contains no code from others. The npm packages are tools for development and aren't part of the extension.
