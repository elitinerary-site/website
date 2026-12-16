// Elitinerary trip planner API (Cloudflare Worker).
//
// Members only: POST /auth/start {email} emails a code to accepted members, POST /auth/verify {email, code}
// returns a session token. Accepted members come from the Applications sheet (see src/auth.ts).
//
// POST /plan  with header "Authorization: Bearer <token>" and JSON body:
//   { request: string, adults?: number, childrenAges?: number[], previous?: { request, plan } }
// Streams newline-delimited JSON events back:
//   {"type":"status","text":"..."} ... then {"type":"plan","plan":{...}} or {"type":"error","message":"..."}
//
// POST /compare/hotels {q} and POST /compare {...}: the live savings calculator on the home page. Open to
// visitors (limited per day); a Bearer token adds the exact member price. See src/compare.ts.
//
// GET /auth/providers says which one-click sign-ins are set up; GET /oauth/{google|microsoft}/start begins one
// (see src/oauth.ts).
//
// POST /portal {to?} with the same Bearer token returns {url}: a one-time link that logs the member in on
// book.elitinerary.com (see src/portal.ts).
//
// Secrets: ANTHROPIC_API_KEY, LITEAPI_KEY, MEMBERS_URL, MEMBERS_KEY, optional SESSION_SECRET (set by the GitHub workflow)
// Vars (wrangler.toml): ALLOWED_ORIGINS, MODEL, CURRENCY, DAILY_LIMIT
// KV binding KV: sign-in codes and the per-member daily limit.

import Anthropic from "@anthropic-ai/sdk";
import { LiteApi } from "./liteapi.ts";
import { runPlanner, type PlanRequest } from "./agent.ts";
import { portalLoginUrl } from "./portal.ts";
import { handleOAuth, providers, type OAuthEnv } from "./oauth.ts";
import { compare, findHotels, parseInput, present, underLimit } from "./compare.ts";
import { memberFromToken, startSignIn, verifySignIn, type AuthEnv, acceptedMembers } from "./auth.ts";

export interface Env extends OAuthEnv {
  ANTHROPIC_API_KEY: string;
  LITEAPI_KEY: string;
  ALLOWED_ORIGINS?: string; // comma-separated
  MODEL?: string;
  CURRENCY?: string;
  DAILY_LIMIT?: string;
  PORTAL_URL?: string;
  SERPAPI_KEY?: string;
  COMPARE_CURRENCY?: string;
  COMPARE_MEMBER_PRICE?: string;
  COMPARE_DAILY_LIMIT?: string;
}

