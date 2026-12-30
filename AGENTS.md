# AGENTS.md: working on Madeleine

A Firefox extension (Manifest V3) that saves visited pages to a Nogon server. The one rule above all others: a page is never lost silently, and never called saved before Nogon has confirmed it.

## Toolchain

- Node 22 or newer, for the tools only. The extension has no dependencies and no build step: what's in `src/` ships as it is.
- Types are written as JSDoc comments and checked by `tsc`. Shared shapes are in `src/types.d.ts`, which doesn't ship.
- `web-ext-config.cjs` names what goes into the package. Everything else stays out.

## Commands

| Task | Command |
| --- | --- |
| Install the tools | `npm install` |
| Types | `npm run types` |
| Mozilla's checks | `npm run lint` |
| Unit tests | `npm test` |
| Browser tests | `FIREFOX=… GECKODRIVER=… NOGON=… npm run test:browser` |
| One browser suite | `node --test test/browser/trouble.test.js` |
| Try it | `npm start` |
| Unsigned package | `npm run build` |
| Signed package | `WEB_EXT_API_KEY=… WEB_EXT_API_SECRET=… npm run sign` |
| Icon | `node media-sources/icon.mjs` writes `icons/madeleine.svg` |
| Picture in the README | `FIREFOX=… GECKODRIVER=… node media-sources/popup.mjs` writes `docs/popup.png` |
| Release | `scripts/release.sh X.Y.Z [--push]` |

The browser tests need Firefox 142 or newer and geckodriver. `NOGON` is the server's program from its [releases](https://github.com/asciimoo/nogon/releases). Without it the suite `nogon.test.js` is skipped, so run it with one before releasing. Every suite starts its own Firefox and its own servers on free ports. `browser.doze()` stops the background right away, as Firefox does after 30 idle seconds. The suites can run side by side, but on a slow disk Firefox takes long to start: point `TMPDIR` to a fast one.

Real websites do things that no test page does. After changes to `page.js`, `capture.js` or `slim.js`, run `FIREFOX=… GECKODRIVER=… node scripts/real-pages.mjs`. It opens a number of them and compares what arrives with what's on screen. Websites that turn robots away are listed as such.

Never test against somebody's real Nogon server. The tests start their own. `network()` in `test/browser/lib/servers.js` gives them a network with names and ports of their choice, 80 and 443 included.

## Where things are

| Place | What it does |
| --- | --- |
| `src/content/page.js` | Runs in every page. Decides when there's something to save. |
| `src/content/address.js` | The address a page is stored under. |
| `src/content/search.js` | Notices which search results are opened. |
| `src/background/main.js` | Ties Firefox's events and the messages to the rest. |
| `src/background/capture.js` | What becomes of a page: skipped, unchanged or queued. |
| `src/background/slim.js` | Removes what Nogon doesn't read, and makes pages fit its limit. |
| `src/background/queue.js` | When something is sent, and what happens if that fails. Knows nothing about Firefox. |
| `src/background/store.js` | Waiting pages in IndexedDB. |
| `src/background/nogon.js` | One request: progress, time limits, the host it asks for, what an answer means. |
| `src/background/server.js` | Finding the server at one of its addresses, its rules and labels. |
| `src/background/state.js` | Settings and everything the popup shows. |
| `src/lib/versions.js` | When the next version of a page may go. |
| `src/lib/errors.js` | Every failure in words. |
| `src/lib/page-state.js` | Everything the popup says about the page in front. |
| `src/popup/`, `src/options/`, `src/ui/` | Popup, settings page and what they share. |

## Rules of the design

