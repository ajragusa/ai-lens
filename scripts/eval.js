"use strict";

// Record scores for the labeled fixture set. This script does not download
// model weights. A detector that is not installed is recorded as not run.
// A failed score stays unavailable. It does not become a human score of 0.
// Vendor ROC-AUC figures are not a measurement of this extension.

const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const vm = require("node:vm");
const { spawn, spawnSync } = require("node:child_process");
const client = require("../src/client.js");
const pg = require("../src/proseguard.js");
const { interpret } = require("../src/score.js");

const ROOT = path.join(__dirname, "..");
const HUMAN_SET = path.join(ROOT, "fixtures", "proseguard", "labeled.json");
const EVAL_SET = path.join(ROOT, "fixtures", "eval", "labeled.json");
const MEASURED = path.join(ROOT, "fixtures", "eval", "measured.json");
const LOADER = path.join(ROOT, "src", "proseguard-wasm-loader.js");
const WASM_SHA256 = "60f4bd7ec5abba758146eba58c6a30faf1cb1d4cc489edda26fb4b01addc0a83";
const PROBE_MS = 800;
const START_MS = 180000;

const DETECTORS = ["proseguard", "chat", "curvature", "mesmer", "smaug"];

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function wordCount(text) {
  return pg.wordCount(text);
}

function bandOf(words) {
  if (words < 30) return "under-30";
  if (words < 50) return "30-49";
  if (words <= 70) return "50-70";
  return "over-70";
}

function loadPassages() {
  const human = readJson(HUMAN_SET);
  const evalSet = readJson(EVAL_SET);
  if (evalSet.humanSet !== "fixtures/proseguard/labeled.json") {
    throw new Error("eval set must reuse fixtures/proseguard/labeled.json");
  }
  const passages = [];
  const ids = new Set();
  for (const passage of human.passages) {
    if (ids.has(passage.id)) throw new Error("duplicate id " + passage.id);
    ids.add(passage.id);
    passages.push({
      id: passage.id,
      label: passage.label,
      band: passage.band,
      words: passage.words,
      text: passage.text,
      source: "fixtures/proseguard/labeled.json",
    });
  }
  for (const passage of evalSet.aiPassages) {
    if (ids.has(passage.id)) throw new Error("duplicate id " + passage.id);
    ids.add(passage.id);
    passages.push({
      id: passage.id,
      label: passage.label,
      band: passage.band,
      words: passage.words,
      text: passage.text,
      source: passage.source || "fixtures/eval/labeled.json",
    });
  }
  return {
    genreCode: evalSet.genreCode,
    sensitivityCode: evalSet.sensitivityCode,
    passages: passages,
  };
}

