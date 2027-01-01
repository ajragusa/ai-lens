# AI Lens privacy policy

Copyright Andrew Ragusa 2027.

This policy describes how the AI Lens Chrome extension handles user data. AI Lens scores passages on an `http` or `https` page. The extension does not run a vendor scoring service of its own. The developer of AI Lens does not receive page text, tokens, or timing data.

The Chrome Web Store Privacy policy field should point at this page. After this file is on `main`, a public URL is:

`https://github.com/ajragusa/ai-lens/blob/main/docs/privacy.md`

## Single purpose

AI Lens has one purpose: score the passages on the page the user has open. Your LLM, Custom Scorer, and ProseGuard (local) are scoring backends for that purpose. Manual, Automatic, and Off choose when that scoring runs.

## Data the extension handles

AI Lens handles these kinds of user data:

- **Website content.** Visible passage text on the open page. Hidden blocks, `display: none` elements, and password fields are not collected for scoring.
- **Web browsing activity.** Scoring needs the open `http` or `https` tab. Automatic scoring reads a visible page as the user views it, including passages that appear later.
- **Authentication information.** An optional bearer token for Your LLM or Custom Scorer, and optional headers for the timing collector.
- **Settings.** Mode, scan setting, score URLs, model name, ProseGuard genre and sensitivity, collector URL, and collector headers. These stay in `chrome.storage.local` in the browser.

The extension does not collect a user account, payment data, or a browsing history file. It does not use cookies for advertising. It does not sell user data.

## Page text

On a scan, the content script reads visible passage text from the page. That text is used only to produce a score and to draw marks on that page. A failed score stays `unavailable`. It is not treated as a human score of 0.

**ProseGuard (local)** is the default mode, and **Manual** is the default scan. Page text is read for scoring when the user presses **Score this page**. Manual uses temporary access to the open tab.

## ProseGuard (local)

**ProseGuard (local)** is the default. It scores passage text in the extension service worker with the bundled ProseGuard-ML engine. That mode needs no score URL and no token. Passage text stays in the browser. It is not sent to the developer or to a score server. A fresh install can score with no saved URL.

The optional timing collector, described below, can still send timing spans and the score host in this mode. Those spans do not include the passage.

## Your LLM and Custom Scorer

**Your LLM** and **Custom Scorer** send passage text to the URL the user saves for that mode. The user chooses that URL. It may be a program on the same computer or a host the user runs. The extension POSTs the passages to that URL and reads the score reply.

The developer does not operate that URL and does not receive the passages. The person or service that runs the saved URL receives the passage text and must handle it under its own practices.

A remote score URL must be `https://`. `http://` is allowed only for `localhost` or `127.0.0.1`. A remote `http://` score URL is refused, and that score stays `unavailable`. Documented local defaults use HTTP on the same computer, such as `http://127.0.0.1:8080/v1/chat/completions` and `http://127.0.0.1:8787/score`.

## Authorization token

When a token is set, AI Lens stores it in `chrome.storage.local`. The page does not receive the token. The extension sends it only as an `Authorization: Bearer` header, and only to the saved score URL for the mode that uses that token. The token is not placed in the URL.

Each of Your LLM and Custom Scorer keeps its own URL, model name, and token. Switching modes does not clear the other mode's saved fields. **Off** stops scoring and keeps the saved URL and token.

## Automatic scans

**Automatic** asks Chrome for optional host access to `http://*/*` and `https://*/*`. If that access is granted, Automatic scores a visible page without a click on **Score this page**. If the access is denied, the scan setting stays **Manual**. A hidden tab waits until the user opens it. The same passage text is not sent twice. A tab sends at most 48 passages a minute, and the extension sends at most 120 a minute across every tab. Past that, extra passages stay unmarked.

In Automatic mode:

- The extension reads page text on pages the user views.
- **ProseGuard (local)** still keeps that text in the browser.
- **Your LLM** and **Custom Scorer** send that text to the saved URL once a URL is saved.

**Off** clears the marks and sends nothing.

## Optional timing collector

**Trace collector** is under **Advanced**. It is off until the user saves a collector URL. When it is set, a scan POSTs OpenTelemetry timing spans to that URL. The spans cover the page scan and the score request.

The collector receives timing and request metadata. That includes span names, durations, passage counts, mode, result kind, HTTP status, the score host (`server.address`), and the score path (`http.route`). Passage text, prompts, and the bearer token are dropped before export. Collector headers the user types go only to that collector URL.

Leave the collector field empty to export nothing. A remote collector URL must be `https://`. `http://` is allowed only for `localhost` or `127.0.0.1`. A remote `http://` collector URL is refused and exports nothing. The documented example is `http://127.0.0.1:4318` on the same computer.

## Who receives data

| Data | Who receives it |
| --- | --- |
| Passage text in ProseGuard (local) | Stays in the browser |
| Passage text in Your LLM or Custom Scorer | The score URL the user saved |
| Bearer token | The saved score URL, as an `Authorization` header only |
| Timing spans and collector headers | The collector URL the user saved, only when that URL is set |
| Settings, URLs, and tokens at rest | `chrome.storage.local` in the user's Chrome profile |

AI Lens does not send this data to the developer. The user chooses any remote recipient by saving that URL.

## Retention

Scores and marks last for the current page view. Settings, URLs, tokens, and collector fields stay in `chrome.storage.local` until the user changes them or removes the extension. Removing the extension deletes that local storage. Data already sent to a score URL or a collector URL is kept according to the operator of that URL.

## Limited Use

The use of information received from Google APIs will adhere to the Chrome Web Store User Data Policy, including the Limited Use requirements.

AI Lens uses website content and related browsing activity only to score the page the user has open and to show those scores. It does not use that data for ads, credit decisions, or sale to data brokers.

## Contact

Security reports that include a token, a scored passage, or access to a scorer belong in a private report to the maintainer, as described in [SECURITY.md](../SECURITY.md). Do not paste live tokens or page text into a public issue.

This policy describes the unpacked AI Lens extension. A store listing, when one exists, must keep this policy current if the data practices change.