- A page is stored on disk before it's sent. It leaves the queue only when Nogon has taken it, has refused it for good, or the user discards it.
- The disk can fail. `Queue#fragile` says that something exists only in memory, and `main.js` then keeps the background alive. The disk gets another chance every minute and whenever it takes a new page (`#catchUp`). An entry on disk always describes the content next to it. What couldn't be removed is remembered in `gone`, until Firefox is closed. If the disk is still full then, such a page is sent once more after the next start, even if Nogon has a newer version or the user discarded it.
- Trouble with the connection holds up everything and isn't counted against any page. Trouble with one page delays only that page. `Queue#settle` draws the line. When three different pages fail in a row (`STREAK`), it's about more than the pages, and everything waits. If the server answered in between, it isn't out of reach, so that's called `stuck`.
- What a page hands over goes to disk at once. If Nogon has just got an earlier version, it's sent later (`next`), and a newer one takes its place. So a page may hand over as often as it likes, and nothing has to be left out to keep Nogon from being flooded.
- Only a version that has arrived makes the next one wait. The popup calls a page saved while such a version waits (`isUpdate`), so if the earlier one fails, the next is due at once (`Queue#yield`).
- A page that swaps its content in place is taken 4 seconds after its address changed, not sooner, even if it's left before that (`MOVING`). Until then the old text may still be there, and it would be stored under the new address. The background says when that happens (`moved`), but it takes a moment, so `take` looks at the address itself. Many pages change their address by themselves: they tidy it up, add something or count in it. If nobody clicked, that's still the same page as long as it's stored under the same address, or isn't stored yet and only the query changed (`movedOn`). Then nothing starts again. After a click it's taken for another page, because some websites change their canonical address only later.
- What changed on a page since the last look is handed over with the click that leads on in place, because the page is still all there at that moment (`click` in `page.js`). With links that happens every time, with everything else once a minute at most. The Navigation API would come too late: some frameworks change the address only after the page. Going back in place can't be noticed in time at all.
- A forum like Discourse counts the posts in its address and takes those out of the page that are out of sight. So every place where somebody stays for four seconds is stored under its own address, and all that was read can be found. Storing them under the canonical address would keep only the last few posts.
- When something unexpected goes wrong with a page, that must show: `reportError` for us, `internal` for the user. A page that can't be slimmed is sent as it is.
- A page Madeleine can't see is never called "Not saved yet". The content script reports a document of another kind, such as an image on its own, with its `open` message (`other`), and the popup says what it is. A page that has finished loading and isn't heard from within `NOTICEABLE` (popup.js) can't be read, and that is said too, unless its address ends in `.pdf` (`namesPdf`): such a page needs no script, so it keeps "Save this page", and `saveNow` reads it once more. In Reader Mode the popup speaks about the article under it (`inReader` in page-state.js), and its rules are made for the article.
- A newer version of a page must never be overwritten by an older one that's sent later. Where two versions are compared, nothing may be awaited until one of them is gone. Their order comes from the computer's clock, which can be set back. Whatever is taken now is newer than a version from the future (`#past`). Only between two that are read from disk can't that be told, so there the later time wins.
- When you change the queue, extend the random runs in `test/unit/queue.test.js` and try many more of them: `SEEDS=5000 npm test`, or `SEEDS=1-1000`, `SEEDS=1001-2000` and so on side by side. The usual 150 miss what goes wrong once in a thousand times.
- A page carries a label only if somebody chose one for it, because Nogon replaces its own by what's sent along. An empty label means that it was taken away, a missing one that nothing has changed. `deliver` in `server.js` sees to the rest.
- What's known about one server must not be used for the next. Compare the settings after waiting for an answer (`same` in `server.js`, `#epoch` in the queue). `same` goes by the identity of the list of addresses. So a new list means another server, and what's found out about an address of the same one is noted in the list itself (`noteDown`).
- `settings.addresses` are ways to one and the same server, the preferred one first. `reach` in `server.js` asks all of them at once, and those that are preferred get another 0.3 seconds after the first answer (`MOMENT`). Nobody tells an extension that the network has changed. So with several addresses, after 15 seconds without a word from the server it's looked for before anything is sent (`Queue#adrift`). With a single one there's nothing to find out, and sending a page shows as much. While there's trouble, `link.base` is the address that the trouble is about. It may be anybody's, so nothing but the question whether it's Nogon goes there.
- The question whether the server is there can take eight seconds to fail, and by then it may be long out of date, for example because somebody has just switched on the VPN. A mere hint that the server is back joins the question under way (`nudge`, `check`). If somebody is waiting, or something has changed for certain, it's asked anew (`insist`, `checkAnew`). Good news counts from any of these questions, bad news only from the latest.
- A page on its way is watched (`Queue#watch`). With several addresses, the server is asked after 3 seconds without progress. If it answers at another address, and not at this one within a second after that, the page starts over there. As long as it answers here as well, the page stays, or two addresses that both work could send a big one back and forth forever.
- Where Nogon turns us away because of the host, it's asked for by the one in its configuration instead (`meet` in `server.js`), and that's remembered for this address (`host` in `Address`). A proxy may tell its websites apart by the host, so a new address always gets its own first. Only Madeleine's own requests are changed (`named` in `nogon.js`), up to the first redirect. Never do that for tabs: Nogon checks the host to protect its pages from other websites.
- An address where Nogon wasn't found when it was entered keeps what was typed (`typed`) and is looked for at every likely scheme and port again each time.
- Every failure has a `Code`. A new one needs a text in `errors.js`, and an entry in `needs-user.js` if waiting doesn't help.
- The popup and the settings page draw only what's in `storage.session` and `storage.local`. They ask the background to do things and never talk to the server. They listen for changes before they read what's there (`follow` in `dom.js`), or a change in between would be missed for good.
- Web pages may send four messages: `open`, `page`, `search` and `awake`. Everything else is accepted only from the extension's own pages.
- As long as a page in sight has something new, it's ready to go any moment (`guard` in `page.js`): it listens for `beforeunload`, and it keeps the background awake with `awake`. Both cost a little, so it ends once everything is handed over.
- What a page hands over when it's left (`leaving`) must get to disk without an answer from Firefox, because Firefox may be quitting. So nothing on that way may depend on an API call. The only one it waits for is about the icon of a page that brings none along, for 30 ms (`PARTING`). `test/unit/capture.test.js` and `test/browser/quit.test.js` watch over that.
- `find` in `server.js` looks for Nogon at every likely scheme and port at once. If it's nowhere, the message is about the most telling answer (`TELLING`), and "Use this address anyway" keeps the address that message names. At home, what answers at ports 80 and 443 is usually the NAS or router itself, so it doesn't count against Nogon's own port. After changes there, add the setup to `test/browser/setups.test.js`.
- The token goes only to an address that has answered as Nogon, which is asked without it first. Without encryption it's used only where the user typed `http://`, on the local network, or within a Tailscale network. If that address later redirects somewhere else, Firefox passes token and extra headers on. `XMLHttpRequest` can't prevent that, and nothing else shows how far an upload has got. Whoever redirects has both already. An upload that was led from https to http doesn't count as saved. So the queue stops after three pages at most and then tries one every five minutes, instead of sending everything that way.
- No requests to anyone but the user's server, except for reading a PDF once more from where it came from.

