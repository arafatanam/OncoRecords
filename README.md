# OncoRecords

A chat-style assistant for oncologists. Photograph a prescription or report, and the AI reads it, shows the details (patient, diagnosis, biomarkers, treatment, medications, flags), and saves everything to the patient's record. Then you can ask questions about the case in plain language: "case summary", "any possible errors?", "current medications".

**Live:** https://arafatanam.github.io/OncoRecords/

## How it works

- **Each patient is a conversation** in the left sidebar. Attach a photo (📎, drag-and-drop or paste) to read a document. Type to chat.
- **Every fact keeps its source**: the exact quote, a confidence score, and alternative readings for unclear handwriting. Answers cite facts like `F3`.
- **Patient record** (top right) shows and edits the profile, the documents and all facts. Remove any wrong fact with ×.
- **Demo mode** runs with no API key, using a de-identified sample.

## AI: Google Gemini

Open **Settings & data** and paste a Gemini API key from https://aistudio.google.com/apikey. The key is stored only in your browser and sent only to Google. The model is set in Settings (default `gemini-3.8-flash`).

> The Gemini **free tier lets Google use your data** to improve its products. Use de-identified samples on a free key. Use a paid key (billing enabled) for real patient data.

## Storage (temporary)

All data lives in the browser's IndexedDB on this device. Nothing is uploaded except the document and the record sent to Gemini.

- Clearing browser data deletes the records. Use **Settings → Export backup** regularly. **Import backup** restores them, or moves them to another device.
- To move to a real database later, replace the four `db*` functions at the top of `app.js` with API calls.

## Develop

No build step. Serve the folder with any static server:

```bash
npx serve .        # or: python -m http.server
node test.mjs      # self-check of the parsing and rendering helpers
```

`lib.js` holds the prompts and the pure helpers. `app.js` holds the UI, storage and Gemini calls.

The previous Next.js + Supabase version is in git history (commit `41eaedb`).
