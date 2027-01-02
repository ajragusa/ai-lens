"use strict";

(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.AILens = Object.assign(root.AILens || {}, api);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  function pgLocal() {
    try {
      if (typeof module === "object" && module.exports) return require("./proseguard.js");
    } catch (error) {}
    return globalThis.ProseGuardLens || null;
  }

  function parts() {
    if (typeof module === "object" && module.exports) {
      return {
        interpret: require("./score.js").interpret,
        interpretList: require("./score.js").interpretList,
        buildScoreRequest: require("./popup.js").buildScoreRequest,
        buildBulkScoreRequest: require("./popup.js").buildBulkScoreRequest,
        buildScorerBulkRequest: require("./popup.js").buildScorerBulkRequest,
        allowedRemoteUrl: require("./popup.js").allowedRemoteUrl,
      };
    }
    return {
      interpret: globalThis.AILens.interpret,
      interpretList: globalThis.AILens.interpretList,
      buildScoreRequest: globalThis.AILens.buildScoreRequest,
      buildBulkScoreRequest: globalThis.AILens.buildBulkScoreRequest,
      buildScorerBulkRequest: globalThis.AILens.buildScorerBulkRequest,
      allowedRemoteUrl: globalThis.AILens.allowedRemoteUrl,
    };
  }

  function usableEndpoint(endpoint) {
    const text = String(endpoint || "").trim();
    if (!text) return "";
    const allowed = parts().allowedRemoteUrl;
    if (typeof allowed === "function") return allowed(text);
    return text;
  }

  const BATCH_PASSAGES = 24;
  const BATCH_CHARS = 12000;
  // Custom Scorer streams a newline every 15s; the deployment guide asks
  // proxies to wait at least 3 minutes. The client uses that same ceiling.
  const SCORE_TIMEOUT_MS = 180000;

  function timeoutFor(timeoutMs) {
    const value = Number(timeoutMs);
    if (Number.isFinite(value) && value > 0) return value;
    return SCORE_TIMEOUT_MS;
  }

  function isAbort(error) {
    if (!error) return false;
    const name = error.name || "";
    return name === "AbortError" || name === "TimeoutError" || error.code === "ABORT_ERR";
  }

  function unavailableRow(reason) {
    return reason ? { kind: "unavailable", reason: reason } : { kind: "unavailable" };
  }

  // A followed redirect could carry passage text to plain http.
  async function postScore(usedFetch, url, init, timeoutMs) {
    const controller = new AbortController();
    const ms = timeoutFor(timeoutMs);
    let timer = null;
    const timedOut = new Promise((_, reject) => {
      timer = setTimeout(() => {
        try {
          controller.abort();
        } catch (error) {}
        const error = new Error("timed out");
        error.name = "AbortError";
        reject(error);
      }, ms);
    });
    const run = Promise.resolve()
      .then(() => usedFetch(url, Object.assign({}, init, { redirect: "error", signal: controller.signal })))
      .then((response) => response.text().then((body) => ({ response: response, body: body })));
    run.catch(() => {});
    try {
      return await Promise.race([run, timedOut]);
    } finally {
      if (timer != null) clearTimeout(timer);
    }
  }

  function targetOf(endpoint) {
    try {
      const url = new URL(endpoint);
      return { "server.address": url.host, "http.route": url.pathname.slice(0, 80) };
    } catch (error) {
      return {};
    }
  }

  function childSpan(trace, name, attributes) {
    if (!trace || typeof trace.start !== "function") return null;
    try {
      const span = trace.start(name, attributes);
      if (span) span.kind = 3;
      return span;
    } catch (error) {
      return null;
    }
  }

  function endChild(trace, span, attributes) {
    if (!trace || !span || typeof trace.end !== "function") return;
    try {
      trace.end(span, attributes);
    } catch (error) {}
  }

  function applyTrace(headers, span) {
    if (span && span.traceparent) headers.traceparent = span.traceparent;
  }

  function chatBodies(bodyText) {
    let payload;
    try {
      payload = JSON.parse(bodyText);
    } catch (error) {
      return [bodyText];
    }
    if (!payload || typeof payload !== "object" || !Array.isArray(payload.messages)) {
      return [bodyText];
    }
    const bodies = [bodyText];
    if (Object.hasOwn(payload, "response_format")) {
      const withoutFormat = Object.assign({}, payload);
      delete withoutFormat.response_format;
      bodies.push(JSON.stringify(withoutFormat));
    }
    const plain = { messages: payload.messages };
    if (payload.model) plain.model = payload.model;
    const plainText = JSON.stringify(plain);
    if (plainText !== bodies[bodies.length - 1]) bodies.push(plainText);
    return bodies;
  }

  function mayRetryChat(status) {
    return status === 400 || status === 422;
  }

  async function postChat(usedFetch, request, allowChatFallback, timeoutMs) {
    const bodies = allowChatFallback ? chatBodies(request.body) : [request.body];
    let posted = null;
    for (let i = 0; i < bodies.length; i++) {
      posted = await postScore(usedFetch, request.url, {
        method: request.method,
        headers: request.headers,
        body: bodies[i],
      }, timeoutMs);
      if (!allowChatFallback || !mayRetryChat(posted.response.status) || i === bodies.length - 1) break;
    }
    return posted;
  }

  function resultKind(results) {
    if (typeof module === "object" && module.exports) {
      try {
        return require("./trace.js").resultKind(results);
      } catch (error) {}
    }
    if (globalThis.AILens && typeof globalThis.AILens.resultKind === "function") {
      return globalThis.AILens.resultKind(results);
    }
    if (!Array.isArray(results) || results.length === 0) return "unavailable";
    const kinds = results.map((row) => (row && row.kind) || "unavailable");
    if (kinds.every((kind) => kind === kinds[0])) return kinds[0];
    return "mixed";
  }

  function chunksOf(texts) {
    const chunks = [];
    let current = [];
    let chars = 0;
    for (const text of texts) {
      const size = String(text || "").length;
      if (current.length > 0 && (current.length >= BATCH_PASSAGES || chars + size > BATCH_CHARS)) {
        chunks.push(current);
        current = [];
        chars = 0;
      }
      current.push(text);
      chars += size;
    }
    if (current.length > 0) chunks.push(current);
    return chunks;
  }

  async function scoreBulk(endpoint, token, texts, fetchImpl, model, trace, timeoutMs) {
    const { interpretList, buildBulkScoreRequest } = parts();
    const span = childSpan(trace, "http.post", Object.assign({
      passage_count: texts.length,
      mode: "llm",
      bulk: true,
    }, targetOf(endpoint)));
    if (!endpoint) {
      endChild(trace, span, { result: "no endpoint" });
      return texts.map(() => ({ kind: "unavailable", reason: "no endpoint" }));
    }
    if (!usableEndpoint(endpoint)) {
      endChild(trace, span, { result: "refused url" });
      return texts.map(() => ({ kind: "unavailable", reason: "refused url" }));
    }
    try {
      const usedFetch = fetchImpl || fetch;
      const request = buildBulkScoreRequest(endpoint, token, texts, model);
      applyTrace(request.headers, span);
      const posted = await postChat(usedFetch, request, true, timeoutMs);
      const interpreted = interpretList(posted.response.status, posted.body, texts.length);
      if (!interpreted) {
        endChild(trace, span, { "http.status_code": posted.response.status, result: "fallback" });
        return null;
      }
      endChild(trace, span, { "http.status_code": posted.response.status, result: resultKind(interpreted) });
      return interpreted;
    } catch (error) {
      if (isAbort(error)) {
        endChild(trace, span, { result: "unavailable" });
        return texts.map(() => unavailableRow("timed out"));
      }
      endChild(trace, span, { result: "fallback" });
      return null;
    }
  }

  async function scoreScorerBulk(endpoint, token, texts, fetchImpl, trace, timeoutMs) {
    const { interpretList, buildScorerBulkRequest } = parts();
    const span = childSpan(trace, "http.post", Object.assign({
      passage_count: texts.length,
      mode: "scorer",
      bulk: true,
    }, targetOf(endpoint)));
    if (!endpoint) {
      endChild(trace, span, { result: "no endpoint" });
      return texts.map(() => ({ kind: "unavailable", reason: "no endpoint" }));
    }
    if (!usableEndpoint(endpoint)) {
      endChild(trace, span, { result: "refused url" });
      return texts.map(() => ({ kind: "unavailable", reason: "refused url" }));
    }
    try {
      const usedFetch = fetchImpl || fetch;
      const request = buildScorerBulkRequest(endpoint, token, texts);
      applyTrace(request.headers, span);
      const posted = await postScore(usedFetch, request.url, {
        method: request.method,
        headers: request.headers,
        body: request.body,
      }, timeoutMs);
      const interpreted = interpretList(posted.response.status, posted.body, texts.length);
      if (!interpreted) {
        endChild(trace, span, { "http.status_code": posted.response.status, result: "fallback" });
        return null;
      }
      endChild(trace, span, { "http.status_code": posted.response.status, result: resultKind(interpreted) });
      return interpreted;
    } catch (error) {
      if (isAbort(error)) {
        endChild(trace, span, { result: "unavailable" });
        return texts.map(() => unavailableRow("timed out"));
      }
      endChild(trace, span, { result: "fallback" });
      return null;
    }
  }

  async function scoreText(endpoint, token, text, fetchImpl, model, mode, trace, pgOptions, timeoutMs) {
    if (mode === "proseguard") {
      const local = pgLocal();
      const span = childSpan(trace, "proseguard.analyze", {
        passage_count: 1,
        mode: "proseguard",
        genre: pgOptions && pgOptions.genreCode,
        sensitivity: pgOptions && pgOptions.sensitivityCode,
      });
      let result;
      try {
        result = local ? await local.scoreText(text, pgOptions || {}) : { kind: "unavailable", reason: "proseguard unavailable" };
      } catch (error) {
        result = { kind: "unavailable", reason: "proseguard unavailable" };
      }
      endChild(trace, span, { result: result && result.kind ? result.kind : "unavailable" });
      return result;
    }
    const usedFetch = fetchImpl || fetch;
    const { interpret, buildScoreRequest } = parts();
    const span = childSpan(trace, "http.post", Object.assign({
      passage_count: 1,
      mode: mode === "scorer" ? "scorer" : "llm",
      bulk: false,
    }, targetOf(endpoint)));
    if (!endpoint) {
      endChild(trace, span, { result: "no endpoint" });
      return { kind: "unavailable", reason: "no endpoint" };
    }
    if (!usableEndpoint(endpoint)) {
      endChild(trace, span, { result: "refused url" });
      return { kind: "unavailable", reason: "refused url" };
    }
    try {
      const request = buildScoreRequest(endpoint, token, text, model, mode);
      applyTrace(request.headers, span);
      const posted = await postChat(usedFetch, request, mode !== "scorer", timeoutMs);
      const result = interpret(posted.response.status, posted.body);
      endChild(trace, span, { "http.status_code": posted.response.status, result: result.kind || "unavailable" });
      return result;
    } catch (error) {
      endChild(trace, span, { result: "unavailable" });
      return unavailableRow(isAbort(error) ? "timed out" : undefined);
    }
  }

  async function scoreTexts(endpoint, token, texts, fetchImpl, model, mode, trace, pgOptions, timeoutMs) {
    const list = Array.isArray(texts) ? texts : [];
    if (mode === "proseguard") {
      const results = [];
      for (const text of list) {
        results.push(await scoreText(endpoint, token, text, fetchImpl, model, mode, trace, pgOptions));
      }
      return results;
    }
    if (mode === "scorer") {
      const results = [];
      for (const chunk of chunksOf(list)) {
        const bulk = await scoreScorerBulk(endpoint, token, chunk, fetchImpl, trace, timeoutMs);
        if (bulk) {
          results.push(...bulk);
          continue;
        }
        for (const text of chunk) {
          results.push(await scoreText(endpoint, token, text, fetchImpl, model, mode, trace, null, timeoutMs));
        }
      }
      return results;
    }
    const results = [];
    for (const chunk of chunksOf(list)) {
      if (chunk.length === 1) {
        results.push(await scoreText(endpoint, token, chunk[0], fetchImpl, model, mode, trace, null, timeoutMs));
        continue;
      }
      const bulk = await scoreBulk(endpoint, token, chunk, fetchImpl, model, trace, timeoutMs);
      if (bulk) {
        results.push(...bulk);
        continue;
      }
      for (const text of chunk) {
        results.push(await scoreText(endpoint, token, text, fetchImpl, model, mode, trace, null, timeoutMs));
      }
    }
    return results;
  }

  return { scoreText: scoreText, scoreTexts: scoreTexts, SCORE_TIMEOUT_MS: SCORE_TIMEOUT_MS };
});
