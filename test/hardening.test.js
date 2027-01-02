"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { scoreText, scoreTexts } = require("../src/client.js");
const { listen, flushTraces, handleScoreText } = require("../src/background.js");

const OWN_ID = "test-extension";
const PASSAGE = "A synthetic passage used only by this test.";

function worker(stored, fetchImpl, id) {
  let listener;
  const chromeApi = {
    storage: { local: { get(_keys, callback) { callback({ ...stored }); } } },
    runtime: { id: id, onMessage: { addListener(fn) { listener = fn; } } },
  };
  listen(chromeApi, fetchImpl);
  return { chromeApi, send: (message, sender) => listener(message, sender, () => {}) };
}

function span(attributes) {
  return {
    traceId: "a".repeat(32),
    spanId: "b".repeat(16),
    name: "page.score",
    startTimeUnixNano: "1",
    endTimeUnixNano: "2",
    attributes: attributes || { passage_count: 1 },
  };
}

async function serve(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: "http://127.0.0.1:" + server.address().port,
    close() {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

async function redirectPair(t) {
  const hits = { first: 0, target: 0 };
  const target = await serve((req, res) => {
    hits.target += 1;
    req.resume();
    res.end(JSON.stringify({ ai: 0.9 }));
  });
  const first = await serve((req, res) => {
    hits.first += 1;
    req.resume();
    res.writeHead(307, { location: target.url + "/elsewhere" });
    res.end();
  });
  t.after(() => Promise.all([first.close(), target.close()]));
  return { url: first.url, hits };
}

test("every score request refuses redirects", async () => {
  for (const mode of ["llm", "scorer"]) {
    const seen = [];
    const fake = async (_url, init) => {
      seen.push(init.redirect);
      return { status: 400, text: async () => "{}" };
    };
    await scoreText("https://models.example/score", "", PASSAGE, fake, "", mode);
    const single = seen.length;
    assert.ok(single >= 1);
    await scoreTexts("https://models.example/score", "", [PASSAGE, PASSAGE], fake, "", mode);
    assert.ok(seen.length >= single + 3);
    for (const value of seen) assert.equal(value, "error");
  }
});

test("a redirected score stays unavailable and never reaches the target", async (t) => {
  const { url, hits } = await redirectPair(t);
  for (const mode of ["llm", "scorer"]) {
    const one = await scoreText(url + "/score", "", PASSAGE, fetch, "", mode);
    assert.equal(one.kind, "unavailable");
    const many = await scoreTexts(url + "/score", "", [PASSAGE, PASSAGE], fetch, "", mode);
    assert.deepEqual(many.map((row) => row.kind), ["unavailable", "unavailable"]);
  }
  assert.ok(hits.first >= 4);
  assert.equal(hits.target, 0);
});

test("collector exports refuse redirects", async (t) => {
  const { url, hits } = await redirectPair(t);
  const seen = [];
  const { chromeApi, send } = worker({ mode: "proseguard", otelEndpoint: url }, (target, init) => {
    seen.push(init.redirect);
    return fetch(target, init);
  }, OWN_ID);
  send({ type: "trace-export", spans: [span()] }, { id: OWN_ID });
  await flushTraces();
  await handleScoreText(PASSAGE, chromeApi, (target, init) => {
    seen.push(init.redirect);
    return fetch(target, init);
  });
  await flushTraces();
  assert.deepEqual(seen, ["error", "error"]);
  assert.deepEqual(hits, { first: 2, target: 0 });
});

test("trace-export ignores senders from outside this extension", async () => {
  const bodies = [];
  const fake = async (_url, init) => { bodies.push(init.body); return { status: 200 }; };
  const stored = { otelEndpoint: "https://collector.example" };
  const message = { type: "trace-export", spans: [span()] };
  const { send } = worker(stored, fake, OWN_ID);
  for (const sender of [undefined, null, {}, { id: "other-extension" }, { tab: { id: 1 } }]) send(message, sender);
  worker(stored, fake, undefined).send(message, {});
  await flushTraces();
  assert.equal(bodies.length, 0);
  send(message, { id: OWN_ID, tab: { id: 1 } });
  await flushTraces();
  assert.equal(bodies.length, 1);
});

test("trace-export scrubs attributes again before forwarding", async () => {
  const bodies = [];
  const { send } = worker({ otelEndpoint: "https://collector.example" }, async (_url, init) => {
    bodies.push(init.body);
    return { status: 200 };
  }, OWN_ID);
  const attributes = {
    passage_count: 2,
    force: true,
    result: "score",
    note: "Bearer synthetic",
    long: "x".repeat(201),
    nested: { text: "leaked" },
  };
  for (const key of ["authorization", "body", "content", "passage", "prompt", "text", "texts", "token", "headers"]) {
    attributes[key] = "leaked";
  }
  send({ type: "trace-export", spans: [null, "junk", span(attributes)] }, { id: OWN_ID });
  await flushTraces();
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0].includes("leaked"), false);
  const spans = JSON.parse(bodies[0]).resourceSpans[0].scopeSpans[0].spans;
  assert.equal(spans.length, 1);
  assert.equal(spans[0].name, "page.score");
  assert.deepEqual(spans[0].attributes, [
    { key: "passage_count", value: { intValue: "2" } },
    { key: "force", value: { boolValue: true } },
    { key: "result", value: { stringValue: "score" } },
  ]);
});
