# AI Lens privacy policy

**Effective date:** 2027-01-01  
**Publisher:** Andrew Ragusa

This policy describes how the AI Lens Chrome extension handles user data. AI Lens scores passages on an `http` or `https` page to estimate whether the text is human-written or machine-written. The developer of AI Lens runs no server for the extension and receives no data from it.

## Single purpose

AI Lens has one purpose: score the passages on the page the user has open. Your LLM, Custom Scorer, and ProseGuard (local) are scoring backends for that purpose. Manual, Automatic, and Off choose when that scoring runs.

## Data the extension handles

AI Lens handles these kinds of user data:

- **Website content.** Passage text read from the page being scored.
- **Web browsing activity.** Scoring uses the open `http` or `https` tab. The extension checks that the tab's address is an `http` or `https` page. Automatic scoring reads a visible page as the user views it, including passages that appear later.
- **Authentication information.** An optional bearer token for Your LLM or Custom Scorer, and optional headers for the timing collector.
- **Settings.** Mode, scan setting, score URLs, model name, ProseGuard genre and sensitivity, and collector URL. These stay in `chrome.storage.local` in the browser.

The extension has no user account, payments, advertising, or analytics. It does not keep a browsing history, set cookies, or sell user data.

## Page text

On a scan, the content script reads text from paragraphs, quotations, list items, and other text blocks on the page. On pages that use X (Twitter) post markup, it reads the text of those posts. It skips hidden blocks, form fields (including password fields), editable regions marked `contenteditable="true"`, buttons, navigation, headers, footers, sidebars, tables, and code blocks.

Any other text shown on the page can be read, including private messages or account details displayed as page text. The extension uses that text only to produce a score and to draw marks on that page. A failed score stays `unavailable`. It is not treated as a human score of 0.

## ProseGuard (local)

**ProseGuard (local)** is the default for a new install. An install that saved a score URL, token, or model name in an older version without a mode setting opens in Your LLM.

ProseGuard (local) scores passage text in the extension service worker with the bundled ProseGuard-ML engine. That mode needs no score URL and no token. Passage text stays in the browser and is not sent to any server.

If the user has set up the optional timing collector described below, this mode still sends timing spans. Those spans contain no passage text and no score host or path.

## Your LLM and Custom Scorer

**Your LLM** and **Custom Scorer** send passage text to the URL the user saves for that mode. The popup says so next to the URL field. The extension's service worker POSTs the passages to that URL and reads the score reply.

- **Your LLM** sends the passages inside a chat-completions request, with a fixed scoring instruction, fixed request settings, and the model name if the user entered one.
- **Custom Scorer** sends the passages as a JSON list, or as a single text field.
- Each request carries a `traceparent` header with randomly generated trace and span identifiers, even when no collector is set. If a collector is set, those identifiers match the spans it receives.
- The request does not include the address of the page being scored.
- The same text can be sent more than once: when a request for several passages fails and the extension retries them one at a time, when a chat server rejects optional request fields, or when shorter passages are scored together as a group.

The operator of the saved URL controls what happens to the text after it arrives, including whether it is stored, logged, used for training, or shared. That operator's own privacy terms apply. The developer does not operate that URL and cannot see, retrieve, or delete what it receives. As with any web request, the server also sees the user's IP address and standard browser request headers.

## Manual, Automatic, and Off

**Manual** is the default. The extension reads the open page only when the user presses **Score this page**. It uses temporary access to that tab. Pressing the button again scores the same passages again.

**Automatic** asks Chrome for optional access to all `http` and `https` sites. If access is granted, the extension reads and scores a visible page without a click, including passages that appear later. If access is denied, the scan setting is Manual. A hidden tab waits until the user views it. In Your LLM and Custom Scorer, Automatic starts only after a valid URL is saved.

Within one page view, Automatic does not resend a passage it has already scored. It retries passages whose score failed or was rate limited, and it scores a page again after the user changes a scoring setting. In both Manual and Automatic, a tab sends at most 48 passages a minute, and the extension sends at most 120 a minute across every tab. Extra passages stay unmarked.

Leaving Automatic stops automatic scanning. The site access granted in Chrome stays granted until the user removes it in Chrome's extension settings.

**Off** clears the marks and starts no new scans. A request already in progress may still finish. Saved settings, URLs, and tokens are kept.

## Bearer token and collector headers

The optional bearer token and the optional collector headers are stored in `chrome.storage.local` in the user's Chrome profile. The extension adds no encryption of its own to that storage and does not use Chrome sync storage. The content script that runs in web pages does not read them.

