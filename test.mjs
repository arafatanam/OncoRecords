// Run: node test.mjs
import assert from "node:assert/strict";
import { renderMarkdown, takeSSE, parseJSON, normalizeExtraction, DEMO_EXTRACTION, recordContext } from "./lib.js";

// Model output must never inject HTML.
assert.ok(!renderMarkdown('<img src=x onerror=alert(1)> **b**').includes("<img"));
assert.equal(renderMarkdown("- a [F1, F2]\n- **b**\n\nok"), '<ul><li>a <a class="ref" href="#fact-F1">F1</a><a class="ref" href="#fact-F2">F2</a></li><li><strong>b</strong></li></ul><p>ok</p>');

// SSE: a chunk split mid-line is kept for the next read.
const chunk = (t) => `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: t }] } }] })}`;
const full = `${chunk("Hel")}\n\n${chunk("lo")}\n\n`;
const a = takeSSE(full.slice(0, 40));
const b = takeSSE(a.rest + full.slice(40));
assert.equal([...a.texts, ...b.texts].join(""), "Hello");

assert.deepEqual(parseJSON('```json\n{"x":1}\n```'), { x: 1 });

// Bad model output is coerced, not trusted.
const n = normalizeExtraction({ document_type: "nope", patient: { sex: "F" }, facts: [{ label: "ER", value: "neg", confidence: 7, category: "x" }, null], flags: ["check"] });
assert.equal(n.document_type, "other");
assert.equal(n.patient.sex, null);
assert.equal(n.facts.length, 1);
assert.equal(n.facts[0].confidence, 1);
assert.equal(n.facts[0].category, "other");
assert.equal(n.flags[0].message, "check");
assert.equal(normalizeExtraction(DEMO_EXTRACTION).facts.length, DEMO_EXTRACTION.facts.length);

const ctx = recordContext({ name: "X", docs: [{ id: "d", status: "done", title: "T", image: "big" }], facts: [{ id: "F1", label: "ER", doc_id: "d" }] });
assert.equal(ctx.documents[0].image, undefined);
assert.equal(ctx.facts[0].id, "F1");

// Ranges, italics, rules, numbering kept.
const md = renderMarkdown("x [F17–F19, F21] *BRCA1/2*\n---\n2. b");
assert.ok(md.includes('<a class="ref" href="#fact-F17">F17–F19</a><a class="ref" href="#fact-F21">F21</a>'), md);
assert.ok(md.includes("<em>BRCA1/2</em>") && md.includes("<hr>") && md.includes('<li value="2">'), md);
assert.ok(!renderMarkdown("- a * b").includes("<em>"));

console.log("ok");
