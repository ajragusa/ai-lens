"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { scoreText, scoreTexts, SCORE_TIMEOUT_MS } = require("../src/client.js");

const PASSAGE = "The council met on Tuesday.";
const SECOND = "Second passage is long enough to score on its own.";

function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

function hangUntilAbort(_url, init) {
  return new Promise((resolve, reject) => {
    if (!init || !init.signal) {
      reject(new Error("score request had no abort signal"));
      return;
    }
    const fail = () => {
      const error = new Error("aborted");
      error.name = "AbortError";
      reject(error);
    };
    if (init.signal.aborted) {
      fail();
      return;
    }
    init.signal.addEventListener("abort", fail);
  });
}

function assertUnavailable(result) {
  assert.equal(result.kind, "unavailable");
  assert.equal(Object.hasOwn(result, "ai"), false);
}

test("the score timeout is three minutes", () => {
  assert.equal(SCORE_TIMEOUT_MS, 180000);
});

test("a hung Your LLM request is aborted and stays unavailable", async () => {
  let seen = null;
  const hang = (url, init) => {
    seen = init;
    return hangUntilAbort(url, init);
  };
  const result = await scoreText(
    "http://127.0.0.1:9/v1/chat/completions",
    "secret-token",
    PASSAGE,
    hang,
    "local",
    "llm",
    null,
    null,
    40
  );
  assert.equal(seen.signal.aborted, true);
  assertUnavailable(result);
  assert.equal(result.reason, "timed out");
});

test("a hung Custom Scorer request is aborted and stays unavailable", async () => {
  let seen = null;
  const hang = (url, init) => {
    seen = init;
    return hangUntilAbort(url, init);
  };
  const result = await scoreText(
    "http://127.0.0.1:9/score",
    "secret-token",
    PASSAGE,
    hang,
    "",
    "scorer",
    null,
    null,
    40
  );
  assert.equal(seen.signal.aborted, true);
  assertUnavailable(result);
  assert.equal(result.reason, "timed out");
});

test("a timed-out bulk reply stays unavailable and is not scored as human", async () => {
  const calls = [];
  const hang = (url, init) => {
    calls.push(JSON.parse(init.body));
    return hangUntilAbort(url, init);
  };
  const llm = await scoreTexts(
    "http://127.0.0.1:9/v1/chat/completions",
    "secret-token",
    [PASSAGE, SECOND],
    hang,
    "local",
    "llm",
    null,
    null,
    40
  );
  assert.equal(calls.length, 1);
  assert.equal(llm.length, 2);
  llm.forEach(assertUnavailable);
  assert.equal(llm[0].reason, "timed out");

  calls.length = 0;
  const scorer = await scoreTexts(
    "http://127.0.0.1:9/score",
    "secret-token",
    [PASSAGE, SECOND],
    hang,
    "",
    "scorer",
    null,
    null,
    40
  );
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].texts, [PASSAGE, SECOND]);
  assert.equal(scorer.length, 2);
  scorer.forEach(assertUnavailable);
  assert.equal(scorer[0].reason, "timed out");
});

test("a reply that arrives before the timeout still scores, including a human 0", async () => {
  const fetchImpl = async (_url, init) => {
    assert.equal(init.signal.aborted, false);
    const body = JSON.parse(init.body);
    const ai = body.text === SECOND || (body.messages && body.messages[1].content === SECOND) ? 0 : 0.91;
    return {
      status: 200,
      text: async () => JSON.stringify({ ai: ai }),
    };
  };
  const high = await scoreText("http://127.0.0.1:9/score", "", PASSAGE, fetchImpl, "", "scorer", null, null, 200);
  assert.equal(high.kind, "score");
  assert.equal(high.ai, 0.91);
  const human = await scoreText("http://127.0.0.1:9/score", "", SECOND, fetchImpl, "", "scorer", null, null, 200);
  assert.equal(human.kind, "score");
  assert.equal(human.ai, 0);
});

test("a hung local server is aborted by the score timeout", async () => {
  const server = await listen(() => {});
  const endpoint = "http://127.0.0.1:" + server.address().port + "/score";
  try {
    const started = Date.now();
    const result = await scoreText(endpoint, "secret-token", PASSAGE, fetch, "", "scorer", null, null, 80);
    assert.ok(Date.now() - started < 2000, "hung scorer request did not return");
    assertUnavailable(result);
    const llm = await scoreText(
      endpoint.replace("/score", "/v1/chat/completions"),
      "secret-token",
      PASSAGE,
      fetch,
      "local",
      "llm",
      null,
      null,
      80
    );
    assertUnavailable(llm);
  } finally {
    server.close();
  }
});

