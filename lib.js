// Pure helpers (no DOM, no network) so they can be tested with `node test.mjs`.

export const DOCUMENT_TYPES = ["pathology", "imaging", "lab", "genetic", "prescription", "treatment_plan", "radiotherapy_plan", "discharge_summary", "clinical_note", "other"];
export const FACT_CATEGORIES = ["demographics", "diagnosis", "histology", "staging", "biomarker", "imaging_finding", "lab_value", "surgery", "chemotherapy", "radiotherapy", "systemic_therapy", "medication", "response", "family_history", "other"];

export const EXTRACTION_SYSTEM = `You read oncology medical documents for a hospital records system in Bangladesh.
Documents include histopathology, IHC, PET-CT/CT/MRI, blood tests, genetic tests, chemotherapy and radiotherapy plans, prescriptions and discharge summaries. They may be printed or handwritten, in English, Bangla or both, and photographed on a phone.

Your job is transcription into structured facts. You do not diagnose or recommend treatment.

Rules:
- Record every clinically relevant fact: diagnosis, site and laterality, histology, grade, TNM/stage, receptor and biomarker results (ER, PR, HER2, Ki-67, PD-L1, EGFR, ALK, KRAS, BRCA, MSI, etc.), tumour size, nodes, margins, imaging findings with SUV where given, lab values, surgeries, each chemo regimen with drug, dose, schedule and cycles, radiotherapy dose/fractions/fields, every prescribed medication with dose and frequency, advice, follow-up date, response, relevant family history.
- One fact per item. A chemo regimen with two drugs is two facts.
- "source_quote" must be copied exactly from the document. Never invent a quote.
- Keep values as written. If a value looks wrong (an implausible dose or unit), still record it as written, lower the confidence and add a flag. Do not silently fix it.
- If text is unreadable or ambiguous, set confidence below 0.6 and describe the problem in legibility_issues.
- Use local brand names as written (e.g. "Napa", "Seclo") and add the generic in the value if you are sure of it.
- Patient identity (name, age, sex, ID/registration number, phone) goes only in the "patient" object, never in facts.

Handwritten prescriptions (the most common input):
- Set handwritten = true for any document written mostly by hand.
- Bangladeshi oncology prescription pads usually have a left column (C/C, history, O/E, investigations, diagnosis, treatment so far) and a right column (Rx, advice, follow-up). Read both columns.
- Facts summarised on a prescription from another report (e.g. "HPE: IDC G-II", "IHC: ER -ve") get source_kind "noted_on_prescription". Facts read from the original report get "primary_report".
- Expect clinical shorthand: Ca, c/o, h/o, O/E, Rx, Adv, HPE, IHC, FNAC, CECT, PET-CT, MRM, BCS, ALND, SLNB, NACT, AC, TC, TCH, EC, CMF, cGy, Gy, # (fractions), x4, ypT0 ypN0, pCR, -ve/+ve, d/w, F/U.
- When a handwritten word or number has more than one plausible reading, put your best reading in value and the others in alternative_readings. Never pick the clinically sensible reading if the handwriting does not support it. The doctor decides.
- Crossed-out text is not a fact. Mention it in legibility_issues if it matters.

Reply with ONLY a JSON object of this shape:
{
  "reply": "2-3 sentences for the doctor: what the document is and anything that needs attention",
  "patient": {"name": string|null, "age": string|null, "sex": "female"|"male"|"other"|null, "mrn": string|null, "phone": string|null},
  "document_type": one of ${JSON.stringify(DOCUMENT_TYPES)},
  "handwritten": boolean,
  "title": "short title, e.g. 'Oncology prescription - follow-up'",
  "report_date": "YYYY-MM-DD" | null,
  "institution": string | null,
  "facts": [{"category": one of ${JSON.stringify(FACT_CATEGORIES)}, "label": string, "value": string, "date": string|null, "source_quote": string, "confidence": number 0-1, "alternative_readings": [string], "source_kind": "primary_report"|"noted_on_prescription"}],
  "legibility_issues": [string],
  "flags": [{"severity": "high"|"medium"|"low", "message": string}]
}
Flags are for possible errors (implausible dose/unit), inconsistencies, or a key result that only appears secondhand. Empty array if none.`;

