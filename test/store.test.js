"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const {
  allowedRemoteUrl,
  originPattern,
  readSettings,
  activeFields,
  autoEnabled,
  bindPopup,
  SCAN_HELP,
} = require("../src/popup.js");
const { scoreText, scoreTexts } = require("../src/client.js");
const { collectorUrl } = require("../src/trace.js");
const { handleScoreText, handleScoreTexts, listen, syncPageAccess, flushTraces } = require("../src/background.js");
const pg = require("../src/proseguard.js");

const PASSAGE =
  "The council met on Tuesday to discuss the budget. " +
  "Several residents spoke about road repairs and the library hours. " +
  "After a long debate the council voted to postpone the decision until next week. " +
  "The mayor said the town would publish the revised proposal on Friday morning. " +
  "Everyone agreed the meeting had covered more ground than expected.";

function popupDom() {
  const html = fs.readFileSync(path.join(__dirname, "..", "src", "popup.html"), "utf8");
  return new JSDOM(html);
}

function memoryChrome(stored) {
  return {
    storage: {
      local: {
        get(_keys, callback) { callback({ ...stored }); },
        set(values, callback) {
          Object.assign(stored, values);
          if (callback) callback();
        },
      },
    },
  };
}

function choose(document, window, name, value) {
  const radio = document.querySelector('input[name="' + name + '"][value="' + value + '"]');
  radio.checked = true;
  radio.dispatchEvent(new window.Event("change", { bubbles: true }));
}

test("the manifest keeps activeTab for Manual and optional hosts for Automatic", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "manifest.json"), "utf8"));
  assert.deepEqual(manifest.permissions, ["storage", "activeTab", "scripting"]);
  assert.equal(Object.hasOwn(manifest, "host_permissions"), false);
  assert.equal(Object.hasOwn(manifest, "content_scripts"), false);
  assert.deepEqual(manifest.optional_host_permissions, ["http://*/*", "https://*/*"]);
  assert.equal(manifest.permissions.includes("tabs"), false);
});

test("https and localhost http are allowed, and a remote http URL is refused", () => {
  assert.equal(allowedRemoteUrl("https://models.example/v1/chat/completions"), "https://models.example/v1/chat/completions");
  assert.equal(allowedRemoteUrl("http://127.0.0.1:8080/v1/chat/completions"), "http://127.0.0.1:8080/v1/chat/completions");
  assert.equal(allowedRemoteUrl("http://localhost:11434/v1/chat/completions"), "http://localhost:11434/v1/chat/completions");
  assert.equal(allowedRemoteUrl("http://LOCALHOST:4318"), "http://LOCALHOST:4318");
  assert.equal(allowedRemoteUrl("http://models.example/v1/chat/completions"), "");
  assert.equal(allowedRemoteUrl("http://192.168.1.8:8787/score"), "");
  assert.equal(allowedRemoteUrl("http://[::1]:8787/score"), "");
  assert.equal(allowedRemoteUrl("ftp://127.0.0.1/score"), "");
  assert.equal(allowedRemoteUrl(""), "");
  assert.equal(originPattern("https://models.example/score"), "https://models.example/*");
  assert.equal(originPattern("http://127.0.0.1:8787/score"), "http://127.0.0.1/*");
  assert.equal(originPattern("http://models.example/score"), "");
  assert.equal(collectorUrl("https://collector.example"), "https://collector.example/v1/traces");
  assert.equal(collectorUrl("http://127.0.0.1:4318/"), "http://127.0.0.1:4318/v1/traces");
  assert.equal(collectorUrl("http://localhost:4318"), "http://localhost:4318/v1/traces");
  assert.equal(collectorUrl("http://collector.example:4318"), "");
  assert.equal(collectorUrl("http://10.0.0.4:4318"), "");
});

test("a fresh install defaults to ProseGuard and Manual", () => {
  const settings = readSettings({});
  assert.equal(settings.mode, "proseguard");
  assert.equal(settings.scanMode, "manual");
  assert.equal(activeFields(settings).endpoint, "");
  assert.equal(autoEnabled({}), false);
  assert.equal(autoEnabled({ scanMode: "automatic" }), true);
  const html = fs.readFileSync(path.join(__dirname, "..", "src", "popup.html"), "utf8");
  const dom = new JSDOM(html);
  assert.equal(dom.window.document.querySelector('input[name="mode"][value="proseguard"]').checked, true);
  assert.equal(dom.window.document.querySelector('input[name="scan"][value="manual"]').checked, true);
  assert.equal(dom.window.document.getElementById("endpoint-fields").hidden, true);
  assert.equal(dom.window.document.getElementById("pg-fields").hidden, false);
});