## What Firefox does (measured with version 162)

- It stops the background after 30 seconds without an event or a call to the extension API, even while a request is running, and the request dies with it. `awake.js` prevents that. A pending request, message or storage write doesn't.
- So nothing in memory may be needed later. Listeners are registered before anything is awaited.
- Alarms survive that, but not a restart of Firefox.
- A shortcut comes with the tab where it was pressed. By the time the background is awake, another tab may be in front.
- A new tab is at `about:blank` and `loading` until the website has answered. `tabs` may still say so when the page itself is complete.
- The last a page can tell anyone is when it goes out of sight (`visibilitychange`). That happens when its tab moves on, stays behind another one or is closed. Closing a tab in the background goes unnoticed.
- It doesn't wait for that last message when it quits, nor when a tab is closed without animation, as with "reduce motion". All of them were lost in the first case, 3 to 7 of 100 in the second. It does wait if the page listens for `beforeunload`, for a second at most. Closing a tab then takes about 10 ms longer, and 30 ms with 5 MB.
- When it quits, the extension has about 170 ms left after that. API calls aren't answered any more, IndexedDB still works. That's enough for 3 MB. With 5 MB one of five got lost. Starting the background takes too long.
- The message of a tab that's being closed still arrives and wakes the background, but it names neither tab nor frame. By the time a page that's left is dealt with, its tab may show the next one. So a page brings along everything that's needed, its icon included.
- `XMLHttpRequest` never says why it failed. `webRequest.onErrorOccurred` does, also for the extension's own requests, but up to a third of a second later when the computer is busy.
- After a change of network it drops every connection that has been silent for five seconds (`NS_ERROR_ABORT`), also one that waits for an answer. The tests switch that off, because it happens on the computer they run on, too.
- Trouble with certificates comes as a sentence in Firefox's language, everything else as `NS_ERROR_…`.
- In HTTPS-Only Mode it switches the extension's requests to https as well, except for local IP addresses. That shows as a redirect with status 0.
- The default content security policy would switch `http://` addresses to https. The manifest therefore has its own.
- An SVG without width and height is squeezed when it's drawn on a canvas.
- A button that's disabled loses the focus. `busy()` in `src/ui/dom.js` uses `aria-disabled` instead.
- `openOrClosedShadowRoot` also returns what Firefox itself puts into `<use>`, `<video>` and others. Only elements that a page can attach a shadow root to count (`HOSTS` in `page.js`). A `<template>` within an SVG has no `content`.
- Changes within a shadow root don't show from outside. Each needs an observer. That an element got one doesn't show either. For elements with a name of their own `customElements.whenDefined` tells, also in a content script. The others are counted when a page is left.
- It keeps connections open and remembers redirects. A test that changes who answers at an address needs a new name for that, or has to close them (`net:prune-all-connections`).
- A request that waits for a connection goes over the next one that opens to the same address, also over one that a tab opened. Once it's sent, it stays with its connection, even if that has fallen silent.
- What it has written to a connection counts as sent, even if the computer has left that network and nothing arrives. The progress of an upload doesn't show the difference.
- `XMLHttpRequest` can't set `Host`. `webRequest.onBeforeSendHeaders` can for the extension's own requests, over HTTP/1.1 and HTTP/2, with the permission `webRequestBlocking`. Firefox doesn't ask the user about that one.
- `webRequest` only knows a request by its address, but it sees what comes after the `#`, which the server doesn't. So every request gets a number there (`send` in `nogon.js`). Without it, two to the same address at the same time get mixed up.
- A document from `DOMParser` loads nothing from the website, although Firefox complains about its videos in the console.
- It repeats a request by itself as long as no part of an answer has arrived. Without encryption at a secure port, Go, nginx and Apache answer 400 and say so. Why a secure connection failed can't be told apart in every language: an unknown certificate looks like a server that doesn't speak HTTPS.
- Page scripts can't loop over `URLSearchParams`.
- The popup can't be taller than 600 px.