function loadEngine() {
  const source = fs.readFileSync(LOADER, "utf8");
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

function notRun(reason) {
  return {
    status: "not run",
    reason: reason,
    scores: [],
    summary: null,
  };
}

function recordedRow(passage, result) {
  const kind = result && result.kind;
  if (kind === "score") {
    const ai = Number(result.ai);
    if (!Number.isFinite(ai) || ai < 0 || ai > 1) {
      return {
        id: passage.id,
        label: passage.label,
        words: passage.words,
        kind: "unavailable",
        reason: "no ai probability in 0..1",
        ai: null,
        confidence: null,
        verdict: null,
      };
    }
    const row = {
      id: passage.id,
      label: passage.label,
      words: passage.words,
      kind: "score",
      reason: null,
      ai: ai,
      confidence: null,
      verdict: null,
    };
    const confidence = Number(result.confidence);
    if (Number.isFinite(confidence)) row.confidence = confidence;
    if (typeof result.verdict === "string" && result.verdict) row.verdict = result.verdict;
    return row;
  }
  if (kind === "reason") {
    return {
      id: passage.id,
      label: passage.label,
      words: passage.words,
      kind: "reason",
      reason: result.reason || "not enough to score",
      ai: null,
      confidence: null,
      verdict: null,
    };
  }
  return {
    id: passage.id,
    label: passage.label,
    words: passage.words,
    kind: "unavailable",
    reason: (result && result.reason) || "unavailable",
    ai: null,
    confidence: null,
    verdict: null,
  };
}

function summarize(scores) {
  const scored = scores.filter((row) => row.kind === "score");
  const human = scored.filter((row) => row.label === "human");
  const ai = scored.filter((row) => row.label === "ai");
  return {
    passages: scores.length,
    scored: scored.length,
    unavailable: scores.filter((row) => row.kind === "unavailable").length,
    notEnough: scores.filter((row) => row.kind === "reason").length,
    scoredHuman: human.length,
    scoredAi: ai.length,
    humanChip: human.filter((row) => row.ai > 0.5).length,
    humanStrong: human.filter((row) => row.ai >= 0.7).length,
    aiChip: ai.filter((row) => row.ai > 0.5).length,
    aiStrong: ai.filter((row) => row.ai >= 0.7).length,
    aiMiss: ai.filter((row) => row.ai <= 0.5).length,
  };
}

function scoredDetector(meta, scores) {
  return Object.assign(
    {
      status: "scored",
      scores: scores,
      summary: summarize(scores),
    },
    meta
  );
}

async function scoreProseGuard(passages, options) {
  const loaded = loadEngine();
  const previous = globalThis.ProseGuardWasm;
  globalThis.ProseGuardWasm = loaded.engine;
  try {
    const metadata = await loaded.engine.initWasmEngine();
    const scores = [];
    for (const passage of passages) {
      const result = await pg.scoreText(passage.text, {
        genreCode: options.genreCode,
        sensitivityCode: options.sensitivityCode,
      });
      scores.push(recordedRow(passage, result));
    }
    if (loaded.fetchCalls() !== 0) {
      throw new Error("ProseGuard harness fetched");
    }
    return scoredDetector(
      {
        engine: "vendored ProseGuard-ML WASM in src/proseguard-wasm-loader.js",
        wasmSha256: metadata.actualSha256 || WASM_SHA256,
        genreCode: options.genreCode,
        sensitivityCode: options.sensitivityCode,
        path: "ProseGuard (local) scoreText",
      },
      scores
    );
  } catch (error) {
    return {
      status: "unavailable",
      reason: "proseguard unavailable",
      scores: passages.map((passage) =>
        recordedRow(passage, { kind: "unavailable", reason: "proseguard unavailable" })
      ),
      summary: null,
    };
  } finally {
    globalThis.ProseGuardWasm = previous;
  }
}

function pythonBin() {
  for (const bin of ["python3", "python"]) {
    const probe = spawnSync(bin, ["-c", "print(1)"], { encoding: "utf8" });
    if (probe.status === 0) return bin;
  }
  return null;
}

function canImport(moduleName) {
  const bin = pythonBin();
  if (!bin) return false;
  const probe = spawnSync(bin, ["-c", "import " + moduleName], { encoding: "utf8" });
  return probe.status === 0;
}

function existingFile(file) {
  try {
    return Boolean(file) && fs.statSync(file).isFile();
  } catch (error) {
    return false;
  }
}

function existingDir(dir) {
  try {
    return Boolean(dir) && fs.statSync(dir).isDirectory();
  } catch (error) {
    return false;
  }
}

function localGgufPath() {
  const candidate = (process.env.EVAL_GGUF_PATH || process.env.MODEL_PATH || "").trim();
  if (!candidate.toLowerCase().endsWith(".gguf")) return null;
  if (!existingFile(candidate)) return null;
  return candidate;
}

function localMesmer() {
  const dir = (process.env.EVAL_MESMER_PATH || "").trim();
  if (!existingDir(dir)) return null;
  const detector = (process.env.MESMER_DETECTOR || path.join(dir, "mesmer_detector.py")).trim();
  if (!existingFile(detector)) return null;
  if (!existingFile(path.join(dir, "config.json"))) return null;
  return { dir: dir, detector: detector };
}

function localSmaug() {
  const dir = (process.env.EVAL_SMAUG_PATH || "").trim();
  if (!existingDir(dir)) return null;
  const configPath = path.join(dir, "config.json");
  if (!existingFile(configPath)) return null;
  try {
    const config = readJson(configPath);
    if (config.model_type !== "ai_text_detector") return null;
  } catch (error) {
    return null;
  }
  return dir;
}

async function timedFetch(url, init, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, Object.assign({}, init, { signal: controller.signal }));
  } finally {
    clearTimeout(timer);
  }
}

async function urlReachable(url) {
  try {
    const parsed = new URL(url);
    await timedFetch(parsed.origin + "/", { method: "GET" }, PROBE_MS);
    return true;
  } catch (error) {
    try {
      await timedFetch(url, { method: "GET" }, PROBE_MS);
      return true;
    } catch (inner) {
      return false;
    }
  }
}

