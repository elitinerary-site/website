// Elitinerary trip planner API (Cloudflare Worker).
//
// POST /plan  with header X-Member-Code and JSON body:
//   { request: string, adults?: number, childrenAges?: number[], previous?: { request, plan } }
// Streams newline-delimited JSON events back:
//   {"type":"status","text":"..."} ... then {"type":"plan","plan":{...}} or {"type":"error","message":"..."}
//
// Secrets (wrangler secret put ...): ANTHROPIC_API_KEY, LITEAPI_KEY, MEMBER_CODES
// Vars (wrangler.toml): ALLOWED_ORIGINS, MODEL, CURRENCY, DAILY_LIMIT
// Optional KV binding USAGE: per-member daily request limit.

import Anthropic from "@anthropic-ai/sdk";
import { LiteApi } from "./liteapi.ts";
import { runPlanner, type PlanRequest } from "./agent.ts";

export interface Env {
  ANTHROPIC_API_KEY: string;
  LITEAPI_KEY: string;
  MEMBER_CODES: string; // "rick:long-random-code,caroline:other-code"
  ALLOWED_ORIGINS?: string; // comma-separated
  MODEL?: string;
  CURRENCY?: string;
  DAILY_LIMIT?: string;
  USAGE?: KVNamespace;
  // Test hooks, not set in production
  FETCH?: typeof fetch;
}

export default {
  async fetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    const cors = corsHeaders(request, env);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });

    const url = new URL(request.url);
    if (url.pathname === "/health") return json({ ok: true }, 200, cors);
    if (url.pathname !== "/plan" || request.method !== "POST") return json({ error: "Not found" }, 404, cors);
    if (!cors["Access-Control-Allow-Origin"]) return json({ error: "Origin not allowed" }, 403, cors);

    const member = memberFor(request.headers.get("X-Member-Code"), env.MEMBER_CODES);
    if (!member) return json({ error: "Unknown member code" }, 401, cors);

    let body: any;
    try {
      body = await request.json();
    } catch {
      return json({ error: "Invalid JSON" }, 400, cors);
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

    if (env.USAGE) {
      const limit = clampInt(env.DAILY_LIMIT, 1, 1000, 20);
      const key = `${member}:${new Date().toISOString().slice(0, 10)}`;
      const used = parseInt((await env.USAGE.get(key)) ?? "0", 10);
      if (used >= limit) return json({ error: `Daily limit of ${limit} plans reached. Try again tomorrow.` }, 429, cors);
      await env.USAGE.put(key, String(used + 1), { expirationTtl: 60 * 60 * 48 });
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

function memberFor(code: string | null, codes: string): string | null {
  if (!code || !codes) return null;
  for (const entry of codes.split(",")) {
    const [name, secret] = entry.split(":").map((s) => s.trim());
    if (name && secret && secret.length >= 8 && timingSafeEqual(secret, code.trim())) return name;
  }
  return null;
}

function timingSafeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function corsHeaders(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get("Origin") ?? "";
  const allowed = (env.ALLOWED_ORIGINS ?? "https://elitinerary.com,https://www.elitinerary.com")
    .split(",")
    .map((s) => s.trim());
  const h: Record<string, string> = {
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type, x-member-code",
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
