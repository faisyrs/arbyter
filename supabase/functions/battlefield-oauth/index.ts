import "jsr:@supabase/functions-js/edge-runtime.d.ts";
// MCP gateway for Battlefield. Sign-in is Supabase Auth's own OAuth 2.1 server (dynamic client registration on;
// consent page at https://grimdarkbattles.netlify.app/oauth/consent). Each connected assistant gets its own
// Supabase session; this function only publishes the protected-resource metadata and forwards MCP calls with the
// caller's Supabase access token, so row-level security scopes everything to that user.
const S = Deno.env.get("SUPABASE_URL")!, K = Deno.env.get("SUPABASE_ANON_KEY")!;
const HOST = "https://grimdarkbattles.netlify.app";
const J = (v: any, status = 200, headers: any = {}) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });
const resource = { resource: HOST + "/mcp", authorization_servers: [S + "/auth/v1"], bearer_methods_supported: ["header"] };
const verified = new Map<string, number>(); // access token -> verified-until (ms), so we don't call /auth/v1/user on every request
Deno.serve(async (req) => {
  try {
    const u = new URL(req.url), p = u.searchParams.get("route") || u.pathname.split("/").pop() || "";
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization,content-type", "access-control-allow-methods": "POST,OPTIONS" } });
    if (p === "resource") return J(resource);
    if (p === "mcp" && req.method === "POST") {
      const bearer = (req.headers.get("authorization") || "").match(/^Bearer (.+)$/i)?.[1];
      const unauthorized = () => J({ error: "Unauthorized" }, 401, { "www-authenticate": 'Bearer resource_metadata="' + HOST + '/.well-known/oauth-protected-resource/mcp"' });
      if (!bearer || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(bearer)) return unauthorized();
      if ((verified.get(bearer) || 0) < Date.now()) {
        const r = await fetch(S + "/auth/v1/user", { headers: { "apikey": K, "authorization": "Bearer " + bearer } });
        if (!r.ok) return unauthorized();
        if (verified.size > 500) verified.clear();
        verified.set(bearer, Date.now() + 60000);
      }
      const r = await fetch(S + "/functions/v1/battlefield-mcp", { method: "POST", headers: { "apikey": K, "authorization": "Bearer " + bearer, "content-type": "application/json", "accept": "application/json, text/event-stream" }, body: await req.text() });
      return new Response(r.body, { status: r.status, headers: { "content-type": r.headers.get("content-type") || "application/json", "cache-control": "no-store" } });
    }
    return J({ error: "not_found" }, 404);
  } catch (_e) { return J({ error: "server_error" }, 500); }
});
