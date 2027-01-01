# Chrome Web Store listing copy

Copyright Andrew Ragusa 2027.

This file is listing copy for the Chrome Web Store dashboard. It does not submit the extension. The release workflow still publishes a GitHub zip only. The store Privacy policy field should point at [docs/privacy.md](privacy.md). After that file is on `main`, a public URL is `https://github.com/ajragusa/ai-lens/blob/main/docs/privacy.md`.

Reviewer steps are in [Test instructions](#test-instructions).

## Short description

Score the open page locally with ProseGuard, or with a model you run.

Character count: 69. The Chrome Web Store short description limit is 132. The manifest `description` is a separate 86-character string: `Score the page you have open with your own model endpoint, or locally with ProseGuard.`

## Single-purpose statement

AI Lens scores the passages on the page the user has open. Your LLM, Custom Scorer, and ProseGuard (local) are scoring backends for that one purpose. Manual, Automatic, and Off choose when scoring runs. The optional timing collector records scan timing only.

## Long description

AI Lens scores the passages on the page you have open. It marks each scored passage and shows a page badge from the scores it received.

Three modes do that scoring:

- **ProseGuard (local)** scores in the browser with the bundled ProseGuard-ML engine. It needs no server. Passage text stays in the browser.
- **Your LLM** sends passage text to a chat-completions URL you run, such as llama.cpp, Ollama, or another OpenAI-compatible server.
- **Custom Scorer** sends passage text to a program you run. The scorer in this repository is one such program.

The extension does not call a vendor API on its own. You choose the mode. Fresh installs start on Your LLM and Manual. Your LLM and Custom Scorer need a reachable model URL before they can score. ProseGuard (local) scores with no URL.

**What the extension reads and sends**

- AI Lens reads visible passage text on the `http` or `https` page you have open. Hidden text and password fields are not scored.
- **Manual** is the default. Nothing is sent until you press **Score this page**.
- **Automatic** reads a visible page as you view it, including passages that appear later. A hidden tab waits until you open it.
- Your LLM and Custom Scorer send that page text to the URL you save. The optional bearer token goes only as an `Authorization` header to that URL.
- ProseGuard (local) keeps passage text in the browser.
- The optional Trace collector under Advanced is off until you save a collector URL. When it is set, a scan sends timing spans and the score host. Passage text and the token stay out of that export.

A failed score stays unmarked. It is not shown as a human score of 0. Passages under 30 words stay unmarked.

**Accuracy**

These scores are detector output, not proof that a passage was written by a person or by a model. A vendor ROC-AUC is not a measurement of this extension.

ProseGuard-ML is a small local engine. On the labeled human fixture set in this repository, scored with genre General and sensitivity Balanced, 11 of 25 scored human passages had `ai` above 0.50, and 4 of 25 had `ai` at or above 0.70. Short human passages, including ones of about 50 to 70 words, can be marked as AI. Longer passages did better on that set. Treat ProseGuard as a fast private first pass.

Your LLM, GGUF curvature, Mesmer, and Smaug have no recorded scores on that labeled set in this repository. Their results depend on the model you run.

The privacy policy is [docs/privacy.md](privacy.md).

## Permission justifications

### `storage`

Saves the mode, scan setting, score URLs, model name, bearer tokens, ProseGuard genre and sensitivity, and the optional collector URL and headers in `chrome.storage.local`. The page does not receive those values.

### `activeTab`

Lets the popup act on the tab the user is viewing when they press **Score this page**. Scoring starts from that gesture in Manual mode.

### `scripting`

Injects the packaged content scripts and overlay stylesheet when a page needs them, so AI Lens can read visible passages and draw marks. The scripts are in the extension package.

### Host permission `http://*/*`

Lets the content script run on `http` pages the user opens, including Automatic scoring of a visible page. Also lets the service worker POST to a user-saved `http` score URL or collector URL, including the documented localhost defaults.

### Host permission `https://*/*`

Lets the content script run on `https` pages the user opens, including Automatic scoring of a visible page. Also lets the service worker POST to a user-saved `https` score URL or collector URL.

Broad host access is required because the user can open any `http` or `https` page, choose Automatic scoring, and save a score URL or collector URL on any host. Default scan mode is Manual.

## Privacy practices notes

These notes match [docs/privacy.md](privacy.md). They are for the dashboard Privacy practices tab.

- Website content: yes. Visible page passages are read to score the page.
- Web browsing activity: yes. Scoring uses the open tab. Automatic reads pages as they are viewed.
- Authentication information: yes. Optional bearer token and optional collector headers.
- User data is used only to score the open page and to show those scores.
- Your LLM and Custom Scorer transfer passage text to the URL the user saved.
- The optional collector, when set, transfers timing spans and the score host to the URL the user saved.
- The developer does not receive this data.
- Limited Use: certify the Limited Use statement in [docs/privacy.md](privacy.md).

## Test instructions

No store account credentials are required. The extension has no login.

Chrome 103 or later is required.

### Load the unpacked extension

1. Open `chrome://extensions`.
2. Turn on Developer mode.
3. Choose **Load unpacked** and select the directory that contains `manifest.json`.
4. Open an `http` or `https` page with several visible paragraphs of more than a few words. `chrome://` pages cannot be scored.
5. Open the AI Lens popup.

Fresh settings are **Your LLM** and **Manual**. **Score this page** with an empty URL stays unavailable. That empty-URL result is expected.

### ProseGuard scores with no server

1. In the popup, choose **ProseGuard (local)**.
2. Leave Genre on **General / essays** and Sensitivity on **Balanced**.
3. Leave **When to score** on **Manual**.
4. Leave **Trace collector** empty.
5. Press **Score this page**.

The page should mark scored passages and show a corner badge, or show **not enough to score** when the page has no passage long enough. No score server is required. A network collector is not required. Passage text stays in the browser.

ProseGuard can mark short human passages as AI. That is a known limit of the local engine, not a failed install.

### Your LLM needs a reachable model

1. Start a chat model the reviewer can reach. [docs/deployment.md](deployment.md) covers llama.cpp's server, Ollama, and any OpenAI-compatible chat-completions URL.
2. In the popup, choose **Your LLM**.
3. Save that server's chat-completions URL. Fill in **Model** only when the server requires a name.
4. Save a bearer token only when that server requires one.
5. Leave **When to score** on **Manual**.
6. Press **Score this page** on an `http` or `https` article.

The extension sends the page passages to that URL and marks the replies. If the URL is empty or the model is not reachable, the score stays unavailable.

### Custom Scorer needs a reachable model

1. Start a scorer the reviewer can reach. This repository's `scorer/` process is documented in [docs/deployment.md](deployment.md). It listens on `127.0.0.1:8787` unless `SCORER_HOST` and `SCORER_PORT` say otherwise. `SCORER_TOKEN` is required for `POST /score`.
2. In the popup, choose **Custom Scorer**.
3. Save that program's score URL, for example `http://127.0.0.1:8787/score`.
4. Save the same bearer token the scorer expects.
5. Leave **When to score** on **Manual**.
6. Press **Score this page**.

If the scorer is not running, the score stays unavailable. ProseGuard (local) remains the path that scores with no server.

### Optional checks

- **Automatic** scores a visible page without pressing **Score this page**. Your LLM and Custom Scorer do that only after a URL is saved.
- **Off** clears the marks and sends nothing.
- An empty Trace collector exports nothing. A saved collector URL receives timing spans only.
