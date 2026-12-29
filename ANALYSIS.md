# Madeleine: review backlog

Five reviewers read version 0.2.0 (`a40673e`) on 29 December 2026: Mistral Large 4, Mistral 5 Flash, Mistral 5 Nano, SWE-2.1 and GLM 5.4. What they fixed is in open draft pull requests. This file holds the rest, with duplicates merged.

**How to use it.** Pick an entry, check it against the current code, and name its id in the pull request. Remove the entry in the same pull request. "Needs Firefox" means that nobody has seen the behaviour in a real browser yet. "By reading" means that the code suggests it and nobody has reproduced it. Entries under "Decisions for the owner" need an answer before anybody writes code. The rules in `AGENTS.md` come first: a page is never lost silently, and never called saved before Nogon confirms it.

## Open pull requests

All of them are drafts and pass both CI jobs on their own. The advice comes from comparing the overlapping ones.

| Pull request | What it does | Advice |
| --- | --- | --- |
| [#5](https://github.com/L-K-M/Madeleine/pull/5) | Typing a label no longer recomputes the page state on every key | Merge |
| [#6](https://github.com/L-K-M/Madeleine/pull/6) | The popup says so when its tab was closed | Merge. Small: Firefox closes the real popup with its tab, so only a popup opened as a page gets there |
| [#7](https://github.com/L-K-M/Madeleine/pull/7) | Reuses the canvas of the toolbar icon | Close, #15 rewrites the same function and fixes its real faults |
| [#8](https://github.com/L-K-M/Madeleine/pull/8) | Shows the shortcut on the save button | Merge. `aria-keyshortcuts` wants `Alt+Shift+S`, also on a Mac, and `commands.getAll()` has no `catch` |
| [#9](https://github.com/L-K-M/Madeleine/pull/9), [#14](https://github.com/L-K-M/Madeleine/pull/14) | Page icon in the popup | Close in favour of #16 |
| [#10](https://github.com/L-K-M/Madeleine/pull/10) | Shows which of several addresses is in use | Merge |
| [#11](https://github.com/L-K-M/Madeleine/pull/11) | Tooltip with the full title | Close, #16 uses the same tooltip for the stored address |
| [#12](https://github.com/L-K-M/Madeleine/pull/12) | Clears the access token field | Merge |
| [#13](https://github.com/L-K-M/Madeleine/pull/13) | Recent pages open when chosen | Close in favour of #24, which also covers waiting pages. Take over its browser test for recent pages |
| [#15](https://github.com/L-K-M/Madeleine/pull/15) | The toolbar button recovers after an icon error | Merge. After a failed load, the undimmed icon stays until the state changes, which hardly matters |
| [#16](https://github.com/L-K-M/Madeleine/pull/16) | Page icon and stored address in the popup | Merge, without its `summary::marker` line, which #18 has too |
| [#17](https://github.com/L-K-M/Madeleine/pull/17) | Numbers and dates in the browser's language | Close in favour of #24, which contains the same change. Take over its test for dates of the same year |
| [#18](https://github.com/L-K-M/Madeleine/pull/18) | Settings page details | Merge |
| [#19](https://github.com/L-K-M/Madeleine/pull/19) | Test for whole pages with web components | Merge |
| [#20](https://github.com/L-K-M/Madeleine/pull/20) | Pages go before search history in the queue | Merge |
| [#21](https://github.com/L-K-M/Madeleine/pull/21) | Upload limit of old Nogon versions | Merge. The 5 MiB match Nogon's own [v0.22.0 client](https://github.com/asciimoo/nogon/blob/ebda2510e2c4aba5614463adf72ebeff490bdac2/client/client.go#L274-L278) |
| [#22](https://github.com/L-K-M/Madeleine/pull/22) | Says why a page isn't saved | Merge |
| [#23](https://github.com/L-K-M/Madeleine/pull/23) | Settings say what is saved | Merge |
| [#24](https://github.com/L-K-M/Madeleine/pull/24) | Popup and settings details | Merge. It now writes 1.200 or 1’200 by the browser's language inside English sentences; keep `en-US` for counts if you dislike that |

**Order.** #5, #6, #8, #10, #12, #15, #16, #18, #19, #20, #21, #23 and #24 were merged one after another in a test and gave no conflicts. The result passes types, lint and all 150 unit tests. The tests in Firefox have only run on each pull request by itself. #22 conflicts with #6 and #16 in `src/lib/page-state.js` and `src/popup/popup.js`, so merge it last and by hand: keep the closed tab from #6, the icon from #16 and all states from #22.

## Decisions for the owner

- **refused-pages-lost** · A page that Nogon refuses with 422 because it seems to hold a secret leaves the queue for good (`REFUSED` in `src/background/queue.js`). The plain text version has no scripts and might pass. Sending that instead keeps the words and loses the layout. The question is what Nogon's filter is meant to protect.
- **json-scripts** · `src/background/slim.js` keeps `application/json` scripts until a page is too large. On sites built with Next.js and similar tools they hold the whole page state, often hundreds of kilobytes and sometimes keys, so uploads grow and more pages end in a 422. Look up in Nogon's source whether it reads them. If not, drop them at the first level.
- **queue-follows-server** · Waiting pages go to whichever server is connected next. That is right for a second address of the same Nogon. After connecting to a different Nogon, pages meant for one archive land in the other. A question in the form would settle it.
- **reader-mode** · Pages read only in Reader Mode are never saved, because extensions can't run there. A design like the one for PDFs would fetch the article once more in the background (`cache: 'force-cache'`). That is a second exception to "no requests to anyone but the user's server" and has to be explained in the README. Needs Firefox.
- **tabs-open-at-install** · Tabs that were open when Madeleine was installed have no content script until they are reloaded, and right after the installation that is every tab. `scripting.executeScript` on `runtime.onInstalled` would fix it and needs the `scripting` permission. Counting the viewing time and the canonical address start in the middle of a page then.
- **pause** · There is only a permanent switch, and rules that live in Nogon and apply everywhere. "Pause for an hour" and "pause this site until Firefox restarts" would fill the gap. Needs a list in `storage.session` that `whyNot()` and the content script both respect. Three reviewers asked for it.
- **undo-discard** · Discarding one waiting page removes it at once, while "Discard all" asks first. A short undo fits better than a question per row and means keeping the page a little longer.
- **queue-limit** · Beyond 5,000 pages or 500 MB the oldest waiting pages are dropped, and the popup says so only afterwards. Show the limit in the settings ("120 of 500 MB"), warn before it is reached, and decide whether to stop saving instead of dropping.
- **revoked-access** · When access to websites is taken back in Firefox, content scripts that are already running may go on reporting pages. Check what Firefox does before choosing a fix. By reading, needs Firefox.
- **rules-overwrite** · `changeRules()` reads all rules and writes the whole list back, so two browsers that change rules at the same moment overwrite each other. Needs support from Nogon or a check before writing. By reading.
- **server-address-trust** · `openNogon()` opens the `base_url` that the server reports. Decide which addresses are acceptable. By reading.
- **large-pdf** · A PDF above the upload limit is reported once and not kept. When the limit rises, it has to be saved by hand again.
- **canonical-with-query** · An address of the front page as the canonical address is ignored only when it has no query. `/?x=1` on every article is believed. Some systems use such addresses as real permanent links, so collect examples of both before changing it. By reading.
- **pages-beside-nogon** · Every page on Nogon's own host and port counts as Nogon and is never saved (`isNogon` in `src/background/server.js`). That mirrors Nogon's own rule. Behind a reverse proxy, a blog under the same name is left out too.
- **form-state** · What a visitor typed or selected is not part of a stored page. Capturing it would also capture sensitive input. Leaving it out is probably right and should be a written decision.
- **new-version-without-new-text** · A page counts as changed only when its title or text changes. New links or pictures alone never make a new version. Hashing the whole page would react to invisible noise, so this needs a chosen set of attributes.

## Bugs and reliability

- **pdf-title** · A PDF that arrives slowly may be stored with its address as the title. `pdfShown` reads the tab one second after the address changes, and `takePdf` uses the title of that moment. While the title is the address, wait up to ten seconds for another one, then use the file's name. Test with a PDF whose first bytes arrive at once and the rest three seconds later. Needs Firefox.
- **saved-in-a-moment** · The popup says "This page will be saved in a moment" even with a delay of 30 or 60 seconds, and for pages whose address keeps changing, which are saved only when asked. Send the due time along with the `open` message and say "in 20 s".
- **pdf-map-in-memory** · Which tabs show a PDF is kept in memory between the response headers and the tab update (`pdfs` in `src/background/main.js`). If Firefox stops the background in between, the PDF is missed. Keep it in `storage.session`. By reading.
- **pdf-detection** · Only a 200 answer with a PDF type is recognised. Add fixtures for 206 and for odd types before widening it, and make sure that downloads are not captured.
- **text-limit-in-bytes** · The plain text version is cut at 4,000,000 characters, not bytes, so text in other scripts can still exceed 5 MiB. Decide between cutting further and failing, and test with multibyte text.
- **connect-write-order** · `saveServer(null)` and `saveServer(info)` start one after the other without waiting during a connection. Memory ends up right. That the storage does too is not proven. By reading.
- **stuck-code-after-recovery** · After trouble ends, the link state `unknown` keeps the old code and detail until the next page gets through (`#check` in `src/background/queue.js`), so the popup names trouble that is over for a few seconds. Low priority.
- **store-add-result** · `store.add()` returns a size even when `wanted()` stopped the write. No caller is affected today. Return 0.
- **status-size** · The size in the settings counts waiting pages only, not the ones being sent or searches. Count everything or say what is counted.
- **short-retries** · Firefox may round very short alarms up, so a retry can come later than the popup says. Measure it, then correct the countdown or the README. By reading, needs Firefox.
- **search-results** · Results opened from the context menu are not noticed, the list of search engines is short, and only one advertising host is left out (`src/content/search.js`). Add a fixture per engine.
- **proxy-errors** · `codeFor()` knows the common Firefox network errors, not every proxy variant. Collect real error strings as fixtures.

## Performance

- **capture-cost** · At every click on a link with something new, the page is walked for web components, serialised and copied, on its own thread, while it starts to navigate (`take`, `html` and `shadowRoots` in `src/content/page.js`). Three reviewers suspect a visible delay on very large pages and nobody has measured it. First let `scripts/real-pages.mjs` time `take()` and print the slowest pages. Only then consider waiting for an idle moment on expensive pages.
- **capture-memory** · The original page, the parsed copy, the slimmed copy, the encoded request and the compressed bytes exist at the same time for a while. Measure with a 20 MB page before changing anything.
- **probe-burst** · Connecting to a pasted address tries many schemes, ports and paths at once. Stop the rest as soon as one answers with certainty, to be kind to small servers.
- **batch-upload** · Nogon has `/api/batch`, Madeleine sends one page per request. Batching would drain a long queue faster and changes progress, failures and order. A project of its own.

Looked at and fine as it is: the once-a-second redraw of popup and settings writes to the page only when something changed, and the status, sorting and listener work per request takes a few milliseconds at most.

## Interface

- **popup-height** · With trouble, a full queue and "Label and rules" open, the popup may exceed 600 px, and the footer ends up below the fold. The existing test covers one state. Needs Firefox.
- **one-name-for-retry** · The popup says "Try now" where the settings say "Send now", for the same action. Use "Try now" in both.
- **other-address-names** · Every additional address field is called "Other address", so a screen reader can't tell them apart. Number them and name the address on the remove button. Existing browser tests pin the current wording.
- **zero-seconds** · "Next try in 0 s" can appear. Say "now" (`duration` in `src/lib/format.js`). In the same place, one byte reads "1 bytes".
- **reason-in-recent** · Recent pages say "not saved" without the reason. Add it as a tooltip and an accessible description.
- **waiting-page-rows** · In the settings, a waiting page can't be opened before deciding about it, only the first 50 are listed, and there is no search or grouping by site. Start with opening a page and "Show more".
- **first-success** · After connecting, say what happens next: "Browse as usual. Pages you look at are saved."
- **rules-from-settings** · Nothing in the settings leads to the rules in Nogon. The address logic of `openNogon()` would have to move from the popup to `src/ui/`.
- **default-label-hint** · In the popup, the default label looks like a placeholder. Say that it is used when the field stays empty.
- **save-failure-words** · When an action in the popup fails unexpectedly, only the toolbar button shows a cross. Catch it in the popup and say what happened. `browser.action.openPopup()` after a failed shortcut works only during user input in a normal Firefox.
- **readme-picture** · `docs/popup.png` has to be made again with `media-sources/popup.mjs` in a real Firefox once the popup changes are merged.

## Features

- **save-all-tabs** · A button that saves every open tab, one after the other, for people who move over from Nogon's own extension.
- **context-menu** · "Save this page to Nogon" and "Never save this site" in the right-click menu. Needs the `menus` permission, which Firefox grants without asking.
- **saved-today** · One quiet line in the settings, such as "12 pages today". It answers whether a silent tool is working.
- **diagnostics** · Copy link state, versions and queue counts for a bug report, without the token and the extra headers.
- **search-from-popup** · A search field, and "Open this page in Nogon". Look up both addresses in Nogon's source first.
- **more-documents** · Files such as `.csv`, `.js` and feeds are not saved. Treating all `text/*` like plain text is a small change in `src/content/page.js`.
- **translation** · All text is English in the code. `browser.i18n` means about 150 strings and rebuilding the sentences that `errors.js` and `page-state.js` put together.
- **test-page** · A local page that lets somebody try saving before real pages are sent.
- **whats-new** · One line in the settings after an update.
- **agent-instructions** · `CLAUDE.md` names `subscribe_pr_activity` and `send_later`, tools that only some agent programs have. Describe the goal instead.

Smaller ideas: group a long queue by site and discard a group with its count; say "Sending 12 pages held since Tuesday" after a long outage; show when a page was first seen, saved and changed; a sharper toolbar icon for dense toolbars; settings export without the token; a preview of the text that will be stored; example rules for banks and webmail that somebody can copy; a policy per website, such as asking first; a note in the README that Firefox stores the access token unencrypted.

## Checked, not a problem

- **Passwords in addresses.** One reviewer suspected that `https://name:password@…` reaches Nogon through `src/content/address.js`. That function gets `location.href`, which carries no password in Firefox, and `test/browser/saving.test.js` opens such a page and such a PDF and finds both stored without it.
- **Two `<html>` elements around pages with web components.** What Nogon gets is one whole document. #19 adds the test.
- **The queue.** 4,000 seeds of the random run and all focused tests pass. No reviewer found a lost page.
- **Contrast.** Text is at least 5.5:1 in both appearances, borders of controls at least 3.7:1.
