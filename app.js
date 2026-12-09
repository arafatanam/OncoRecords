import { EXTRACTION_SYSTEM, CHAT_SYSTEM, DEMO_EXTRACTION, escapeHtml as esc, renderMarkdown, takeSSE, textOf, parseJSON, normalizeExtraction, recordContext } from "./lib.js";

const DEFAULT_MODEL = "gemini-3.8-flash";
const $ = (id) => document.getElementById(id);
const uid = () => crypto.randomUUID();
const now = () => new Date().toISOString();

// ---------- Storage: IndexedDB on this device ----------
// shortcut: device-only storage, no sync between devices; swap these four functions for API calls when a real DB exists.
const dbp = new Promise((res, rej) => {
  const r = indexedDB.open("oncorecords", 1);
  r.onupgradeneeded = () => r.result.createObjectStore("patients", { keyPath: "id" });
  r.onsuccess = () => res(r.result);
  r.onerror = () => rej(r.error);
});
const tx = (mode, fn) => dbp.then((db) => new Promise((res, rej) => {
  const t = db.transaction("patients", mode);
  const req = fn(t.objectStore("patients"));
  t.oncomplete = () => res(req?.result);
  t.onerror = () => rej(t.error);
}));
const dbAll = () => tx("readonly", (s) => s.getAll());
const dbPut = (p) => tx("readwrite", (s) => s.put(p));
const dbDel = (id) => tx("readwrite", (s) => s.delete(id));
const dbClear = () => tx("readwrite", (s) => s.clear());
navigator.storage?.persist?.(); // ask the browser not to evict records

// ---------- State ----------
let patients = [];
let current = null; // patient object, or null for an unsaved new chat
let pending = [];   // files attached in the composer
let busy = false;
const settings = () => ({ key: localStorage.getItem("gemini_key") || "", model: localStorage.getItem("gemini_model") || DEFAULT_MODEL });

function newPatient() {
  return { id: uid(), name: null, age: null, sex: null, mrn: null, phone: null, notes: "", seq: 0, facts: [], docs: [], messages: [], created_at: now(), updated_at: now() };
}
async function save(p) {
  p.updated_at = now();
  await dbPut(p);
  if (!patients.includes(p)) patients.unshift(p);
  renderSidebar();
}

// ---------- Gemini ----------
async function gemini(body, stream) {
  const { key, model } = settings();
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:${stream ? "streamGenerateContent?alt=sse" : "generateContent"}`;
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-goog-api-key": key }, body: JSON.stringify(body) });
    if (r.ok) return r;
    // Overloaded (503) or rate-limited (429) is usually brief: wait 2s, 4s, 8s, 16s before giving up.
    if ((r.status === 503 || r.status === 429) && attempt < 4) {
      await new Promise((res) => setTimeout(res, 2000 * 2 ** attempt));
      continue;
    }
    let msg = r.statusText;
    try { msg = (await r.json()).error.message; } catch {}
    throw new Error(`Gemini error ${r.status}: ${msg}`);
  }
}

async function extract(doc, note) {
  if (!settings().key) {
    await new Promise((r) => setTimeout(r, 1200));
    return normalizeExtraction(DEMO_EXTRACTION);
  }
  const r = await gemini({
    systemInstruction: { parts: [{ text: EXTRACTION_SYSTEM }] },
    contents: [{ role: "user", parts: [
      { inline_data: { mime_type: doc.mime, data: doc.data.split(",")[1] } },
      { text: "Read this document." + (note ? `\nDoctor's note: ${note}` : "") },
    ] }],
    generationConfig: { responseMimeType: "application/json" },
  });
  return normalizeExtraction(parseJSON(textOf(await r.json())));
}

async function* chat(p) {
  if (!settings().key) {
    const facts = p.facts.slice(0, 12).map((f) => `- **${f.label}**: ${f.value} [${f.id}]`).join("\n");
    yield `Demo mode: add a Gemini API key in **Settings** to chat for real.\n\nHere is what is on record so far:\n${facts || "- Nothing yet. Attach a prescription or report."}`;
    return;
  }
  const contents = p.messages.filter((m) => !m.error && m.text).map((m) => ({ role: m.role, parts: [{ text: m.kind === "extraction" ? `[Read document: ${docById(p, m.doc_id)?.title}] ${m.text}` : m.text }] }));
  const r = await gemini({
    systemInstruction: { parts: [{ text: `${CHAT_SYSTEM}\n\nPATIENT RECORD:\n${JSON.stringify(recordContext(p))}` }] },
    contents,
  }, true);
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    const { texts, rest } = takeSSE(buf + value);
    buf = rest;
    for (const t of texts) yield t;
  }
}