async function findChatEndpoint() {
  const configured = (process.env.EVAL_CHAT_URL || "").trim();
  if (configured) {
    if (await urlReachable(configured)) {
      return {
        url: configured,
        token: process.env.EVAL_CHAT_TOKEN || "",
        model: process.env.EVAL_CHAT_MODEL || "",
      };
    }
    return { missing: "chat endpoint " + configured + " is not reachable" };
  }
  const defaults = [
    "http://127.0.0.1:8080/v1/chat/completions",
    "http://127.0.0.1:11434/v1/chat/completions",
  ];
  for (const url of defaults) {
    if (await urlReachable(url)) {
      return { url: url, token: "", model: process.env.EVAL_CHAT_MODEL || "" };
    }
  }
  return {
    missing:
      "no chat server is installed or listening; weights were not downloaded",
  };
}

async function scoreChat(passages) {
  const endpoint = await findChatEndpoint();
  if (endpoint.missing) return notRun(endpoint.missing);
  const scores = [];
  for (const passage of passages) {
    const result = await client.scoreText(
      endpoint.url,
      endpoint.token,
      passage.text,
      fetch,
      endpoint.model,
      "llm"
    );
    scores.push(recordedRow(passage, result));
  }
  return scoredDetector(
    {
      engine: "Your LLM chat prompt",
      path: "single-passage chat request from src/popup.js",
      endpoint: endpoint.url,
    },
    scores
  );
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close((error) => {
        if (error) reject(error);
        else resolve(address.port);
      });
    });
    server.on("error", reject);
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForScorer(port, child, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (child.exitCode != null) {
      throw new Error("scorer exited before it listened");
    }
    try {
      const response = await timedFetch(
        "http://127.0.0.1:" + port + "/score",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        },
        PROBE_MS
      );
      if (response.status === 401 || response.status === 400) return;
    } catch (error) {}
    await sleep(200);
  }
  throw new Error("scorer did not start");
}

function stopChild(child) {
  if (!child || child.exitCode != null) return;
  try {
    child.kill("SIGTERM");
  } catch (error) {}
}

async function withLocalScorer(kind, modelPath, extraEnv, run) {
  const bin = pythonBin();
  if (!bin) return notRun("python is not installed");
  const port = await freePort();
  const token = "eval-" + String(port) + "-" + String(Date.now());
  const env = Object.assign({}, process.env, extraEnv, {
    SCORER_TOKEN: token,
    SCORER_HOST: "127.0.0.1",
    SCORER_PORT: String(port),
    MODEL_PATH: modelPath,
    SCORER_FORWARD: kind,
    HF_HUB_OFFLINE: "1",
    TRANSFORMERS_OFFLINE: "1",
    HF_DATASETS_OFFLINE: "1",
  });
  const child = spawn(bin, ["-m", "scorer.server"], {
    cwd: ROOT,
    env: env,
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += String(chunk);
    if (stderr.length > 4000) stderr = stderr.slice(-4000);
  });
  try {
    await waitForScorer(port, child, START_MS);
    return await run("http://127.0.0.1:" + port + "/score", token);
  } catch (error) {
    return {
      status: "unavailable",
      reason: "scorer unavailable",
      scores: [],
      summary: null,
    };
  } finally {
    stopChild(child);
    await sleep(100);
    if (child.exitCode == null) {
      try {
        child.kill("SIGKILL");
      } catch (error) {}
    }
  }
}

async function scoreScorerUrl(passages, url, token, meta) {
  const scores = [];
  for (const passage of passages) {
    const result = await client.scoreText(url, token, passage.text, fetch, "", "scorer");
    scores.push(recordedRow(passage, result));
  }
  return scoredDetector(meta, scores);
}

async function configuredScorer(kind) {
  const url = (process.env.EVAL_SCORER_URL || "").trim();
  const configuredKind = (process.env.EVAL_SCORER_KIND || "").trim().toLowerCase();
  if (!url || configuredKind !== kind) return null;
  if (!(await urlReachable(url))) {
    return { missing: kind + " scorer " + url + " is not reachable" };
  }
  return {
    url: url,
    token: process.env.EVAL_SCORER_TOKEN || process.env.SCORER_TOKEN || "",
  };
}

async function scoreCurvature(passages) {
  const configured = await configuredScorer("curvature");
  if (configured && configured.missing) return notRun(configured.missing);
  if (configured) {
    return scoreScorerUrl(passages, configured.url, configured.token, {
      engine: "GGUF curvature",
      path: "Custom Scorer POST /score",
      endpoint: configured.url,
    });
  }
  const gguf = localGgufPath();
  if (!gguf) {
    return notRun("no local GGUF is installed; weights were not downloaded");
  }
  if (!canImport("llama_cpp")) {
    return notRun("a local GGUF is present but llama_cpp is not installed");
  }
  return withLocalScorer("llama", gguf, { SCORER_GPU_LAYERS: "0" }, (url, token) =>
    scoreScorerUrl(passages, url, token, {
      engine: "GGUF curvature",
      path: "Custom Scorer POST /score",
      modelPath: path.basename(gguf),
    })
  );
}