- **Bearer token.** The extension sends it only as an `Authorization: Bearer` header on score requests to the URL saved for the same mode. It is never put in the URL, the request body, or timing spans. Your LLM and Custom Scorer each keep their own URL and token. Switching modes keeps the other mode's saved fields.
- **Collector headers.** The user enters them as comma-separated `key=value` pairs. The extension sends each pair as an HTTP header on requests to the saved collector URL only.

## Optional timing collector

**Trace collector** is under **Advanced**. It is off until the user saves a collector URL. When it is set, each scan POSTs OpenTelemetry spans to the `/v1/traces` path at that URL. The operator of that URL controls the spans it receives.

Every export is labeled with the service and scope name `ai-lens`. Each span has a name, a kind, random trace and span identifiers, the parent span identifier when there is one, and start and end timestamps. Span names are `page.score`, `extract`, `select`, `group`, `score`, `paint`, `score-passages`, `score-text`, `storage.read`, `proseguard.analyze`, and `http.post`.

Spans can carry these attributes:

| Attribute | Meaning | Modes |
| --- | --- | --- |
| `passage_count` | Number of passages in that step | All |
| `group_count` | Number of passage groups | All |
| `force` | Whether the user started the scan | All |
| `mode` | The scoring mode | All |
| `result` | Outcome of the step, such as `score`, `reason`, `unavailable`, `mixed`, `fallback`, `no endpoint`, or `off` | All |
| `genre` | The selected ProseGuard genre, as a number | ProseGuard (local) |
| `sensitivity` | The selected ProseGuard sensitivity, as a number | ProseGuard (local) |
| `bulk` | Whether the request held several passages | Your LLM, Custom Scorer |
| `server.address` | Host and port of the saved score URL | Your LLM, Custom Scorer |
| `http.route` | First 80 characters of the path of the saved score URL | Your LLM, Custom Scorer |
| `http.status_code` | HTTP status returned by the score server | Your LLM, Custom Scorer |

The query string of the score URL is left out. Anything placed in the path of that URL is included in `http.route`. Spans do not contain passage text, prompts, score values, the address of the page being scored, or the bearer token. Timestamps show the collector when scans happened.

Clear the collector field to stop exporting.

## HTTPS requirement

Score URLs and collector URLs must use `https://`. Unencrypted `http://` is allowed only for `localhost` and `127.0.0.1`, for a server on the same computer. Any other `http://` URL is refused and is not saved. A refused score URL produces an `unavailable` score, and a refused collector URL receives nothing. When a valid URL is saved, the extension asks Chrome for access to that host.

## Who receives data

| Data | Who receives it |
| --- | --- |
| Passage text in ProseGuard (local) | Stays in the browser |
| Passage text in Your LLM or Custom Scorer | The score URL the user saved |
| Bearer token | The saved score URL, as an `Authorization` header only |
| Timing spans and collector headers | The collector URL the user saved, only when that URL is set |
| Settings, URLs, and tokens at rest | `chrome.storage.local` in the user's Chrome profile |

**The developer receives nothing.** The extension contains no developer-operated server address and no built-in score or collector URL. Its only network requests go to the score URL and the collector URL the user saves.

## Retention and deletion

- **Page text and scores.** The extension holds them in memory for the current page view and does not write them to storage. They are discarded when the page is closed, reloaded, or left, and when the user changes a scoring setting or turns AI Lens off. In Manual, that clearing reaches only tabs where AI Lens still has site access.
- **Rate-limit counters.** The service worker holds timestamps per tab in memory to enforce the one-minute limits. They are discarded when Chrome stops the service worker.
- **Settings, URLs, tokens, and collector fields.** These stay in `chrome.storage.local` until the user changes them or removes the extension. To delete a URL, model name, token, or collector field, clear that field in the popup. Removing the extension deletes all of its local storage. If an older version of AI Lens saved a token or URL under its earlier storage keys, removing the extension deletes those copies.
- **Data sent to a server.** Data already sent to a score URL or a collector URL is kept for as long as that server's operator decides. Ask that operator to delete it.

The developer holds no user data from the extension, so there is nothing for the developer to delete.

## Limited Use

The use of information received by AI Lens will adhere to the [Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq), including the [Limited Use requirements](https://developer.chrome.com/docs/webstore/program-policies/limited-use).

AI Lens uses website content and related browsing activity only to provide its scoring feature. The developer does not sell user data, use it for advertising, or use it to determine creditworthiness or for lending.

## Changes to this policy

If the way AI Lens handles data changes, this policy and its effective date will be updated.

## Contact

Questions about this policy can be sent to Andrew Ragusa at **[PLACEHOLDER: add a contact email address before publishing]**.

For a security report that includes a token, a scored passage, or access to a scorer, follow [SECURITY.md](../SECURITY.md). Do not paste live tokens or page text into a public issue.