## What Nogon does (version 0.23)

- By default it listens only on `127.0.0.1:4433`. On another computer that looks as if it wasn't running (`server.address`).
- Browsers get an empty 403 from it for everything, unless they ask for the host in `server.base_url`. The port doesn't matter, and `localhost` and `127.0.0.1` count as the same. Version 0.22 answered under any name. Programs that aren't browsers get in with a token. Madeleine doesn't pretend to be one.
- It answers 201 to a saved page, 406 if a rule excludes it, 422 if its filter found a key or token in it, 413 above `server.max_batch_body_size`, and 503 while it's reloading.
- It stops working on a page when whoever sent it hangs up.
- `/api/config` works without a token and says whether the one that was sent is accepted.
- A page that's sent again without a label keeps the one it has. Without an icon it loses the one it has. `HEAD /api/document?url=…` tells whether it has a page.
- It counts every version it gets as a visit (`add_count`) and shows that.
- It removes `utm_…` from addresses and knows the page only by the short one after that. `pageAddress` and `storedUrl` do the same.
- The filter looks at the HTML it gets, scripts included. That's one reason for `slim.js`.

## Licenses

Madeleine is released under the Unlicense. `LICENSE` ships in the package, `package.json` and the README name it, and CI checks that they agree. If something by others is ever to ship, check its license first and put its notice into the package.

Nogon and its extension are licensed under the AGPL 3.0. Don't copy code from there. The Nogon project doesn't accept contributions written mainly by AI, so don't open pull requests there.

## Releases

