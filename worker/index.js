// Holds the Gemini key (secret GEMINI_API_KEY) so the public site never sees it.
// shortcut: open to anyone on an allowed origin (owner's choice); Origin can be faked outside a browser,
// so cap usage in Google AI Studio. Add an access code or login here if abuse shows up.
const ROUTE = /^\/v1beta\/models\/(gemini-[\w.-]*flash[\w.-]*):(generateContent|streamGenerateContent)$/; // cheap Flash models only

export default {
  async fetch(req, env) {
    const origin = req.headers.get("Origin") ?? "";
    const allowed = env.ALLOWED_ORIGINS.split(",").includes(origin);
    const cors = allowed ? { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "content-type", "Access-Control-Max-Age": "86400", Vary: "Origin" } : {};

    if (req.method === "OPTIONS") return new Response(null, { status: allowed ? 204 : 403, headers: cors });
    const url = new URL(req.url);
    if (!allowed) return Response.json({ error: { message: "Origin not allowed" } }, { status: 403 });
    if (req.method !== "POST" || !ROUTE.test(url.pathname)) return Response.json({ error: { message: "Not found" } }, { status: 404, headers: cors });

    const r = await fetch(`https://generativelanguage.googleapis.com${url.pathname}${url.search}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
      body: req.body,
    });
    // Stream Google's answer straight through (keeps chat streaming), adding CORS.
    return new Response(r.body, { status: r.status, headers: { ...cors, "content-type": r.headers.get("content-type") ?? "application/json" } });
  },
};