test("a fresh worker scores with no saved URL", async () => {
  const previous = globalThis.ProseGuardWasm;
  globalThis.ProseGuardWasm = {
    async initWasmEngine() {},
    analyzeArticle() {
      return { aiPct: 18, confidencePct: 80, verdict: "human_written" };
    },
  };
  const neverFetch = async () => {
    throw new Error("network must not be used");
  };
  try {
    const one = await handleScoreText(PASSAGE, memoryChrome({}), neverFetch);
    assert.equal(one.result.kind, "score");
    assert.equal(one.result.ai, 0.18);
    const many = await handleScoreTexts([PASSAGE], memoryChrome({}), neverFetch);
    assert.equal(many.results[0].kind, "score");
    assert.equal(many.results[0].ai, 0.18);
    const local = await pg.scoreText(PASSAGE, {});
    assert.equal(local.kind, "score");
  } finally {
    globalThis.ProseGuardWasm = previous;
  }
});

test("a remote http score URL stays unavailable and is not fetched", async () => {
  let fetched = 0;
  const fetchImpl = async () => {
    fetched += 1;
    return { status: 200, text: async () => JSON.stringify({ ai: 0.2 }) };
  };
  const one = await scoreText("http://models.example/score", "secret-token", PASSAGE, fetchImpl, "", "scorer");
  assert.equal(one.kind, "unavailable");
  assert.equal(one.reason, "refused url");
  assert.equal(Object.hasOwn(one, "ai"), false);
  const many = await scoreTexts(
    "http://models.example/v1/chat/completions",
    "secret-token",
    [PASSAGE, PASSAGE],
    fetchImpl,
    "local",
    "llm"
  );
  assert.equal(many.length, 2);
  assert.equal(many[0].kind, "unavailable");
  assert.equal(many[1].kind, "unavailable");
  assert.equal(Object.hasOwn(many[0], "ai"), false);
  assert.equal(fetched, 0);

  const httpsSeen = [];
  const httpsFetch = async (url, init) => {
    httpsSeen.push({ url, headers: init.headers, body: init.body });
    return { status: 200, text: async () => JSON.stringify({ ai: 0.4 }) };
  };
  const allowed = await scoreText("https://models.example/score", "secret-token", PASSAGE, httpsFetch, "", "scorer");
  assert.equal(allowed.kind, "score");
  assert.equal(allowed.ai, 0.4);
  assert.equal(httpsSeen[0].headers.authorization, "Bearer secret-token");
  assert.equal(httpsSeen[0].body.includes("secret-token"), false);
  assert.equal(httpsSeen[0].url.includes("secret-token"), false);

  const local = await scoreText("http://127.0.0.1:9/score", "", PASSAGE, httpsFetch, "", "scorer");
  assert.equal(local.kind, "score");
});

test("the popup refuses a remote http URL and does not store it", () => {
  const stored = {};
  const chromeApi = memoryChrome(stored);
  const requested = [];
  chromeApi.permissions = {
    request(details, callback) {
      requested.push(details.origins);
      callback(true);
    },
  };
  const dom = popupDom();
  const document = dom.window.document;
  bindPopup(document, chromeApi);
  choose(document, dom.window, "mode", "llm");
  document.getElementById("endpoint").value = "http://models.example/v1/chat/completions";
  document.getElementById("endpoint").dispatchEvent(new dom.window.Event("change"));
  assert.equal(stored.llmEndpoint, "");
  assert.equal(readSettings(stored).llmEndpoint, "");
  assert.equal(autoEnabled({ mode: "llm", llmEndpoint: "http://models.example/score", scanMode: "automatic" }), false);

  document.getElementById("endpoint").value = "https://models.example/v1/chat/completions";
  document.getElementById("endpoint").dispatchEvent(new dom.window.Event("change"));
  assert.equal(stored.llmEndpoint, "https://models.example/v1/chat/completions");
  assert.deepEqual(requested[requested.length - 1], ["https://models.example/*"]);

  document.getElementById("otel-endpoint").value = "http://collector.example:4318";
  document.getElementById("otel-endpoint").dispatchEvent(new dom.window.Event("change"));
  assert.equal(stored.otelEndpoint, "");
  document.getElementById("otel-endpoint").value = "https://collector.example";
  document.getElementById("otel-endpoint").dispatchEvent(new dom.window.Event("change"));
  assert.equal(stored.otelEndpoint, "https://collector.example");
});

test("Automatic stays off when page access is denied", () => {
  const stored = { mode: "proseguard", scanMode: "manual" };
  const chromeApi = memoryChrome(stored);
  chromeApi.permissions = {
    request(_details, callback) { callback(false); },
  };
  const dom = popupDom();
  const document = dom.window.document;
  bindPopup(document, chromeApi);
  choose(document, dom.window, "scan", "automatic");
  assert.equal(stored.scanMode, "manual");
  assert.equal(document.querySelector('input[name="scan"][value="manual"]').checked, true);
  assert.equal(document.getElementById("scan-help").textContent, SCAN_HELP.manual);
});