- `release.yml` runs `scripts/sign.mjs` for every tag. It needs the secrets `AMO_JWT_ISSUER` and `AMO_JWT_SECRET`, the keys to the owner's account at Mozilla. Without them it fails: an unsigned package is of no use to anybody.
- Mozilla takes a version only once, and `web-ext sign` can't pick up what it has begun. `sign.mjs` can, so a failed release is repeated with "Re-run jobs", not with a new version. It releases nothing that differs from the tagged commit.
- What Mozilla signs differs from the package only in the line break at the end of `manifest.json` and in `META-INF/`. `sign.mjs` relies on that when it compares the two.
- Installed copies look for `updates.json` at the `update_url` in their manifest, forever. That address, the repository's name and the names of the files in a release must not change without need. Whoever has a version without `update_url` has to install the next one by hand.
- In `updates.json` Firefox reads the oldest supported version from `applications.gecko`. It doesn't know `browser_specific_settings` there.
- An update takes effect at once. Firefox restarts the background and closes the settings page. Open websites stay as they are and get the new content scripts. What Nogon has is remembered only until Firefox closes or the extension is updated, so a page that somebody looks at again after that is sent once more.
- A version with an additional permission that Firefox has words for, such as `tabs`, waits until the user agrees. Until then the old one keeps running. `webRequestBlocking` isn't one of them.
- If a signed version is installed while the same extension is loaded temporarily, the temporary one stays in use until Firefox is closed. After that the signed one takes over, with the storage.

## Interface

- Say what happened, what it means for the pages and what helps, in the user's words. Buttons name what they do.
- Quiet when all is well. A badge, a bar or a colour needs a reason.
- Check changes in light and dark, at 320 px and in the real popup, with the server away, slow and refusing.

<!-- shared-rules:start -->

## Working practices

- Follow explicit task instructions over the default workflow below.
- Writing the code is not finishing the task. A task is finished when
  its changes are merged to main through a PR that passed CI and review,
  or when the user explicitly accepts a different end state.
- Start every task on current code. Fetch first, then cut the task
  branch from origin/main — never from a stale local branch or an old
  checkout. To continue existing work, rebase or merge the latest
  origin/main into it before editing. Never overwrite existing work to
  update.
- Resolve ambiguity before making consequential changes. State low-risk
  assumptions; ask when scope, safety, or expected behavior is unclear.
- Keep changes focused. Do not modify unrelated code, formatting, or comments.
- Prefer surgical edits over whole-file rewrites when the result is equivalent.
- Stage only intended files. Inspect the diff before committing.

## Communication

- Be concise, factual, and direct. Preserve necessary context and uncertainty.
- Avoid praise, motivational filler, emojis, and em dashes in new prose.
- Address the reader directly in user-facing copy.
- Report what was verified and what remains unverified. Never imply that an
  unavailable check passed.

## Code design

- Prefer early returns and shallow nesting. Separate logical blocks with
  blank lines.
- Use descriptive constants or enums for meaningful or repeated values.
  Use existing standard definitions for protocol/specification constants.
  Keep obvious, one-off values inline.
- Use enums for behavioral modes that would otherwise require ambiguous
  boolean arguments.
- Default members to private. Widen visibility only for required consumers,
  and review the change as an API design decision.
- Follow the repository's declared dependency boundaries. UI and controllers
  must use application services rather than directly accessing databases,
  subprocesses, sockets, or other low-level mechanisms.
- Encapsulate low-level mechanics behind domain-oriented interfaces.
- Reuse genuinely shared logic. Avoid speculative abstractions and layers
  that only forward calls.
- Prefer pure functions for business rules and immutable data where practical.
  Isolate side effects; document non-obvious state ownership or synchronization.
- Explain non-obvious intent, constraints, and tradeoffs in comments.
  Do not narrate obvious code. Add examples or diagrams when they clarify it.

## Validation and errors

- Validate untrusted input at entry points. Where practical, represent valid
  states in types and enforce persistent invariants in database schemas.
- Represent absence and failure explicitly.
- Use assertions for internal programming invariants, not external-input
  validation or required runtime error handling.
- Prefer explicit, actionable errors over silent failure or undocumented
  fallback. Document intentional recovery behavior.
- Never report a skipped or failed operation as successful.