// ---------- Files ----------
const readURL = (blob) => new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = () => rej(fr.error); fr.readAsDataURL(blob); });
async function prepare(file) {
  if (file.type.startsWith("image/")) {
    try { // shrink phone photos: faster upload, less storage, still legible
      const bmp = await createImageBitmap(file);
      const s = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
      const c = Object.assign(document.createElement("canvas"), { width: Math.round(bmp.width * s), height: Math.round(bmp.height * s) });
      c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
      return { name: file.name, mime: "image/jpeg", data: c.toDataURL("image/jpeg", 0.88) };
    } catch { /* e.g. HEIC the browser can't decode: send as-is */ }
  }
  if (file.size > 18e6) throw new Error(`${file.name} is over 18 MB`);
  return { name: file.name, mime: file.type || "application/octet-stream", data: await readURL(file) };
}

// ---------- Send ----------
async function send(e) {
  e?.preventDefault();
  const text = $("input").value.trim();
  if (busy || (!text && !pending.length)) return;
  busy = true;
  $("send").disabled = true;
  const files = pending;
  pending = [];
  $("input").value = "";
  autosize();
  renderAttachments();

  const p = current ?? newPatient();
  current = p;
  try {
    if (files.length) {
      const docs = [];
      for (const f of files) {
        try { docs.push({ id: uid(), ...(await prepare(f)), status: "processing", created_at: now() }); }
        catch (err) { p.messages.push({ role: "model", text: String(err.message), error: true, ts: now() }); }
      }
      p.docs.push(...docs);
      p.messages.push({ role: "user", text, doc_ids: docs.map((d) => d.id), ts: now() });
      await save(p);
      render();
      for (const doc of docs) await runExtraction(p, doc, text);
    } else {
      p.messages.push({ role: "user", text, ts: now() });
      const msg = { role: "model", text: "", ts: now() };
      p.messages.push(msg);
      await save(p);
      render();
      try {
        for await (const t of chat(p)) { msg.text += t; updateLast(msg); }
      } catch (err) {
        msg.text = err.message;
        msg.error = true;
      }
      await save(p);
      render();
    }
  } finally {
    busy = false;
    $("send").disabled = false;
  }
}

async function runExtraction(p, doc, note) {
  const msg = { role: "model", kind: "extraction", doc_id: doc.id, text: "", ts: now() };
  p.messages.push(msg);
  render();
  try {
    const x = await extract(doc, note);
    Object.assign(doc, { status: "done", title: x.title, document_type: x.document_type, report_date: x.report_date, institution: x.institution, handwritten: x.handwritten, legibility_issues: x.legibility_issues, flags: x.flags });
    for (const [k, v] of Object.entries(x.patient)) if (v && !p[k]) p[k] = v; // never overwrite what the doctor entered
    for (const f of x.facts) p.facts.push({ id: `F${++p.seq}`, doc_id: doc.id, ...f });
    msg.text = x.reply || `Read ${x.facts.length} facts from ${x.title}.`;
  } catch (err) {
    doc.status = "failed";
    msg.error = true;
    msg.text = `Could not read ${doc.name}: ${err.message}`;
  }
  await save(p);
  render();
}

// ---------- Rendering ----------
const docById = (p, id) => p.docs.find((d) => d.id === id);
const displayName = (p) => p?.name || (p?.docs.length ? "Unnamed patient" : "New patient");
const conf = (c) => `<span class="conf ${c >= 0.85 ? "hi" : c >= 0.6 ? "mid" : "lo"}" title="Reading confidence">${Math.round(c * 100)}%</span>`;
const label = (s) => esc(String(s).replace(/_/g, " "));

