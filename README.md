# OncoRecords

A chat-style assistant for oncologists. Photograph a prescription or report, and the AI reads it, shows the details (patient, diagnosis, biomarkers, treatment, medications, flags), and saves everything to the patient's record. Then you can ask questions about the case in plain language: "case summary", "any possible errors?", "current medications".

**Live:** https://arafatanam.github.io/OncoRecords/

## How it works

- **Each patient is a conversation** in the left sidebar. Attach a photo (📎, drag-and-drop or paste) to read a document. Type to chat.
- **Every fact keeps its source**: the exact quote, a confidence score, and alternative readings for unclear handwriting. Answers cite facts like `F3`.
- **Patient record** (top right) shows and edits the profile, the documents and all facts. Remove any wrong fact with ×.

## AI: Google Gemini, through a Cloudflare Worker

The site never holds the API key. It calls a small Cloudflare Worker (`worker/`, live at https://oncorecords-gemini.arafatanam.workers.dev), which keeps the key as a secret and forwards requests to Gemini. It works from any device with no setup.

- The Worker only answers requests from the site's address (`ALLOWED_ORIGINS` in `worker/wrangler.jsonc`) and only for Gemini **Flash** models.
- Anyone who opens the site can use the AI on this key. That address check stops other websites, but someone determined could get around it. **Set a usage or spending limit for the key in Google AI Studio.**
- Change the key: `cd worker && npx wrangler secret put GEMINI_API_KEY` (or Cloudflare dashboard → Workers → oncorecords-gemini → Settings → Variables and Secrets).
- Redeploy after editing the Worker: `cd worker && npx wrangler deploy`.

The model is chosen in **Settings & data** (default `gemini-3.8-flash`; `gemini-3.5-flash-lite` is much faster when Gemini is busy, but less careful).

> The Gemini **free tier lets Google use your data** to improve its products. Use de-identified samples on a free key. Turn on billing before using real patient data.

## Storage (temporary)

Patient records live in the browser's IndexedDB on each device and do not sync between devices. Nothing is uploaded except the document and the record sent to Gemini (through the Worker).

- Clearing browser data deletes the records. Use **Settings → Export backup** regularly. **Import backup** restores them, or moves them to another device.
- To move to a real database later, replace the four `db*` functions at the top of `app.js` with API calls.

## Develop

No build step. Serve the folder with any static server:

```bash
python -m http.server 8765   # this port is on the Worker's allowed list
node test.mjs      # self-check of the parsing and rendering helpers
```

`lib.js` holds the prompts and the pure helpers. `app.js` holds the UI, storage and Gemini calls.

The previous Next.js + Supabase version is in git history (commit `41eaedb`).