## Bug fixes

1. Identify the root cause and define an observable success criterion.
2. Add a regression test and observe the relevant failure before fixing it.
3. Implement the fix and observe the test passing.
4. Check surrounding behavior for regressions and architectural consistency.

If an automated regression test is impractical, document the reproduction
and verification procedure. State any inability to reproduce the failure.

## Verification

- Run relevant tests and lint after changes.
- Choose coverage by affected behavior and risk, not patch size.
- Use integration or end-to-end tests for critical workflows and boundaries;
  test isolated business rules at the lowest effective level.
- Run broader suites for cross-cutting or high-risk changes, and the full
  required release checks before releasing.
- Validate the requested command, options, platform, and configuration.
  Unrelated green CI is not proof that the reported problem is fixed.
- Recheck after the final edit. Distinguish local checks from CI results.

## Commit messages

- Use a capitalized, imperative subject without a final period.
- Target 50 characters; never exceed 72.
- Separate the subject and body with one blank line.
- Wrap body text at 72 characters.
- Explain what changed and why. Leave implementation mechanics to the code.

## Implementation and review

Unless explicitly instructed otherwise:

1. Work on a focused branch cut from the latest origin/main and open a PR
   against main before reporting the task as done.
2. Inspect CI results and completed review feedback for the latest commit.
   A successful reviewer job does not mean the review found no problems.
3. Address important findings or explain why they do not apply. Handle minor
   findings according to the stopping rules below.
4. Evaluate each fix in the surrounding project, add regression coverage,
   and rerun affected checks before pushing.
5. Repeat until a stopping criterion is met.
6. Merge without asking again once the stopping criterion is met, required
   checks pass on the latest commit, and no unresolved blockers or required
   human review requests remain.

### Reviewer context limits

The automated PR reviewer does not see the user's original prompt or
conversation. It may suggest changes that go against or beyond what the
user asked for. Do not implement such suggestions. Note each conflict and
report it to the user at the end of the thread.

### Automated review stopping rules

Judge findings by verified impact, not the reviewer's severity label.
Important findings concern correctness, security, data loss, broken builds,
or materially degraded behavior/performance.

Track completed review rounds and consecutive rounds without important
findings. Reruns of the same revision and integration failures do not count.

- No applicable actionable feedback: finish immediately.
- First minor-only round: optionally fix worthwhile, low-risk findings.
  Do not manufacture another push merely to obtain another review.
- Two consecutive rounds without important findings: stop responding to
  automated nitpicks, even if actionable minor suggestions remain.
  Defer worthwhile leftovers rather than continuing the cycle.
- A confirmed important finding resets the minor-only streak. Address it
  and verify the fix before continuing.

After ten completed rounds, enter stabilization:

- Stop optional cleanup, refactoring, and nitpick fixes.
- One completed review without confirmed important findings is sufficient
  to finish, even if minor suggestions remain.
- Continue only for confirmed important defects. If resolving them stalls,
  report the blockers rather than continuing indefinitely.

These limits end optional automated-feedback work. They do not waive
confirmed blockers, unresolved human review requests, or required checks.

### Reviewer integration failures

After two consecutive reviewer-integration failures, stop and report the
review gap. Do not treat failures as approval. An explicit user instruction
may waive review; report that waiver rather than claiming review passed.

## Ending a task

- A task ends with its changes merged to main — not with code written,
  and not with a PR merely opened. An open PR is work in progress:
  monitor CI on the latest commit, address review findings per the
  stopping rules, and merge once the criteria are met.
- Never finish with uncommitted changes or unpushed commits in the
  worktree. Commit, push, and open or update the PR first.
- If a step is impossible (missing push access, CI failure, reviewer
  outage), report the exact blocker instead. Never present unreviewed or
  unmerged work as finished.
- Before finishing, confirm: the requested behavior is implemented
  without unrelated changes; relevant checks pass on the latest code;
  important review findings are addressed or rejected with reasons;
  deferred suggestions, remaining risks, and validation gaps are
  disclosed.
- The final response states where the work stands: branch, PR, CI
  status, review rounds completed, and whether it is merged.

<!-- shared-rules:end -->