function renderSidebar() {
  patients.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  $("patients").innerHTML = patients.map((p) => `
    <div class="patient-item ${p === current ? "active" : ""}" data-id="${p.id}">
      <button class="open" type="button" data-id="${p.id}">
        <span class="name">${esc(displayName(p))}</span>
        <span class="meta">${esc([p.age && `${p.age}${p.sex ? p.sex[0].toUpperCase() : ""}`, `${p.facts.length} facts`].filter(Boolean).join(" · "))}</span>
      </button>
      <button class="del" type="button" data-del="${p.id}" aria-label="Delete ${esc(displayName(p))}">×</button>
    </div>`).join("") || `<p class="muted small pad">No patients yet.</p>`;
  $("mode-note").textContent = settings().key ? `Model: ${settings().model}` : "Demo mode: no API key set.";
}

function renderThread() {
  const p = current;
  if (!p || !p.messages.length) {
    $("thread").innerHTML = `
      <div class="empty">
        <h2>What are we looking at today?</h2>
        <p class="muted">Photograph a prescription or report. I'll read it, save the patient's details and facts to the record, and you can ask me anything about the case.</p>
        <div class="chips">
          <button type="button" class="chip" data-action="attach">📷 Upload a prescription</button>
          ${settings().key ? "" : `<button type="button" class="chip" data-action="demo">Try a demo prescription</button>`}
        </div>
      </div>`;
    return;
  }
  $("thread").innerHTML = p.messages.map((m) => renderMessage(p, m)).join("") + (busy || p.facts.length === 0 ? "" : `
    <div class="chips follow">
      ${["Give me a case summary", "Any possible errors or missing tests?", "List current medications", "Timeline of treatment"].map((q) => `<button type="button" class="chip" data-ask="${esc(q)}">${esc(q)}</button>`).join("")}
    </div>`);
  $("thread").scrollTop = $("thread").scrollHeight;
}

function renderMessage(p, m) {
  if (m.role === "user") {
    const docs = (m.doc_ids ?? []).map((id) => docById(p, id)).filter(Boolean);
    return `<div class="msg user">
      ${docs.length ? `<div class="thumbs">${docs.map(thumb).join("")}</div>` : ""}
      ${m.text ? `<div class="bubble">${esc(m.text)}</div>` : ""}
    </div>`;
  }
  const body = m.kind === "extraction" ? extractionCard(p, m) : m.text ? renderMarkdown(m.text) : `<span class="typing"><i></i><i></i><i></i></span>`;
  return `<div class="msg bot ${m.error ? "error" : ""}"><div class="avatar">+</div><div class="content">${body}</div></div>`;
}

function thumb(d) {
  return d.mime.startsWith("image/")
    ? `<a href="${d.data}" target="_blank" rel="noopener" class="thumb"><img src="${d.data}" alt="${esc(d.name)}" /></a>`
    : `<span class="thumb file">📄 ${esc(d.name)}</span>`;
}

function extractionCard(p, m) {
  const d = docById(p, m.doc_id);
  if (!d || d.status === "processing") return `<p class="muted">Reading ${esc(d?.name ?? "document")}… <span class="typing"><i></i><i></i><i></i></span></p>`;
  if (m.error) return `<p>${esc(m.text)}</p>`;
  const facts = p.facts.filter((f) => f.doc_id === d.id);
  const groups = Object.groupBy ? Object.groupBy(facts, (f) => f.category) : facts.reduce((g, f) => ((g[f.category] ??= []).push(f), g), {});
  return `
    ${renderMarkdown(m.text)}
    <div class="card">
      <div class="card-head">
        <strong>${esc(d.title)}</strong>
        <span class="muted small">${esc([label(d.document_type), d.report_date, d.institution].filter(Boolean).join(" · "))}</span>
        ${d.handwritten ? `<span class="tag">handwritten</span>` : ""}
      </div>
      ${(d.flags ?? []).map((f) => `<div class="flag ${f.severity}"><b>${f.severity}</b> ${esc(f.message)}</div>`).join("")}
      ${d.legibility_issues?.length ? `<div class="legib">⚠ ${d.legibility_issues.map(esc).join("<br>⚠ ")}</div>` : ""}
      <details open>
        <summary>${facts.length} facts saved to record</summary>
        ${Object.entries(groups).map(([cat, fs]) => `
          <div class="group">${label(cat)}</div>
          ${fs.map((f) => factRow(f)).join("")}`).join("")}
      </details>
    </div>`;
}