export default {
  async fetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    const cors = corsHeaders(request, env);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });

    const url = new URL(request.url);
    if (url.pathname === "/health") {
      if (url.searchParams.get("check") !== "members") return json({ ok: true }, 200, cors);
      // Says whether the members service answers with the configured key, never the key itself.
      try {
        const n = (await acceptedMembers(env, true)).size;
        return json({ ok: true, members: "ok", count: n }, 200, cors);
      } catch (e) {
        return json({ ok: false, members: String((e as Error)?.message ?? e).slice(0, 120) }, 200, cors);
      }
    }
    // Google / Microsoft sign-in: browser redirects, so no CORS check here (see src/oauth.ts).
    if (url.pathname.startsWith("/oauth/")) {
      try {
        const r = await handleOAuth(request, env);
        if (r) return r;
      } catch (e) {
        console.error("oauth failed:", String((e as Error)?.message ?? e));
        return Response.redirect(`${(env.SITE_URL || "https://elitinerary.com").replace(/\/$/, "")}/login.html#error=failed`, 302);
      }
    }
    if (url.pathname === "/auth/providers" && request.method === "GET") return json(providers(env), 200, cors);
    const routes = ["/plan", "/auth/start", "/auth/verify", "/portal", "/compare", "/compare/hotels"];
    if (!routes.includes(url.pathname) || request.method !== "POST") return json({ error: "Not found" }, 404, cors);
    if (!cors["Access-Control-Allow-Origin"]) return json({ error: "Origin not allowed" }, 403, cors);

    let body: any;
    try {
      body = await request.json();
    } catch {
      return json({ error: "Invalid JSON" }, 400, cors);
    }

    try {
      if (url.pathname === "/auth/start") {
        const r = await startSignIn(env, body?.email);
        return json(r.body, r.status, cors);
      }
      if (url.pathname === "/auth/verify") {
        const r = await verifySignIn(env, body?.email, body?.code);
        return json(r.body, r.status, cors);
      }
    } catch (e) {
      console.error("sign-in failed", e);
      return json({ error: "Sign-in is unavailable right now. Please try again in a minute." }, 503, cors);
    }

    if (url.pathname === "/compare/hotels" || url.pathname === "/compare") {
      try {
        if (url.pathname === "/compare/hotels") {
          const r = await findHotels(env, body?.q);
          return json(r.body, r.status, cors);
        }
        const input = parseInput(body);
        if (typeof input === "string") return json({ error: input }, 400, cors);
        const auth = request.headers.get("Authorization");
        const who = auth ? await memberFromToken(env, auth).catch(() => null) : null;
        const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
        if (!(await underLimit(env, who ?? ip, !!who))) {
          return json({ error: "You've reached today's number of price checks. Try again tomorrow." }, 429, cors);
        }
        const trace: string[] = [];
        const c = await compare(env, input, trace);
        const out: Record<string, unknown> = present(c, env.COMPARE_MEMBER_PRICE, !!who);
        if (body?.debug === true) out.trace = trace; // what each supplier returned, for troubleshooting
        return json(out, 200, cors);
      } catch (e) {
        console.error("compare failed", e);
        return json({ error: "Live prices are unavailable right now. Please try again in a minute." }, 503, cors);
      }
    }

    let member: string | null;
    try {
      member = await memberFromToken(env, request.headers.get("Authorization"));
    } catch (e) {
      console.error("member check failed", e);
      return json({ error: "Sign-in is unavailable right now. Please try again in a minute." }, 503, cors);
    }
    if (!member) return json({ error: "Please sign in again." }, 401, cors);

    if (url.pathname === "/portal") {
      try {
        return json({ url: await portalLoginUrl(env, member, body?.to) }, 200, cors);
      } catch (e) {
        console.error("portal login failed:", String((e as Error)?.message ?? e));
        return json({ error: "The booking site sign-in is unavailable right now. Please try again in a minute." }, 503, cors);
      }
    }
    const text = typeof body?.request === "string" ? body.request.trim() : "";
    if (text.length < 5 || text.length > 2000) return json({ error: "Describe your trip in 5 to 2000 characters" }, 400, cors);
    const adults = clampInt(body?.adults, 1, 8, 2);
    const childrenAges: number[] = Array.isArray(body?.childrenAges)
      ? body.childrenAges.slice(0, 6).map((a: unknown) => clampInt(a, 0, 17, 8))
      : [];
    const previous =
      body?.previous && typeof body.previous.request === "string" && body.previous.plan
        ? { request: String(body.previous.request).slice(0, 2000), plan: body.previous.plan }
        : undefined;

    {
      const limit = clampInt(env.DAILY_LIMIT, 1, 1000, 20);
      const key = `usage:${member}:${new Date().toISOString().slice(0, 10)}`;
      const used = parseInt((await env.KV.get(key)) ?? "0", 10);
      if (used >= limit) return json({ error: `Daily limit of ${limit} plans reached. Try again tomorrow.` }, 429, cors);
      await env.KV.put(key, String(used + 1), { expirationTtl: 60 * 60 * 48 });
    }

    const currency = env.CURRENCY || "USD";
    const fetchImpl = env.FETCH ?? fetch.bind(globalThis);
    const anthropic = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, fetch: fetchImpl, maxRetries: 2 });
    const lite = new LiteApi(env.LITEAPI_KEY, currency, "US", fetchImpl);
    const req: PlanRequest = { request: text, adults, childrenAges, previous };

    const { readable, writable } = new TransformStream();
    const writer = writable.getWriter();
    const enc = new TextEncoder();
    let closed = false;
    const emit = (e: Record<string, unknown>) => {
      if (!closed) writer.write(enc.encode(JSON.stringify(e) + "\n")).catch(() => (closed = true));
    };

    const work = (async () => {
      emit({ type: "status", text: "Sketching a route" });
      try {
        await runPlanner(
          { anthropic, lite, model: env.MODEL || "claude-opus-5-5", currency, today: new Date().toISOString().slice(0, 10) },
          req,
          emit,
        );
      } catch (e) {
        console.error("planner failed", member, e);
        emit({ type: "error", message: "Something went wrong while planning. Please try again in a minute." });
      } finally {
        closed = true;
        await writer.close().catch(() => {});
      }
    })();
    ctx?.waitUntil(work);

    return new Response(readable, {
      headers: { ...cors, "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" },
    });
  },
};

function corsHeaders(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get("Origin") ?? "";
  const allowed = (env.ALLOWED_ORIGINS ?? "https://elitinerary.com,https://www.elitinerary.com")
    .split(",")
    .map((s) => s.trim());
  const h: Record<string, string> = {
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type, authorization",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
  if (allowed.includes(origin)) h["Access-Control-Allow-Origin"] = origin;
  return h;
}

function json(data: unknown, status: number, headers: Record<string, string>) {
  return new Response(JSON.stringify(data), { status, headers: { ...headers, "content-type": "application/json" } });
}

function clampInt(v: unknown, min: number, max: number, dflt: number) {
  const n = parseInt(String(v ?? ""), 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : dflt;
}
