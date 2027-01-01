"use strict";

(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.AILens = Object.assign(root.AILens || {}, api);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const SKIP = "nav, header, footer, aside, pre, code, script, style, noscript, button, textarea, input, select, [contenteditable='true'], .reflist, .refbegin, .navbox, .vertical-navbox, #toc, .mw-editsection, table, [role='navigation'], [role='banner'], [role='contentinfo'], [role='button']";
  const BLOCK = "p, blockquote, li, div";

  function collect(document) {
    const visible = new WeakMap();

    function shown(node) {
      if (!node || node.nodeType !== 1) return false;
      if (visible.has(node)) return visible.get(node);
      let on = true;
      if (node.hidden) on = false;
      else {
        const view = node.ownerDocument && node.ownerDocument.defaultView;
        if (view && typeof view.getComputedStyle === "function") {
          let style = null;
          try {
            style = view.getComputedStyle(node);
          } catch (error) {
            style = null;
          }
          if (style && (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse")) {
            on = false;
          }
        }
      }
      visible.set(node, on);
      return on;
    }

    function clean(node) {
      const parts = [];
      function walk(current, root) {
        const type = current.nodeType;
        if (type === 3) {
          parts.push(current.nodeValue);
          return;
        }
        if (type !== 1) return;
        if (!root && (current.matches(SKIP) || !shown(current))) return;
        for (let child = current.firstChild; child; child = child.nextSibling) {
          walk(child, false);
        }
      }
      walk(node, true);
      return parts.join("").replace(/\s+/g, " ").trim();
    }

    function blocks(container) {
      const passages = [];
      function visit(node) {
        if (!node || node.nodeType !== 1) return false;
        if (node.id === "ai-lens-overlay" || node.id === "ai-lens-badge") return false;
        if (node.matches(SKIP) || !shown(node)) return false;
        let childHit = false;
        for (const child of node.children) {
          if (visit(child)) childHit = true;
        }
        if (childHit) return true;
        if (!node.matches(BLOCK)) return false;
        const text = clean(node);
        if (text.length < 40) return false;
        passages.push({ id: "block-" + passages.length, text: text, node: node });
        return true;
      }
      visit(container);
      return passages;
    }

    const tweets = [...document.querySelectorAll('[data-testid="tweetText"]')];
    if (tweets.length > 0) {
      const passages = [];
      for (const node of tweets) {
        if (!shown(node)) continue;
        const text = clean(node);
        if (text.length === 0) continue;
        passages.push({ id: "tweet-" + passages.length, text: text, node: node });
      }
      return passages;
    }

    if (!document.body) return [];
    return blocks(document.body);
  }

  function extract(document) {
    return collect(document).map((passage) => ({ id: passage.id, text: passage.text }));
  }

  return { extract: extract, collect: collect };
});

if (typeof module !== "undefined" && require.main === module) {
  const fs = require("fs");
  const { JSDOM } = require("jsdom");
  const file = process.argv[2];
  if (!file) {
    console.error("usage: node src/extract.js <html-file>");
    process.exit(1);
  }
  const html = fs.readFileSync(file, "utf8");
  const started = performance.now();
  const passages = module.exports.extract(new JSDOM(html).window.document);
  const elapsed = performance.now() - started;
  console.log(String(passages.length));
  console.log(passages[0] ? passages[0].text : "");
  if (process.argv.includes("--time")) {
    console.log("ms " + elapsed.toFixed(3));
  }
}