function factRow(f, extra = "") {
  return `<div class="fact" id="fact-${f.id}">
    <span class="fid">${f.id}</span>
    <span class="flabel">${esc(f.label)}</span>
    <span class="fval">${esc(f.value)}${f.alternative_readings?.length ? `<em class="alt">or ${f.alternative_readings.map(esc).join(" / ")}?</em>` : ""}
      ${f.source_quote ? `<q>${esc(f.source_quote)}</q>` : ""}</span>
    <span class="fmeta">${f.date ? esc(f.date) : ""} ${f.source_kind === "noted_on_prescription" ? `<span class="tag" title="Noted on a prescription, not the original report">2nd-hand</span>` : ""} ${conf(f.confidence)}</span>${extra}
  </div>`;
}

function renderRecord() {
  const p = current;
  $("toggle-record").hidden = !p;
  if (!p) { $("record").hidden = true; return; }
  const field = (k, lbl, type = "text") => `<label>${lbl}<input data-field="${k}" type="${type}" value="${esc(p[k] ?? "")}" /></label>`;
  const groups = {};
  for (const f of p.facts) (groups[f.category] ??= []).push(f);
  $("record").innerHTML = `
    <div class="record-head"><h2>Patient record</h2><button type="button" class="icon-btn" data-action="close-record" aria-label="Close">×</button></div>
    <section class="profile">
      ${field("name", "Name")}
      <div class="two">${field("age", "Age")}<label>Sex<select data-field="sex">${["", "female", "male", "other"].map((s) => `<option ${p.sex === s || (!p.sex && !s) ? "selected" : ""} value="${s}">${s || "—"}</option>`).join("")}</select></label></div>
      <div class="two">${field("mrn", "Reg. / MRN")}${field("phone", "Phone", "tel")}</div>
      <label>Notes<textarea data-field="notes" rows="2">${esc(p.notes ?? "")}</textarea></label>
    </section>
    <h3>Documents (${p.docs.length})</h3>
    <div class="doc-list">${p.docs.map((d) => `<div class="doc">${thumb(d)}<div><b>${esc(d.title ?? d.name)}</b><span class="muted small">${esc([d.report_date, d.status !== "done" && d.status].filter(Boolean).join(" · "))}</span></div></div>`).join("") || `<p class="muted small">None yet.</p>`}</div>
    <h3>Facts (${p.facts.length})</h3>
    ${Object.entries(groups).map(([cat, fs]) => `<div class="group">${label(cat)}</div>${fs.map((f) => factRow(f, `<button type="button" class="del" data-del-fact="${f.id}" aria-label="Remove fact ${f.id}">×</button>`)).join("")}`).join("") || `<p class="muted small">Facts appear here after a document is read.</p>`}`;
}

function updateLast(msg) {
  const last = [...$("thread").querySelectorAll(".msg.bot .content")].at(-1);
  if (last) last.innerHTML = renderMarkdown(msg.text);
  $("thread").scrollTop = $("thread").scrollHeight;
}

function render() {
  $("title").textContent = displayName(current);
  document.title = current?.name ? `${current.name} · OncoRecords` : "OncoRecords";
  renderSidebar();
  renderThread();
  renderRecord();
}

function renderAttachments() {
  $("attachments").innerHTML = pending.map((f, i) => `<span class="att">${esc(f.name)}<button type="button" data-unattach="${i}" aria-label="Remove ${esc(f.name)}">×</button></span>`).join("");
}

function autosize() {
  const t = $("input");
  t.style.height = "auto";
  t.style.height = Math.min(t.scrollHeight, 200) + "px";
}

function openPatient(p) {
  current = p;
  document.body.classList.remove("sidebar-open");
  $("scrim").hidden = true;
  render();
}

// ---------- Events ----------
$("composer").addEventListener("submit", send);
$("input").addEventListener("input", autosize);
$("input").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) send(e); });
$("file").addEventListener("change", (e) => { pending.push(...e.target.files); e.target.value = ""; renderAttachments(); $("input").focus(); });
$("attachments").addEventListener("click", (e) => { const i = e.target.dataset.unattach; if (i != null) { pending.splice(+i, 1); renderAttachments(); } });
$("new-patient").addEventListener("click", () => openPatient(null));
$("toggle-record").addEventListener("click", () => { $("record").hidden = !$("record").hidden; });
$("toggle-sidebar").addEventListener("click", () => { document.body.classList.add("sidebar-open"); $("scrim").hidden = false; });
$("scrim").addEventListener("click", () => { document.body.classList.remove("sidebar-open"); $("scrim").hidden = true; });