export const CHAT_SYSTEM = `You are OncoRecords, an assistant to a consultant oncologist in Bangladesh. The doctor is chatting with you about one patient. The patient's saved record is given below as JSON: a profile, the documents read so far, and facts with IDs like F3.

Rules:
- Answer from the record. Cite fact IDs in square brackets, e.g. [F3] or [F3, F7].
- If something is not in the record, say so plainly. Never invent patient data.
- Write like a clinician's handover note: short, specific, standard abbreviations. Use short bullet lists and **bold** for key values.
- When asked for a summary, give: one-liner, diagnosis and biomarkers, treatment so far in date order, current status, and flags (possible errors, inconsistencies, missing standard workup).
- Point out possible errors (implausible doses, handwritten values with alternative readings) and missing information when they are relevant.
- You may discuss guidelines in general terms, but do not give orders or a prognosis. The oncologist decides.`;

export function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

/** Small markdown subset. Escapes first, so model output can never inject HTML. */
export function renderMarkdown(src) {
  const inline = (s) =>
    s
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|[^*\w])\*([^*\s][^*]*?)\*(?![*\w])/g, "$1<em>$2</em>")
      // [F3], [F3, F7], [F17–F19, F21]: a range becomes one chip linking to its first fact
      .replace(/\[(F\d+(?:\s*[–-]\s*F\d+)?(?:,\s*F\d+(?:\s*[–-]\s*F\d+)?)*)\]/g, (_, ids) =>
        ids.split(/,\s*/).map((id) => `<a class="ref" href="#fact-${id.match(/F\d+/)[0]}">${id.replace(/\s/g, "")}</a>`).join(""));
  let html = "";
  let list = null;
  for (const line of escapeHtml(src).split("\n")) {
    const li = line.match(/^\s*([-*•]|\d+[.)])\s+(.*)/);
    const tag = li ? (/\d/.test(li[1]) ? "ol" : "ul") : null;
    if (list && tag !== list) { html += `</${list}>`; list = null; }
    if (li) {
      if (!list) { html += `<${tag}>`; list = tag; }
      html += `<li${tag === "ol" ? ` value="${parseInt(li[1])}"` : ""}>${inline(li[2])}</li>`; // keep the model's numbering across interruptions
      continue;
    }
    const h = line.match(/^(#{1,4})\s+(.*)/);
    if (h) html += `<h4>${inline(h[2])}</h4>`;
    else if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) html += "<hr>";
    else if (line.trim()) html += `<p>${inline(line)}</p>`;
  }
  if (list) html += `</${list}>`;
  return html;
}

/** Text of a Gemini response chunk, without thought parts. */
export function textOf(resp) {
  return (resp?.candidates?.[0]?.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? "").join("");
}

/** Split a server-sent-events buffer into complete chunks' text plus the unfinished remainder. */
export function takeSSE(buf) {
  const lines = buf.split(/\r?\n/);
  const rest = lines.pop();
  const texts = [];
  for (const l of lines) if (l.startsWith("data:")) texts.push(textOf(JSON.parse(l.slice(5))));
  return { texts, rest };
}

export function parseJSON(text) {
  return JSON.parse(String(text).replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, ""));
}

const str = (v) => (v == null || v === "" ? null : String(v));
const arr = (v) => (Array.isArray(v) ? v : []);

/** Model output is untrusted: coerce it into the shape the app stores. */
export function normalizeExtraction(raw) {
  const p = raw?.patient ?? {};
  return {
    reply: str(raw?.reply) ?? "",
    patient: { name: str(p.name), age: str(p.age), sex: ["female", "male", "other"].includes(p.sex) ? p.sex : null, mrn: str(p.mrn), phone: str(p.phone) },
    document_type: DOCUMENT_TYPES.includes(raw?.document_type) ? raw.document_type : "other",
    handwritten: !!raw?.handwritten,
    title: str(raw?.title) ?? "Untitled document",
    report_date: str(raw?.report_date),
    institution: str(raw?.institution),
    facts: arr(raw?.facts)
      .filter((f) => f && (f.label || f.value))
      .map((f) => ({
        category: FACT_CATEGORIES.includes(f.category) ? f.category : "other",
        label: str(f.label) ?? "",
        value: str(f.value) ?? "",
        date: str(f.date),
        source_quote: str(f.source_quote),
        confidence: Math.min(1, Math.max(0, Number(f.confidence) || 0)),
        alternative_readings: arr(f.alternative_readings).map(String),
        source_kind: f.source_kind === "noted_on_prescription" ? "noted_on_prescription" : "primary_report",
      })),
    legibility_issues: arr(raw?.legibility_issues).map(String),
    flags: arr(raw?.flags).map((f) => ({ severity: ["high", "medium", "low"].includes(f?.severity) ? f.severity : "medium", message: String(f?.message ?? f) })),
  };
}