test("a body that never finishes is still aborted", async () => {
  const fetchImpl = async () => ({
    status: 200,
    text: () => new Promise(() => {}),
  });
  const started = Date.now();
  const result = await scoreText(
    "http://127.0.0.1:9/score",
    "",
    PASSAGE,
    fetchImpl,
    "",
    "scorer",
    null,
    null,
    40
  );
  assert.ok(Date.now() - started < 2000, "hung body did not return");
  assertUnavailable(result);
  assert.equal(result.reason, "timed out");
});

test("Custom Scorer splits a page at 24 passages and keeps the token in the header", async () => {
  const texts = [];
  for (let i = 0; i < 25; i++) texts.push("Passage " + i + " is long enough to score on its own.");
  const calls = [];
  const fetchImpl = async (_url, init) => {
    assert.equal(init.headers.authorization, "Bearer secret-token");
    assert.equal(init.body.includes("secret-token"), false);
    const body = JSON.parse(init.body);
    calls.push(body.texts);
    return {
      status: 200,
      text: async () => JSON.stringify(body.texts.map(() => ({ ai: 0.4 }))),
    };
  };
  const results = await scoreTexts(
    "http://127.0.0.1:9/score",
    "secret-token",
    texts,
    fetchImpl,
    "",
    "scorer"
  );
  assert.equal(calls.length, 2);
  assert.equal(calls[0].length, 24);
  assert.equal(calls[1].length, 1);
  assert.deepEqual(calls[0], texts.slice(0, 24));
  assert.deepEqual(calls[1], texts.slice(24));
  assert.equal(results.length, 25);
  results.forEach((row) => {
    assert.equal(row.kind, "score");
    assert.equal(row.ai, 0.4);
  });
});

test("Custom Scorer splits a page at about 12,000 characters", async () => {
  const first = "a".repeat(7000);
  const second = "b".repeat(7000);
  const calls = [];
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body.texts);
    return {
      status: 200,
      text: async () => JSON.stringify(body.texts.map(() => ({ ai: 0.3 }))),
    };
  };
  const results = await scoreTexts(
    "http://127.0.0.1:9/score",
    "secret-token",
    [first, second],
    fetchImpl,
    "",
    "scorer"
  );
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], [first]);
  assert.deepEqual(calls[1], [second]);
  assert.equal(results.length, 2);
  assert.equal(results[0].ai, 0.3);
  assert.equal(results[1].ai, 0.3);
});

test("a failed Custom Scorer chunk stays unavailable and is not scored as human", async () => {
  const texts = [];
  for (let i = 0; i < 25; i++) texts.push("Passage " + i + " is long enough to score on its own.");
  const fetchImpl = async (_url, init) => {
    assert.equal(init.headers.authorization, "Bearer secret-token");
    assert.equal(init.body.includes("secret-token"), false);
    const body = JSON.parse(init.body);
    if (Array.isArray(body.texts) && body.texts.length === 24) {
      return {
        status: 200,
        text: async () => JSON.stringify(body.texts.map(() => ({ ai: 0.4 }))),
      };
    }
    return { status: 500, text: async () => JSON.stringify({ reason: "error" }) };
  };
  const results = await scoreTexts(
    "http://127.0.0.1:9/score",
    "secret-token",
    texts,
    fetchImpl,
    "",
    "scorer"
  );
  assert.equal(results.length, 25);
  for (let i = 0; i < 24; i++) {
    assert.equal(results[i].kind, "score");
    assert.equal(results[i].ai, 0.4);
  }
  assertUnavailable(results[24]);
});

test("a timed-out Custom Scorer chunk stays unavailable after an earlier chunk scored", async () => {
  const texts = [];
  for (let i = 0; i < 25; i++) texts.push("Passage " + i + " is long enough to score on its own.");
  let calls = 0;
  const fetchImpl = async (_url, init) => {
    calls += 1;
    const body = JSON.parse(init.body);
    if (Array.isArray(body.texts) && body.texts.length === 24) {
      return {
        status: 200,
        text: async () => JSON.stringify(body.texts.map(() => ({ ai: 0.4 }))),
      };
    }
    return hangUntilAbort(_url, init);
  };
  const results = await scoreTexts(
    "http://127.0.0.1:9/score",
    "secret-token",
    texts,
    fetchImpl,
    "",
    "scorer",
    null,
    null,
    40
  );
  assert.equal(calls, 2);
  for (let i = 0; i < 24; i++) {
    assert.equal(results[i].kind, "score");
    assert.equal(results[i].ai, 0.4);
  }
  assertUnavailable(results[24]);
  assert.equal(results[24].reason, "timed out");
});
