# Changelog

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## 0.2.0 - 2026-12-28

The first version signed by Mozilla. Firefox keeps it when it closes.

### Added

- New versions install themselves. Firefox looks for them on GitHub once a day.
- Any number of addresses for the same Nogon, for example one at home and one in a Tailscale network. The settings say which of them work.
- Saves pages at addresses other than the one in Nogon's `server.base_url`, which Nogon refuses since version 0.23. This needs another permission, `webRequestBlocking`. Firefox doesn't ask about it.
- If Nogon's own pages can't be opened where you are, "Open Nogon" says why.

### Changed

- After a change of network, the next page takes 0.3 seconds longer than usual instead of 17.
- The second address from version 0.1.0 is now listed under "Other addresses".

### Fixed

- The token could reach a server that isn't Nogon, if one answered at your address while Nogon couldn't be found and you opened the popup on a page that a rule keeps out.
- "Try now" and saving a page by hand could take up to 15 seconds although Nogon had just come within reach again.
- The shortcut could save the wrong page if you switched to another tab right after pressing it. In a new tab whose website hadn't answered yet, it did nothing.
- The popup forgot the label of a page as soon as that page was saved a second time. Nogon still had it.
- When Nogon answered but no page got through, for example because of a VPN or proxy, the popup called Nogon unreachable. Now it says what's wrong.

## 0.1.0

First version, never published.

### Added

- Saves visited pages and PDFs to a Nogon server, and again when they've changed, but not more often than once a minute.
- Keeps every page in Firefox until Nogon has confirmed it, and retries with growing pauses.
- Popup with the state of the page in front, upload progress, waiting pages and the reason for trouble.
- Settings with a connection check that finds scheme and port, a second address and extra headers.
- Labels, and rules for pages and websites that are never saved.
- Sends pages over the server's limit without pictures or as plain text.
- Tells Nogon which search results were opened.
