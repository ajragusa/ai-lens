"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const evalHarness = require("../scripts/eval.js");
const pg = require("../src/proseguard.js");
const human = require("../fixtures/proseguard/labeled.json");
const humanMeasured = require("../fixtures/proseguard/measured.json");
const labeled = require("../fixtures/eval/labeled.json");
const measured = require("../fixtures/eval/measured.json");

test("the eval set reuses the ProseGuard human passages and adds AI labels", () => {
  assert.equal(labeled.humanSet, "fixtures/proseguard/labeled.json");
  assert.equal(labeled.genreCode, 0);
  assert.equal(labeled.sensitivityCode, 1);
  const loaded = evalHarness.loadPassages();
  assert.equal(loaded.passages.length, human.passages.length + labeled.aiPassages.length);
  const ids = new Set();
  let humanCount = 0;
  let aiCount = 0;
  let shortHuman = 0;
  let shortAi = 0;
  for (const passage of loaded.passages) {
    assert.equal(ids.has(passage.id), false, passage.id);
    ids.add(passage.id);
    assert.equal(evalHarness.wordCount(passage.text), passage.words);
    assert.equal(passage.band, evalHarness.bandOf(passage.words));
    if (passage.label === "human") {
      humanCount += 1;
      const original = human.passages.find((row) => row.id === passage.id);
      assert.ok(original, passage.id);
      assert.equal(passage.text, original.text);
      assert.equal(passage.words, original.words);
      if (passage.words >= 30 && passage.words <= 70) shortHuman += 1;
    } else {
      assert.equal(passage.label, "ai");
      aiCount += 1;
      if (passage.words >= 30 && passage.words <= 70) shortAi += 1;
    }
  }
  assert.equal(humanCount, human.passages.length);
  assert.equal(aiCount, labeled.aiPassages.length);
  assert.ok(humanCount >= 20);
  assert.ok(aiCount >= 10);
  assert.ok(shortHuman >= 1);
  assert.ok(shortAi >= 1);
  assert.ok(loaded.passages.some((passage) => passage.words < pg.MIN_WORDS && passage.label === "human"));
  assert.ok(loaded.passages.some((passage) => passage.words < pg.MIN_WORDS && passage.label === "ai"));
});

test("a failed harness score stays unavailable and is not a human 0", () => {
  const passage = { id: "sample", label: "human", words: 40 };
  const failed = evalHarness.recordedRow(passage, { kind: "unavailable", reason: "http 500" });
  assert.equal(failed.kind, "unavailable");
  assert.equal(failed.ai, null);
  assert.equal(failed.reason, "http 500");
  const missing = evalHarness.recordedRow(passage, { kind: "score", ai: 1.4 });
  assert.equal(missing.kind, "unavailable");
  assert.equal(missing.ai, null);
  const zero = evalHarness.recordedRow(passage, { kind: "score", ai: 0 });
  assert.equal(zero.kind, "score");
  assert.equal(zero.ai, 0);
  const floor = evalHarness.recordedRow(passage, {
    kind: "reason",
    reason: "not enough to score",
  });
  assert.equal(floor.kind, "reason");
  assert.equal(floor.ai, null);
  const interpreted = evalHarness.interpret(500, "nope");
  assert.equal(interpreted.kind, "unavailable");
  assert.equal(Object.hasOwn(interpreted, "ai"), false);
});