async function scoreMesmer(passages) {
  const configured = await configuredScorer("mesmer");
  if (configured && configured.missing) return notRun(configured.missing);
  if (configured) {
    return scoreScorerUrl(passages, configured.url, configured.token, {
      engine: "Mesmer document head",
      path: "Custom Scorer POST /score",
      endpoint: configured.url,
    });
  }
  const mesmer = localMesmer();
  if (!mesmer) {
    return notRun(
      "Mesmer weights and mesmer_detector.py are not installed locally; weights were not downloaded"
    );
  }
  if (!canImport("torch")) {
    return notRun("Mesmer files are present but torch is not installed");
  }
  return withLocalScorer(
    "mesmer",
    mesmer.dir,
    { MESMER_DETECTOR: mesmer.detector, MESMER_DEVICE: process.env.MESMER_DEVICE || "cpu" },
    (url, token) =>
      scoreScorerUrl(passages, url, token, {
        engine: "Mesmer document head",
        path: "Custom Scorer POST /score",
        modelPath: mesmer.dir,
      })
  );
}

async function scoreSmaug(passages) {
  const configured = await configuredScorer("smaug");
  if (configured && configured.missing) return notRun(configured.missing);
  if (configured) {
    return scoreScorerUrl(passages, configured.url, configured.token, {
      engine: "Smaug sentence labels",
      path: "Custom Scorer POST /score",
      endpoint: configured.url,
    });
  }
  const smaug = localSmaug();
  if (!smaug) {
    return notRun("Smaug weights are not installed locally; weights were not downloaded");
  }
  if (!canImport("torch") || !canImport("transformers")) {
    return notRun("Smaug files are present but torch or transformers is not installed");
  }
  return withLocalScorer(
    "smaug",
    smaug,
    { SMAUG_DEVICE: process.env.SMAUG_DEVICE || "cpu" },
    (url, token) =>
      scoreScorerUrl(passages, url, token, {
        engine: "Smaug sentence labels",
        path: "Custom Scorer POST /score",
        modelPath: smaug,
      })
  );
}

async function recordAll() {
  const loaded = loadPassages();
  const detectors = {
    proseguard: await scoreProseGuard(loaded.passages, loaded),
    chat: await scoreChat(loaded.passages),
    curvature: await scoreCurvature(loaded.passages),
    mesmer: await scoreMesmer(loaded.passages),
    smaug: await scoreSmaug(loaded.passages),
  };
  return {
    measuredOn: "2027-01-01",
    note: "Recorded by scripts/eval.js on the labeled fixture set. Human passages are reused from fixtures/proseguard/labeled.json. A failed score stays unavailable. A detector that was not installed is not run. These counts are this fixture set, not a vendor ROC-AUC.",
    humanSet: "fixtures/proseguard/labeled.json",
    evalSet: "fixtures/eval/labeled.json",
    passages: loaded.passages.length,
    humanPassages: loaded.passages.filter((passage) => passage.label === "human").length,
    aiPassages: loaded.passages.filter((passage) => passage.label === "ai").length,
    detectors: detectors,
  };
}

function writeMeasured(record) {
  fs.writeFileSync(MEASURED, JSON.stringify(record, null, 2) + "\n");
}

async function main() {
  const record = await recordAll();
  if (process.argv.includes("--write")) writeMeasured(record);
  const lines = [];
  for (const name of DETECTORS) {
    const detector = record.detectors[name];
    if (detector.status === "scored") {
      const summary = detector.summary;
      lines.push(
        name +
          ": scored " +
          summary.scored +
          " of " +
          summary.passages +
          ", unavailable " +
          summary.unavailable +
          ", not enough " +
          summary.notEnough
      );
    } else {
      lines.push(name + ": " + detector.status + " (" + detector.reason + ")");
    }
  }
  process.stdout.write(lines.join("\n") + "\n");
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error && error.message ? error.message : error);
    process.exit(1);
  });
}

module.exports = {
  DETECTORS,
  HUMAN_SET,
  EVAL_SET,
  MEASURED,
  WASM_SHA256,
  bandOf,
  wordCount,
  loadPassages,
  loadEngine,
  recordedRow,
  summarize,
  notRun,
  scoreProseGuard,
  scoreChat,
  scoreCurvature,
  scoreMesmer,
  scoreSmaug,
  recordAll,
  interpret,
};
