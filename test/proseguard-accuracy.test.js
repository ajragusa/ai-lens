"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const pg = require("../src/proseguard.js");
const { scoreGroups, groupsForBlockScore, mergeGroupScores, keepsOwnScore } = require("../src/marks.js");

const labeled = require("../fixtures/proseguard/labeled.json");
const measured = require("../fixtures/proseguard/measured.json");

function loadEngine() {
  const source = fs.readFileSync(
    path.join(__dirname, "..", "src", "proseguard-wasm-loader.js"),
    "utf8"
  );
  let fetchCalls = 0;
  const sandbox = {
    atob: globalThis.atob,
    TextEncoder: globalThis.TextEncoder,
    TextDecoder: globalThis.TextDecoder,
    WebAssembly: globalThis.WebAssembly,
    crypto: globalThis.crypto,
    performance: globalThis.performance,
    console: globalThis.console,
    location: { protocol: "https:" },
    fetch: async () => {
      fetchCalls += 1;
      throw new Error("network must not be used");
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  return { engine: sandbox.ProseGuardWasm, fetchCalls: () => fetchCalls };
}

function bandOf(words) {
  if (words < 30) return "under-30";
  if (words < 50) return "30-49";
  if (words <= 70) return "50-70";
  return "over-70";
}

test("the labeled ProseGuard set includes short human passages and the floor", () => {
  assert.equal(labeled.genreCode, 0);
  assert.equal(labeled.sensitivityCode, 1);
  assert.equal(labeled.minWords, pg.MIN_WORDS);
  assert.ok(labeled.passages.length >= 20);
  const ids = new Set();
  let under = 0;
  let shortHuman = 0;
  let known = 0;
  for (const passage of labeled.passages) {
    assert.equal(ids.has(passage.id), false, passage.id);
    ids.add(passage.id);
    assert.equal(passage.label, "human");
    assert.equal(typeof passage.text, "string");
    assert.equal(pg.wordCount(passage.text), passage.words);
    assert.equal(passage.band, bandOf(passage.words));
    if (passage.words < pg.MIN_WORDS) under += 1;
    if (passage.words >= 30 && passage.words <= 70) shortHuman += 1;
    if (passage.knownFalsePositive) known += 1;
  }
  assert.ok(under >= 1, "set includes passages under the 30-word floor");
  assert.ok(shortHuman >= 1, "set includes short human passages");
  assert.equal(known, 1);
  const council = labeled.passages.find((passage) => passage.id === "human-council");
  assert.equal(council.knownFalsePositive, true);
  assert.equal(council.words, 56);
});

test("the vendored WASM records false positives on the labeled human set", async () => {
  const loaded = loadEngine();
  const previous = globalThis.ProseGuardWasm;
  globalThis.ProseGuardWasm = loaded.engine;
  try {
    const metadata = await loaded.engine.initWasmEngine();
    assert.equal(metadata.actualSha256, measured.wasmSha256);
    assert.equal(loaded.engine.EXPECTED_WASM_SHA256, measured.wasmSha256);
    assert.equal(measured.scores.length, labeled.passages.length);

    const live = [];
    for (let i = 0; i < labeled.passages.length; i++) {
      const passage = labeled.passages[i];
      const recorded = measured.scores[i];
      assert.equal(recorded.id, passage.id);
      const result = await pg.scoreText(passage.text, {
        genreCode: labeled.genreCode,
        sensitivityCode: labeled.sensitivityCode,
      });
      if (passage.words < pg.MIN_WORDS) {
        assert.equal(result.kind, "reason");
        assert.equal(result.reason, "not enough to score");
        assert.equal(Object.hasOwn(result, "ai"), false);
        assert.equal(recorded.kind, "reason");
        live.push({
          id: passage.id,
          words: passage.words,
          kind: result.kind,
          ai: null,
          verdict: null,
        });
        continue;
      }
      const report = loaded.engine.analyzeArticle(passage.text, {
        genreCode: labeled.genreCode,
        sensitivityCode: labeled.sensitivityCode,
      });
      assert.equal(result.kind, "score");
      assert.equal(result.ai, recorded.ai);
      assert.equal(result.confidence, recorded.confidence);
      assert.equal(result.verdict, recorded.verdict);
      assert.equal(report.aiPct, recorded.aiPct);
      assert.equal(report.confidencePct, recorded.confidencePct);
      assert.equal(report.verdict, recorded.engineVerdict);
      live.push({
        id: passage.id,
        words: passage.words,
        kind: result.kind,
        ai: result.ai,
        verdict: result.verdict,
      });
    }

    const scored = live.filter((row) => row.kind === "score");
    const floor = live.filter((row) => row.kind === "reason");
    const short = scored.filter((row) => row.words >= 30 && row.words <= 70);
    const longer = scored.filter((row) => row.words > 70);
    const summary = {
      passages: live.length,
      underFloor: floor.length,
      scoredHuman: scored.length,
      chipFalsePositives: scored.filter((row) => row.ai > 0.5).length,
      strongFalsePositives: scored.filter((row) => row.ai >= 0.7).length,
      notHumanVerdict: scored.filter((row) => row.verdict !== "Human").length,
      scored30to70: short.length,
      chipFalsePositives30to70: short.filter((row) => row.ai > 0.5).length,
      strongFalsePositives30to70: short.filter((row) => row.ai >= 0.7).length,
      scoredOver70: longer.length,
      chipFalsePositivesOver70: longer.filter((row) => row.ai > 0.5).length,
      strongFalsePositivesOver70: longer.filter((row) => row.ai >= 0.7).length,
    };
    for (const key of Object.keys(summary)) {
      assert.equal(summary[key], measured.summary[key], key);
    }

    const council = live.find((row) => row.id === "human-council");
    assert.equal(council.ai, 0.912);
    assert.equal(council.verdict, "AI");
    assert.equal(measured.summary.knownFalsePositive.aiPct, 91.2);
    assert.ok(summary.chipFalsePositives > 0);
    assert.ok(summary.strongFalsePositives > 0);
    assert.equal(loaded.fetchCalls(), 0);
  } finally {
    globalThis.ProseGuardWasm = previous;
  }
});

test("grouped short human passages are not painted from an error-prone piece score", async () => {
  const loaded = loadEngine();
  const previous = globalThis.ProseGuardWasm;
  globalThis.ProseGuardWasm = loaded.engine;
  try {
    await loaded.engine.initWasmEngine();
    const short = labeled.passages.filter((passage) => passage.words >= 30 && passage.words <= 70);
    const flagged = [];
    for (const passage of short) {
      const piece = await pg.scoreText(passage.text, {
        genreCode: labeled.genreCode,
        sensitivityCode: labeled.sensitivityCode,
      });
      if (piece.kind === "score" && piece.ai > 0.5) flagged.push({ passage, piece });
    }
    assert.ok(flagged.length > 0);
    const passages = short.map((passage) => ({ text: passage.text }));
    assert.equal(passages.every((passage) => keepsOwnScore(passage) === false), true);
    const groups = scoreGroups(passages);
    const pieceResults = [];
    for (const passage of passages) {
      pieceResults.push(await pg.scoreText(passage.text, {
        genreCode: labeled.genreCode,
        sensitivityCode: labeled.sensitivityCode,
      }));
    }
    const needed = groupsForBlockScore(groups, pieceResults);
    assert.ok(needed.length > 0);
    const blockResults = [];
    for (const item of needed) {
      blockResults.push(await pg.scoreText(item.text, {
        genreCode: labeled.genreCode,
        sensitivityCode: labeled.sensitivityCode,
      }));
    }
    const rows = mergeGroupScores(groups, pieceResults, needed, blockResults);
    const council = short.findIndex((passage) => passage.id === "human-council");
    assert.ok(council >= 0);
    assert.equal(pieceResults[council].ai, 0.912);
    assert.notEqual(rows[council].ai, 0.912);
    const academic = short.findIndex((passage) => passage.id === "human-academic-short");
    assert.ok(academic >= 0);
    assert.ok(pieceResults[academic].ai > 0.5);
    let academicGroup = -1;
    let seen = 0;
    groups.forEach((group, index) => {
      if (academic >= seen && academic < seen + group.length) academicGroup = index;
      seen += group.length;
    });
    const academicBlock = needed.findIndex((item) => item.index === academicGroup);
    assert.ok(academicBlock >= 0);
    assert.equal(rows[academic].ai, blockResults[academicBlock].ai);
    assert.equal(rows[academic].ai > 0.5, false);
    for (let i = 0; i < rows.length; i++) {
      if (rows[i] && rows[i].kind === "unavailable") {
        assert.equal(Object.hasOwn(rows[i], "ai"), false);
      }
    }
    assert.equal(loaded.fetchCalls(), 0);
  } finally {
    globalThis.ProseGuardWasm = previous;
  }
});

test("docs keep the short-passage warning and report the labeled-set counts", () => {
  const readme = fs.readFileSync(path.join(__dirname, "..", "README.md"), "utf8");
  assert.match(readme, /50–70\s+words/);
  assert.match(readme, /first pass/);
  assert.match(readme, /fixtures\/proseguard\/labeled\.json/);
  assert.match(readme, /11 of 25/);
  assert.match(readme, /4 of 25/);
  assert.match(readme, /aiPct 91\.2/);
  assert.match(readme, /not a\s+reproduction of a vendor ROC-AUC/);
  assert.doesNotMatch(readme, /ROC-AUC 0\.864/);
  assert.doesNotMatch(readme, /TPR@1%FPR 39\.3%/);
});