test("Automatic registers content scripts only after host access is granted", async () => {
  const registered = [];
  const unregistered = [];
  const injected = [];
  const stored = { mode: "proseguard", scanMode: "automatic" };
  const chromeApi = memoryChrome(stored);
  chromeApi.permissions = {
    contains(_details, callback) { callback(chromeApi.granted); },
  };
  chromeApi.granted = false;
  chromeApi.scripting = {
    registerContentScripts(scripts) {
      registered.push(scripts);
      return Promise.resolve();
    },
    unregisterContentScripts(details) {
      unregistered.push(details);
      return Promise.resolve();
    },
    executeScript(details) {
      injected.push(details);
      return Promise.resolve([]);
    },
    insertCSS() { return Promise.resolve(); },
  };
  chromeApi.tabs = {
    query(_query, callback) { callback([{ id: 4 }]); },
  };
  await syncPageAccess(chromeApi);
  assert.equal(registered.length, 0);
  assert.ok(unregistered.length >= 1);

  chromeApi.granted = true;
  await syncPageAccess(chromeApi);
  assert.equal(registered.length, 1);
  assert.equal(registered[0][0].id, "ai-lens-auto");
  assert.deepEqual(registered[0][0].matches, ["http://*/*", "https://*/*"]);
  assert.deepEqual(registered[0][0].js, ["src/extract.js", "src/marks.js", "src/trace.js", "src/content.js"]);
  assert.equal(injected[0].target.tabId, 4);

  stored.scanMode = "manual";
  const before = unregistered.length;
  await syncPageAccess(chromeApi);
  assert.ok(unregistered.length > before);
});

test("Help discloses page reads, remote sends, Automatic scans, and the collector", () => {
  const about = fs.readFileSync(path.join(__dirname, "..", "src", "popup.html"), "utf8");
  assert.match(about, /reads the visible text/);
  assert.match(about, /Your LLM and Custom Scorer send the passage text/);
  assert.match(about, /Automatic asks Chrome for access to the pages you open/);
  assert.match(about, /optional trace collector/);
  assert.match(about, /in Your LLM and Custom Scorer those spans include the score host/);
  assert.match(about, /still receives timing spans in this mode, with no score host/);
  assert.doesNotMatch(about, /timing spans and the score host/);
  assert.match(about, /https:\/\//);
  assert.match(about, /localhost or 127\.0\.0\.1/);
  assert.match(about, /ProseGuard \(local\) is the default/);
  assert.match(SCAN_HELP.automatic, /access to pages you open/);
});

test("a refused collector URL is not exported", async () => {
  const posts = [];
  const chromeApi = memoryChrome({
    mode: "proseguard",
    otelEndpoint: "http://collector.example:4318",
  });
  let listener;
  chromeApi.runtime = { id: "test-extension", onMessage: { addListener(fn) { listener = fn; } } };
  listen(chromeApi, async (url) => {
    posts.push(url);
    return { status: 200, text: async () => "{}" };
  });
  listener({ type: "trace-export", spans: [{ traceId: "a".repeat(32), spanId: "b".repeat(16), name: "page.score" }] }, { id: "test-extension" }, () => {});
  await flushTraces();
  assert.equal(posts.length, 0);
});

test("collector spans carry the score host and path only in server modes", async () => {
  async function exported(mode) {
    const bodies = [];
    const chromeApi = memoryChrome({
      mode,
      llmEndpoint: "https://llm.example/v1/chat/completions",
      scorerEndpoint: "https://scorer.example/score",
      otelEndpoint: "https://collector.example",
    });
    await handleScoreTexts([PASSAGE, PASSAGE], chromeApi, async (url, init) => {
      if (url.startsWith("https://collector.example")) bodies.push(init.body);
      return { status: 200, text: async () => "{}" };
    });
    await flushTraces();
    const spans = JSON.parse(bodies[0]).resourceSpans[0].scopeSpans[0].spans;
    return new Set(spans.flatMap((span) => span.attributes.map((attr) => attr.key)));
  }
  const local = await exported("proseguard");
  assert.deepEqual([...local].sort(), ["genre", "mode", "passage_count", "result", "sensitivity"]);
  for (const mode of ["llm", "scorer"]) {
    const remote = await exported(mode);
    assert.deepEqual([...remote].sort(), ["bulk", "http.route", "http.status_code", "mode", "passage_count", "result", "server.address"]);
  }
});
