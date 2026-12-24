// Earshot relay for Pocket Casts — a Cloudflare Worker (free plan is plenty).
// It forwards requests from your Earshot site to Pocket Casts and adds the
// headers browsers need. It stores nothing and only answers your own site.
//   <relay>/api/...     -> https://api.pocketcasts.com/...
//   <relay>/podcast/... -> https://podcast-api.pocketcasts.com/...

const ALLOWED_ORIGIN = "https://meander7.github.io";
const HOSTS = {
  api: "https://api.pocketcasts.com",
  podcast: "https://podcast-api.pocketcasts.com",
};

export default {
  async fetch(request) {
    const cors = {
      "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
      "Access-Control-Max-Age": "86400",
      "Vary": "Origin",
    };
    if (request.method === "OPTIONS") return new Response(null, { headers: cors });
    if (request.headers.get("Origin") !== ALLOWED_ORIGIN) return new Response("Forbidden", { status: 403 });

    const url = new URL(request.url);
    const [, host, ...rest] = url.pathname.split("/");
    if (!HOSTS[host]) return new Response("Not found", { status: 404, headers: cors });

    const headers = { "Content-Type": request.headers.get("Content-Type") || "application/json" };
    const auth = request.headers.get("Authorization");
    if (auth) headers.Authorization = auth;

    const upstream = await fetch(`${HOSTS[host]}/${rest.join("/")}${url.search}`, {
      method: request.method,
      headers,
      body: request.method === "POST" ? await request.text() : undefined,
    });
    const response = new Response(upstream.body, upstream);
    for (const [k, v] of Object.entries(cors)) response.headers.set(k, v);
    return response;
  },
};