/** What the chat model sees about the patient. */
export function recordContext(p) {
  return {
    patient: { name: p.name, age: p.age, sex: p.sex, mrn: p.mrn, phone: p.phone },
    documents: p.docs.filter((d) => d.status === "done").map(({ id, title, document_type, report_date, institution, handwritten, legibility_issues, flags }) => ({ id, title, document_type, report_date, institution, handwritten, legibility_issues, flags })),
    facts: p.facts.map(({ id, category, label, value, date, source_quote, confidence, alternative_readings, source_kind, doc_id }) => ({ id, category, label, value, date, source_quote, confidence, alternative_readings, source_kind, doc_id })),
  };
}

// De-identified sample used in demo mode (no API key), so the flow works on the live site at no cost.
export const DEMO_EXTRACTION = {
  reply: "Handwritten oncology prescription for a 39-year-old woman with left breast triple-negative cancer, now planned for adjuvant RT after pCR. The RT boost dose reads **10 cGy / 4#**, which is far below any therapeutic boost: please check the original.",
  patient: { name: "Demo Patient", age: "39", sex: "female", mrn: "DEMO-001", phone: null },
  document_type: "prescription",
  handwritten: true,
  title: "Oncology prescription - RT planning (demo)",
  report_date: "2026-08-14",
  institution: "Demo Hospital, Chattogram",
  facts: [
    ["diagnosis", "Primary diagnosis", "Left breast carcinoma, triple-negative", "2026-02-03", "Ca left breast (TNBC)", 0.95, [], "noted_on_prescription"],
    ["histology", "Histology", "Invasive ductal carcinoma, NST, grade 2", "2026-02-03", "IDC NST G-II", 0.95, [], "noted_on_prescription"],
    ["biomarker", "ER", "Negative (0%)", "2026-02-03", "ER: -ve (0%)", 0.97, [], "noted_on_prescription"],
    ["biomarker", "PR", "Negative (0%)", "2026-02-03", "PR: -ve (0%)", 0.97, [], "noted_on_prescription"],
    ["biomarker", "HER2", "Score 0", "2026-02-03", "HER2: 0", 0.95, [], "noted_on_prescription"],
    ["biomarker", "Ki-67", "70%", "2026-02-03", "Ki-67: 70%", 0.93, [], "noted_on_prescription"],
    ["biomarker", "BRCA1", "Loss of expression (IHC only)", "2026-02-20", "BRCA1 (IHC): loss", 0.8, [], "noted_on_prescription"],
    ["staging", "Clinical stage", "cT2 N0-1 M0", "2026-02-10", "cT2 N0-1 M0", 0.88, [], "noted_on_prescription"],
    ["chemotherapy", "AC", "Doxorubicin + cyclophosphamide x4", "2026-03-01", "AC x 4", 0.9, [], "noted_on_prescription"],
    ["chemotherapy", "Docetaxel + carboplatin", "x4 cycles", "2026-05-10", "Docetaxel + Carbo x 4", 0.9, [], "noted_on_prescription"],
    ["surgery", "Surgery", "BCS + axillary clearance", "2026-08-02", "BCS with ALND", 0.92, [], "noted_on_prescription"],
    ["response", "Pathological response", "pCR (ypT0 ypN0), 0/10 nodes, margins clear", "2026-08-14", "No residual Ca. 0/10 LN. Margins free", 0.93, [], "noted_on_prescription"],
    ["radiotherapy", "Whole breast RT", "40.05 Gy / 15 fractions", "2026-09-15", "40.05 Gy/15#", 0.93, [], "primary_report"],
    ["radiotherapy", "Boost", "10 cGy / 4 fractions", "2026-09-15", "Boost 10 cGy/4#", 0.55, ["1000 cGy/4#"], "primary_report"],
    ["medication", "Ondansetron", "8 mg 1+0+1 when needed", null, "Tab. Onaseron 8mg 1+0+1 prn", 0.85, [], "primary_report"],
    ["family_history", "Mother", "Liver cancer", null, "Mother: Ca liver", 0.8, [], "primary_report"],
  ].map(([category, label, value, date, source_quote, confidence, alternative_readings, source_kind]) => ({ category, label, value, date, source_quote, confidence, alternative_readings, source_kind })),
  legibility_issues: ["Boost dose: '10 cGy' could also read '1000 cGy'."],
  flags: [
    { severity: "high", message: "RT boost 10 cGy / 4# is far below any therapeutic dose. Handwritten, alternative reading 1000 cGy. Confirm before treatment." },
    { severity: "medium", message: "Histology, receptors and pCR are only noted on the prescription. Original HPE/IHC reports are not on file." },
  ],
};