test("the vendored WASM scores the labeled eval set and matches the recording", async () => {
  const loaded = evalHarness.loadPassages();
  const live = await evalHarness.scoreProseGuard(loaded.passages, loaded);
  assert.equal(live.status, "scored");
  assert.equal(live.wasmSha256, evalHarness.WASM_SHA256);
  assert.equal(measured.detectors.proseguard.status, "scored");
  assert.equal(measured.detectors.proseguard.scores.length, loaded.passages.length);
  assert.equal(live.scores.length, loaded.passages.length);

  for (let i = 0; i < loaded.passages.length; i++) {
    const passage = loaded.passages[i];
    const recorded = measured.detectors.proseguard.scores[i];
    const row = live.scores[i];
    assert.equal(recorded.id, passage.id);
    assert.equal(row.id, passage.id);
    assert.equal(row.kind, recorded.kind);
    assert.equal(row.ai, recorded.ai);
    assert.equal(row.confidence, recorded.confidence);
    assert.equal(row.verdict, recorded.verdict);
    if (passage.label === "human") {
      const prior = humanMeasured.scores.find((score) => score.id === passage.id);
      assert.ok(prior, passage.id);
      assert.equal(recorded.kind, prior.kind);
      assert.equal(recorded.ai, prior.ai);
      assert.equal(recorded.verdict, prior.verdict);
    }
    if (passage.words < pg.MIN_WORDS) {
      assert.equal(row.kind, "reason");
      assert.equal(row.reason, "not enough to score");
      assert.equal(row.ai, null);
    }
    if (row.kind !== "score") {
      assert.equal(row.ai, null);
    } else {
      assert.equal(typeof row.ai, "number");
      assert.ok(row.ai >= 0 && row.ai <= 1);
    }
  }

  const summary = evalHarness.summarize(live.scores);
  for (const key of Object.keys(summary)) {
    assert.equal(summary[key], measured.detectors.proseguard.summary[key], key);
  }
});

test("detectors that were not installed are recorded as not run, without invented scores", () => {
  assert.equal(measured.passages, human.passages.length + labeled.aiPassages.length);
  for (const name of evalHarness.DETECTORS) {
    const detector = measured.detectors[name];
    assert.ok(detector, name);
    if (detector.status === "not run") {
      assert.equal(typeof detector.reason, "string");
      assert.ok(detector.reason.length > 0);
      assert.deepEqual(detector.scores, []);
      assert.equal(detector.summary, null);
      continue;
    }
    if (detector.status === "unavailable") {
      for (const row of detector.scores) {
        assert.notEqual(row.kind, "score");
        assert.equal(row.ai, null);
      }
      continue;
    }
    assert.equal(detector.status, "scored");
    assert.equal(detector.scores.length, measured.passages);
    for (const row of detector.scores) {
      if (row.kind === "score") {
        assert.equal(typeof row.ai, "number");
        assert.ok(row.ai >= 0 && row.ai <= 1);
      } else {
        assert.ok(row.kind === "reason" || row.kind === "unavailable");
        assert.equal(row.ai, null);
      }
    }
  }
  assert.equal(measured.detectors.proseguard.status, "scored");
});

test("docs report the recorded eval and do not treat vendor ROC-AUC as this measurement", () => {
  const readme = fs.readFileSync(path.join(__dirname, "..", "README.md"), "utf8");
  assert.match(readme, /fixtures\/eval\/labeled\.json/);
  assert.match(readme, /fixtures\/eval\/measured\.json/);
  assert.match(readme, /fixtures\/proseguard\/labeled\.json/);
  assert.match(readme, /not a\s+vendor ROC-AUC/);
  assert.doesNotMatch(readme, /ROC-AUC 0\.864/);
  assert.doesNotMatch(readme, /TPR@1%FPR 39\.3%/);
  assert.match(measured.note, /not a vendor ROC-AUC/);
  const scored = evalHarness.DETECTORS.filter(
    (name) => measured.detectors[name].status === "scored"
  );
  const skipped = evalHarness.DETECTORS.filter(
    (name) => measured.detectors[name].status === "not run"
  );
  for (const name of scored) {
    assert.match(readme, new RegExp(name === "proseguard" ? "ProseGuard-ML" : name, "i"));
  }
  if (skipped.includes("chat")) assert.match(readme, /chat prompt[^\n]*not run/i);
  if (skipped.includes("curvature")) assert.match(readme, /GGUF curvature[^\n]*not run/i);
  if (skipped.includes("mesmer")) assert.match(readme, /Mesmer[^\n]*not run/i);
  if (skipped.includes("smaug")) assert.match(readme, /Smaug[^\n]*not run/i);
});