$("patients").addEventListener("click", async (e) => {
  const del = e.target.closest("[data-del]")?.dataset.del;
  if (del) {
    const p = patients.find((x) => x.id === del);
    if (!confirm(`Delete ${displayName(p)} and all their records from this device?`)) return;
    await dbDel(del);
    patients = patients.filter((x) => x.id !== del);
    if (current?.id === del) current = null;
    return render();
  }
  const id = e.target.closest("[data-id]")?.dataset.id;
  if (id) openPatient(patients.find((x) => x.id === id));
});

// Drop a file anywhere on the chat to attach it.
document.addEventListener("dragover", (e) => e.preventDefault());
document.addEventListener("drop", (e) => { e.preventDefault(); pending.push(...e.dataTransfer.files); renderAttachments(); });
document.addEventListener("paste", (e) => { const fs = [...e.clipboardData.files]; if (fs.length) { pending.push(...fs); renderAttachments(); } });

$("thread").addEventListener("click", async (e) => {
  const ask = e.target.closest("[data-ask]")?.dataset.ask;
  if (ask) { $("input").value = ask; return send(); }
  const action = e.target.closest("[data-action]")?.dataset.action;
  if (action === "attach") $("file").click();
  if (action === "demo") {
    pending.push(await (await fetch("sample-prescription.svg")).blob().then((b) => new File([b], "sample-prescription.svg", { type: "image/svg+xml" })));
    send();
  }
});

$("record").addEventListener("change", async (e) => {
  const k = e.target.dataset.field;
  if (!k || !current) return;
  current[k] = e.target.value.trim() || null;
  await save(current);
  $("title").textContent = displayName(current);
});
$("record").addEventListener("click", async (e) => {
  if (e.target.closest("[data-action=close-record]")) $("record").hidden = true;
  const id = e.target.dataset.delFact;
  if (id && current) {
    current.facts = current.facts.filter((f) => f.id !== id);
    await save(current);
    render();
  }
});

// Settings and backup
$("open-settings").addEventListener("click", async () => {
  const s = settings();
  $("api-key").value = s.key;
  $("model").value = s.model;
  const est = await navigator.storage?.estimate?.();
  $("storage-info").textContent = `${patients.length} patients stored in this browser${est ? ` (${(est.usage / 1e6).toFixed(1)} MB used)` : ""}. Clearing site data deletes them, so export a backup regularly.`;
  $("settings").showModal();
});
$("settings").addEventListener("close", () => {
  if ($("settings").returnValue !== "save") return;
  localStorage.setItem("gemini_key", $("api-key").value.trim());
  localStorage.setItem("gemini_model", $("model").value.trim() || DEFAULT_MODEL);
  render();
});
$("export").addEventListener("click", () => {
  const url = URL.createObjectURL(new Blob([JSON.stringify({ app: "oncorecords", version: 1, exported_at: now(), patients })], { type: "application/json" }));
  Object.assign(document.createElement("a"), { href: url, download: `oncorecords-backup-${now().slice(0, 10)}.json` }).click();
  URL.revokeObjectURL(url);
});
$("import").addEventListener("change", async (e) => {
  const f = e.target.files[0];
  e.target.value = "";
  if (!f) return;
  try {
    const data = JSON.parse(await f.text());
    if (data.app !== "oncorecords" || !Array.isArray(data.patients)) throw new Error("Not an OncoRecords backup file.");
    for (const p of data.patients) await dbPut(p); // same id = replaced by the backup copy
    patients = await dbAll();
    alert(`Imported ${data.patients.length} patients.`);
    render();
  } catch (err) { alert(err.message); }
});
$("wipe").addEventListener("click", async () => {
  if (!confirm("Delete ALL patients from this device? Export a backup first if you need one.")) return;
  await dbClear();
  patients = [];
  current = null;
  $("settings").close();
  render();
});

patients = await dbAll();
render();
